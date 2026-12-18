'use strict';
// Automatic update checks: at startup, every 5 minutes while online and when the window regains
// focus at least 2 minutes after the last check. Electron main-process timers are independent of
// Chromium background throttling. `enabled` follows the "Check for updates automatically" choice;
// manual checks never go through this scheduler.
const INTERVAL_MS = 5 * 60 * 1000;
const FOCUS_MS = 2 * 60 * 1000;
function bindUpdateSchedule({ window, checker, online = () => true, enabled = () => true, interval = INTERVAL_MS, focusAge = FOCUS_MS, clock = Date.now }) {
  let stopped = false;
  const check = () => { if (!stopped && enabled() && online() && !window.isDestroyed()) return checker.check(false); };
  const focus = () => { if (clock() - checker.lastAt >= focusAge) check(); };
  const timer = setInterval(check, interval);
  const stop = () => {
    stopped = true; clearInterval(timer); window.removeListener('focus', focus);
  };
  window.on('focus', focus);
  window.once('closed', stop);
  check();
  return stop;
}
module.exports = { bindUpdateSchedule, INTERVAL_MS, FOCUS_MS };
