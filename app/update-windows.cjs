'use strict';
// Windows identity of a downloaded update: product name and version from its version resource
// and, when the running copy is Authenticode-signed, a valid signature from the same signer.
// Unsigned running copies (development and CI builds) skip only the signature comparison.
const { execFile } = require('node:child_process');
const path = require('node:path');
const { PRODUCT } = require('./update-core.cjs');
const COMMAND = [
  "$ErrorActionPreference='Stop'",
  "$env:PSModulePath=[IO.Path]::Combine($PSHOME,'Modules')+[IO.Path]::PathSeparator+$env:PSModulePath",
  '$v=(Get-Item -LiteralPath $env:RMB_VERIFY_FILE).VersionInfo',
  "if($v.ProductName -cne $env:RMB_VERIFY_PRODUCT){throw 'Wrong executable product'}",
  "if($v.ProductVersion -notmatch ('^'+[regex]::Escape($env:RMB_VERIFY_VERSION)+'(?:\\.0)?$')){throw 'Wrong executable version'}",
  'if($env:RMB_VERIFY_CURRENT){',
  '  $running=Get-AuthenticodeSignature -LiteralPath $env:RMB_VERIFY_CURRENT',
  "  if($running.Status -eq 'Valid'){",
  '    $next=Get-AuthenticodeSignature -LiteralPath $env:RMB_VERIFY_FILE',
  "    if($next.Status -ne 'Valid'){throw 'The update is not validly signed'}",
  "    if($next.SignerCertificate.Subject -cne $running.SignerCertificate.Subject){throw 'The update is signed by a different publisher'}",
  '  }',
  '}',
].join('\n');
function powershell() {
  return path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}
// running: path of the running portable EXE (PORTABLE_EXECUTABLE_FILE), or empty in development.
function verifyWindowsIdentity(file, expectedVersion, running = '', run = execFile) {
  if (process.platform !== 'win32') return Promise.resolve();
  return new Promise((resolve, reject) => {
    run(powershell(), ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', COMMAND],
      { env: { ...process.env, RMB_VERIFY_FILE: file, RMB_VERIFY_VERSION: expectedVersion, RMB_VERIFY_PRODUCT: PRODUCT, RMB_VERIFY_CURRENT: running || '' },
        windowsHide: true, timeout: 300000 }, // Windows PowerShell has taken 3 minutes to start on a busy PC
      (error, _stdout, stderr) => {
        if (!error) { resolve(); return; }
        const detail = /not validly signed|different publisher/.exec(String(stderr || ''));
        reject(Error(detail ? 'Update signature check failed: ' + detail[0].replace(/^./, c => c.toLowerCase()) + '.' : 'Update Windows identity/version verification failed'));
      });
  });
}
module.exports = { verifyWindowsIdentity, COMMAND };
