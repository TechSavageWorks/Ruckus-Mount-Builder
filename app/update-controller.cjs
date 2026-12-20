'use strict';
// Update state machine for the main process: turns checker results, downloads and installs into one
// status object for the renderer's update notice and Settings card. Nothing is downloaded, installed
// or restarted unless the user asks; offline and failed checks never report "up to date".
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { RELEASES, APP_ID, PRODUCT } = require('./update-core.cjs');
const { INTERVAL_MS } = require('./update-scheduler.cjs');

function friendlyCheckError(message) {
  const text = String(message || '');
  if (/ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENETUNREACH|timed out|socket hang up|offline|network/i.test(text)) {
    return 'GitHub could not be reached. You may be offline, so it is not known whether a newer version exists.';
  }
  if (/HTTP (403|429)/.test(text)) return 'GitHub is limiting update checks right now. The app will try again later.';
  if (/HTTP 404|No valid stable release/.test(text)) return 'No published release was found on GitHub yet.';
  return 'The update check did not finish (' + text.replace(/^Update check unavailable:\s*/, '') + '). It is not known whether a newer version exists.';
}

// Waits until the install helper reports ready-<id>.json. The helper is started through `cmd start`
// (see update-launch.cjs), so the launcher exits at once and the helper's own process ID arrives in
// its progress and ready files. Once that ID is known, a helper that stops before it is ready is
// reported straight away; before that, only the timeout applies (Windows PowerShell has taken about
// three minutes to start on a busy PC).
async function waitForHelper(readyFile, id, child, resultFile, helperLog, { isRunning, timeout = 45000, progressFile = '', onStep = () => {} }) {
  const until = Date.now() + timeout;
  let lastStep = '', helperPid = Number.isSafeInteger(child?.helperPid) ? child.helperPid : null;
  const readJson = file => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
  while (Date.now() < until) {
    if (progressFile && fs.existsSync(progressFile)) {
      const p = readJson(progressFile); // null while it is being replaced; read again next time
      if (p && p.id === id) {
        if (helperPid === null && Number.isSafeInteger(p.helperPid) && p.helperPid > 0) helperPid = p.helperPid;
        if (typeof p.step === 'string' && p.step !== lastStep) { lastStep = p.step; onStep(p.step.slice(0, 120)); }
      }
    }
    if (fs.existsSync(resultFile)) {
      const result = readJson(resultFile);
      if (result && result.id === id && result.state !== 'success') throw Error(result.message);
    }
    if (fs.existsSync(readyFile)) {
      const ready = readJson(readyFile);
      if (ready && ready.id === id && Number.isSafeInteger(ready.helperPid) && (helperPid === null || ready.helperPid === helperPid)
        && isRunning(ready.helperPid)) return;
    }
    if (helperPid !== null && !isRunning(helperPid)) {
      const result = readJson(resultFile);
      const detail = result && result.id === id && result.message ? result.message
        : fs.existsSync(helperLog) ? fs.readFileSync(helperLog, 'utf8').trim().slice(-2000) : '';
      throw Error('The Windows installer stopped before it was ready.' + (detail ? ' ' + detail : ' See install.log in the updates folder.'));
    }
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  throw Error('Preparing the installer took too long. ' + PRODUCT + ' stays open.');
}

function createUpdateController({
  version, storage, settings, checkerFactory, notify = () => {}, log = () => {},
  portablePath = () => '', canInstall = () => false, scheduled = () => false, desktopPath = () => '',
  operationBusy = async () => false, quit = () => {}, clock = Date.now,
  download, verifyIdentity, launchHelper, hashFile, stagePath, isRunning,
  helperScript, helperTimeout = 600000, // includes the helper's own PowerShell start (about 3 minutes on a busy PC)
}) {
  let phase = 'idle', manual = false, message = '', errorKind = '', retryAfter = 0;
  let info = null, verified = null, installedVersion = '';
  let progress = { bytes: 0, size: 0, percent: 0 };
  let machine = 'idle'; // idle | downloading | downloaded | installing
  let step = { text: '', since: 0, helper: false }; // install preparation, shown in the install dialog
  let downloadPromise = null, installPromise = null, lastProgressEmit = 0;
  const prefs = () => (settings ? settings.get().updates : { automatic: true, postponedVersion: '' });

  function status() {
    const p = prefs();
    const latest = verified?.version || info?.latestVersion || installedVersion || '';
    const automatic = p.automatic !== false;
    const nextAllowed = checker.nextAllowed || 0;
    return {
      phase, manual, message, errorKind, retryAfter,
      current: version, version: latest,
      available: !!(info && info.available) || !!verified,
      ready: !!verified && machine === 'downloaded',
      notes: (verified?.notes || info?.notes || []).slice(),
      readMore: verified?.readMore || info?.readMore || null,
      size: progress.size || verified?.asset?.size || info?.asset?.size || 0,
      bytes: progress.bytes, percent: progress.percent,
      automatic, canInstall: canInstall(), scheduled: scheduled(),
      postponed: !!latest && p.postponedVersion === latest && ['available', 'downloading', 'verifying', 'ready', 'error'].includes(phase) && !manual,
      lastCheckedAt: checker.cached?.checkedAt || 0,
      lastAttemptAt: checker.lastAt || 0,
      nextCheckAt: automatic && scheduled() ? Math.max((checker.lastAt || clock()) + INTERVAL_MS, nextAllowed) : 0,
      installStep: machine === 'installing' ? { ...step } : null,
      releases: RELEASES,
    };
  }
  function emit() { const s = status(); notify(s); return s; }

  function onCheck(s) {
    if (s.state === 'available' || s.state === 'current') info = s.info;
    else if ((s.state === 'error' || s.state === 'cooldown') && s.cachedInfo && !info) info = s.cachedInfo;
    // A download, verified update or install in progress keeps its own state.
    if (machine !== 'idle') return emit();
    // A background check keeps showing the last result until it finishes (no flicker every 5 minutes).
    if (s.state === 'checking' && !s.manual && phase !== 'idle') return emit();
    manual = !!s.manual;
    retryAfter = 0; message = ''; errorKind = '';
    if (s.state === 'checking') phase = 'checking';
    else if (s.state === 'available') phase = 'available';
    else if (s.state === 'current') phase = 'current';
    else if (s.state === 'error' || s.state === 'cooldown') {
      const last = checker.last;
      if (s.state === 'cooldown' && last && (last.state === 'available' || last.state === 'current')) {
        phase = last.state;
      } else if (info && info.available) {
        // A newer release found earlier is still a newer release; the failed check changes nothing.
        phase = 'available';
      } else {
        phase = 'error'; errorKind = 'check';
        message = s.state === 'cooldown' ? (last?.message ? friendlyCheckError(last.message) : 'Update checks are paused for a moment.') : friendlyCheckError(s.message);
        retryAfter = s.retryAfter || 0;
      }
    }
    return emit();
  }

  const checker = checkerFactory({ installed: version, onState: onCheck });

  async function check(isManual = true) {
    if (isManual && settings && prefs().postponedVersion) settings.setPrivate({ updates: { postponedVersion: '' } });
    await checker.check(!!isManual);
    return status();
  }

  function downloadUpdate() {
    if (downloadPromise) return downloadPromise;
    if (machine === 'installing') return Promise.resolve({ ok: false, message: 'The update is already being installed.' });
    if (verified && machine === 'downloaded') return Promise.resolve({ ok: true });
    const target = info;
    if (!target?.available) return Promise.resolve({ ok: false, message: 'Check for updates first.' });
    machine = 'downloading'; phase = 'downloading'; message = ''; errorKind = ''; manual = false;
    progress = { bytes: 0, size: target.asset.size, percent: 0 };
    emit();
    downloadPromise = (async () => {
      try {
        const file = await download(target.asset, storage(), (percent, bytes, size) => {
          progress = { percent, bytes: Number.isFinite(bytes) ? bytes : Math.round(target.asset.size * percent / 100), size: size || target.asset.size };
          const next = percent >= 100 ? 'verifying' : 'downloading';
          const now = clock();
          if (next !== phase || now - lastProgressEmit > 120) { phase = next; lastProgressEmit = now; emit(); }
        });
        phase = 'verifying'; progress = { ...progress, bytes: progress.size, percent: 100 }; emit();
        await verifyIdentity(file, target.latestVersion, portablePath());
        verified = { file, asset: target.asset, version: target.latestVersion, notes: target.notes, readMore: target.readMore };
        machine = 'downloaded'; phase = 'ready'; progress = { bytes: 0, size: 0, percent: 0 };
        log('Update ' + target.latestVersion + ' downloaded and verified');
        emit();
        return { ok: true };
      } catch (error) {
        machine = 'idle'; phase = 'error'; errorKind = 'download';
        message = 'The download did not finish: ' + error.message;
        progress = { bytes: 0, size: 0, percent: 0 };
        log('Update download failed: ' + error.message);
        emit();
        return { ok: false, message };
      } finally { downloadPromise = null; }
    })();
    return downloadPromise;
  }

  function installUpdate() {
    if (installPromise) return installPromise;
    installPromise = (async () => {
      let job;
      const fail = (text, keepReady = true) => {
        machine = verified && keepReady ? 'downloaded' : 'idle';
        phase = 'error'; errorKind = 'install'; message = text; step = { text: '', since: 0, helper: false }; emit();
        return { ok: false, message: text };
      };
      try {
        if (!verified || machine !== 'downloaded') return { ok: false, message: 'Download and verify the update first.' };
        if (await operationBusy()) return fail('An export is still running. Wait for it to finish, then install.');
        if (!canInstall()) return fail('Updates install only in the packaged Windows app. Download the new version from the release page instead.');
        machine = 'installing'; phase = 'installing'; message = '';
        const setStep = (text, helper) => { step = { text, since: clock(), helper: !!helper }; log('Install: ' + text); emit(); };
        setStep('Starting the Windows installer', false);
        const target = path.resolve(portablePath());
        const folder = storage(); fs.mkdirSync(folder, { recursive: true });
        const id = crypto.randomBytes(12).toString('hex');
        job = { appId: APP_ID, id, target, storage: folder, payload: verified.file,
          version: verified.version, sha256: verified.asset.sha256,
          oldSha256: await hashFile(target), healthToken: crypto.randomBytes(24).toString('hex'),
          parentPid: process.pid, stage: stagePath(target, folder, id, desktopPath()) };
        const jobFile = path.join(folder, 'install-' + id + '.json');
        const helper = path.join(folder, 'helper-' + id + '.ps1');
        const installLog = path.join(folder, 'install.log');
        if (fs.existsSync(installLog) && fs.statSync(installLog).size > 1000000) fs.writeFileSync(installLog, '');
        fs.writeFileSync(jobFile, JSON.stringify(job), { mode: 0o600, flag: 'wx' });
        fs.writeFileSync(helper, fs.readFileSync(helperScript), { mode: 0o600, flag: 'wx' });
        const child = await launchHelper(helper, jobFile, folder);
        setStep('Waiting for the Windows installer to start', true);
        await waitForHelper(path.join(folder, 'ready-' + id + '.json'), id, child, path.join(folder, 'result-' + id + '.json'), child.helperLog,
          { isRunning, timeout: helperTimeout, progressFile: path.join(folder, 'progress-' + id + '.json'), onStep: text => setStep(text, true) });
        setStep('Closing to install', true);
        if (await operationBusy()) throw Error('An export started while the installer was getting ready. Finish it, then install again.');
        log('Installing ' + verified.version + '; closing for the installer');
        quit();
        return { ok: true };
      } catch (error) {
        if (job) { try { fs.writeFileSync(path.join(job.storage, 'abort-' + job.id), ''); } catch { /* helper times out on its own */ } }
        log('Update install failed: ' + error.message);
        return fail(error.message);
      } finally { installPromise = null; }
    })();
    return installPromise;
  }

  function postpone(versionToPostpone) {
    const v = typeof versionToPostpone === 'string' && /^\d+\.\d+\.\d+$/.test(versionToPostpone) ? versionToPostpone : status().version;
    if (settings && v) settings.setPrivate({ updates: { postponedVersion: v } });
    manual = false;
    return emit();
  }
  function setAutomatic(on) {
    if (settings) settings.setPrivate({ updates: { automatic: !!on } });
    return emit();
  }
  // Results of an earlier install (written by the helper after this app closed).
  function reportHousekeeping(result) {
    if (!result || machine !== 'idle') return;
    if (result.state === 'installed') {
      phase = 'installed'; installedVersion = result.version; message = ''; errorKind = ''; manual = false;
    } else if (result.state === 'install-error') {
      phase = 'error'; errorKind = 'install'; message = result.message; manual = false;
    }
    emit();
  }

  return {
    checker, status, emit, check, download: downloadUpdate, install: installUpdate, postpone, setAutomatic,
    reportHousekeeping, phase: () => machine, automatic: () => prefs().automatic !== false,
  };
}

module.exports = { createUpdateController, friendlyCheckError, waitForHelper };
