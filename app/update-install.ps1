# Ruckus Mount Builder: user-initiated portable Windows update transaction.
# Compatible with Windows PowerShell 5.1. Started only after the user chose Install and restart.
param([Parameter(Mandatory=$true)][string]$JobFile)
$ErrorActionPreference='Stop'
# A caller launched from PowerShell 7 can pass a module path that hides
# Windows PowerShell's own modules. Prefer the native built-ins in this helper.
$env:PSModulePath=[IO.Path]::Combine($PSHOME,'Modules')+[IO.Path]::PathSeparator+$env:PSModulePath
$job=$null; $swapped=$false; $child=$null; $owned=@{}; $parentExited=$false; $stageCreated=$false
function Write-Json([string]$file, $value) {
  $temp=$file+'.tmp'
  [IO.File]::WriteAllText($temp, ($value | ConvertTo-Json -Depth 8), (New-Object Text.UTF8Encoding($false)))
  Move-Item -LiteralPath $temp -Destination $file -Force
}
function Log([string]$text) {
  if($null -ne $job) { Add-Content -LiteralPath (Join-Path $job.storage 'install.log') -Value ((Get-Date).ToString('o')+' '+$text) }
}
# Each preparation step goes to install.log with its time and to progress-<id>.json, which the app
# shows in the install dialog (on a busy PC these steps have taken minutes).
function Step([string]$text) {
  Log $text
  if($null -ne $job) { try { Write-Json (Join-Path $job.storage ('progress-'+$job.id+'.json')) @{id=$job.id;step=$text;helperPid=$PID} } catch {} }
}
function HashOK([string]$file,[string]$hash) {
  if(-not (Test-Path -LiteralPath $file -PathType Leaf)){return $false}
  $stream=[IO.File]::OpenRead($file)
  $digest=[Security.Cryptography.SHA256]::Create()
  try {
    $actual=[BitConverter]::ToString($digest.ComputeHash($stream)).Replace('-','')
    return $actual -ieq $hash
  } finally {$digest.Dispose();$stream.Dispose()}
}
function Assert-Absolute([string]$file) {
  if($file -notmatch '^(?:[A-Za-z]:\\|\\\\[^\\]+\\[^\\]+\\)' -or [IO.Path]::GetFullPath($file) -ine $file) { throw 'Installer paths must be canonical absolute Windows paths' }
}
function Volume-Root([string]$file) {
  if(-not ('RmbUpdateVolume' -as [type])){
    Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class RmbUpdateVolume {
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  public static extern bool GetVolumePathName(string file, StringBuilder volume, uint length);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  public static extern bool GetVolumeNameForVolumeMountPoint(string mount, StringBuilder volume, uint length);
}
'@
  }
  $buffer=New-Object Text.StringBuilder 32768
  if(-not [RmbUpdateVolume]::GetVolumePathName($file,$buffer,$buffer.Capacity)){throw 'Unable to resolve update target volume'}
  return $buffer.ToString()
}
function Volume-Id([string]$file) {
  $root=Volume-Root $file
  $buffer=New-Object Text.StringBuilder 1024
  if(-not [RmbUpdateVolume]::GetVolumeNameForVolumeMountPoint($root,$buffer,$buffer.Capacity)){throw 'Unable to identify update target volume'}
  return $buffer.ToString()
}
function Remove-RestoredStage {
  # Older clients do not recognize the new staging location. Once the exact
  # previous EXE is restored, remove our staging even if that client rolls back.
  # Keep per-user result/log records for diagnostics and later housekeeping.
  if($stageCreated -and (HashOK $job.target $job.oldSha256)){
    try {Remove-Item -LiteralPath $job.stage -Recurse -Force -ErrorAction Stop}
    catch {Log ('Staging cleanup deferred: '+[string]$_)}
  }
}
function Assert-PE([string]$file) {
  $stream=[IO.File]::OpenRead($file)
  try {
    $r=New-Object IO.BinaryReader($stream)
    if($r.ReadUInt16() -ne 0x5A4D){throw 'Update is not a PE executable'}
    $stream.Position=60; $offset=$r.ReadUInt32()
    if($offset -lt 64 -or $offset+24 -gt $stream.Length){throw 'Invalid PE offset'}
    $stream.Position=$offset
    if($r.ReadUInt32() -ne 0x4550){throw 'Invalid PE signature'}
    if($r.ReadUInt16() -notin @(0x8664,0x14c)){throw 'Invalid PE architecture'}
    $stream.Position=$offset+22
    if(($r.ReadUInt16() -band 0x2000) -ne 0){throw 'DLL payload rejected'}
  } finally {$stream.Dispose()}
}
function Wait-Unlocked([string]$file) {
  for($i=0;$i -lt 60;$i++){
    try {$s=[IO.File]::Open($file,'Open','ReadWrite','None');$s.Dispose();return}
    catch [IO.IOException] {Start-Sleep -Seconds 1}
  }
  throw 'The previous portable executable is still locked'
}
function Track-Children {
  if($null -eq $child){return}
  $all=@(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue)
  for($depth=0;$depth -lt 5;$depth++){
    foreach($p in $all){
      if($p.ProcessId -eq $child.Id -or $owned.ContainsKey([int]$p.ParentProcessId)){
        if(-not $owned.ContainsKey([int]$p.ProcessId)){$owned[[int]$p.ProcessId]=$p.CreationDate}
      }
    }
  }
}
function Stop-NewProcesses {
  Track-Children
  foreach($idValue in @($owned.Keys)){
    $p=Get-CimInstance Win32_Process -Filter "ProcessId=$idValue" -ErrorAction SilentlyContinue
    if($p -and $p.CreationDate -eq $owned[$idValue]){
      Stop-Process -Id $idValue -Force -ErrorAction SilentlyContinue
    }
  }
}
function Result([string]$state,[string]$message) {
  Write-Json (Join-Path $job.storage ('result-'+$job.id+'.json')) @{
    id=$job.id; state=$state; message=$message; helperPid=$PID; version=$job.version
  }
}
try {
  Assert-Absolute $JobFile
  $job=Get-Content -LiteralPath $JobFile -Encoding UTF8 -Raw | ConvertFrom-Json
  if($job.appId -cne 'com.techsavageworks.ruckusmountbuilder' -or $job.id -notmatch '^[a-f0-9]{24}$'){throw 'Wrong update job identity'}
  foreach($p in @($job.target,$job.payload,$job.stage,$job.storage)){Assert-Absolute $p}
  if((Split-Path -Leaf $JobFile) -cne ('install-'+$job.id+'.json') -or
     (Split-Path -Parent $JobFile) -ine $job.storage){throw 'Wrong installer job path'}
  Step 'Windows installer started'
  if($job.payload -ine (Join-Path $job.storage ('update-'+$job.sha256+'.exe'))){throw 'Wrong payload path'}
  $stageName='.ruckus-mount-builder-update-'+$job.id
  $perUserStage=Join-Path $job.storage $stageName
  $volumeStage=Join-Path (Volume-Root $job.stage) $stageName
  if($job.stage -ine $perUserStage -and $job.stage -ine $volumeStage){throw 'Wrong stage path'}
  if((Volume-Id $job.stage) -ine (Volume-Id $job.target)){throw 'Staging must be on the target volume'}
  if([IO.Path]::GetExtension($job.target) -ine '.exe'){throw 'Target must be an executable'}
  if($job.version -notmatch '^\d+\.\d+\.\d+$' -or $job.sha256 -notmatch '^[a-f0-9]{64}$' -or $job.oldSha256 -notmatch '^[a-f0-9]{64}$'){throw 'Invalid version or digest'}
  Step 'Checking the downloaded update'
  if(-not (HashOK $job.payload $job.sha256)){throw 'Downloaded update digest mismatch'}
  Assert-PE $job.payload
  $v=(Get-Item -LiteralPath $job.payload).VersionInfo
  if($v.ProductName -cne 'Ruckus Mount Builder' -or $v.ProductVersion -notmatch ('^'+[regex]::Escape($job.version)+'(?:\.0)?$')){throw 'Wrong update product or version'}
  # A signed installed copy accepts only an update validly signed by the same publisher.
  Step 'Checking the update''s signature'
  $installedSignature=Get-AuthenticodeSignature -LiteralPath $job.target
  if($installedSignature.Status -eq 'Valid'){
    $payloadSignature=Get-AuthenticodeSignature -LiteralPath $job.payload
    if($payloadSignature.Status -ne 'Valid'){throw 'The update is not validly signed'}
    if($payloadSignature.SignerCertificate.Subject -cne $installedSignature.SignerCertificate.Subject){throw 'The update is signed by a different publisher'}
  }
  Step 'Checking the installed app'
  if(-not (HashOK $job.target $job.oldSha256)){throw 'Installed executable changed since confirmation'}
  if(Test-Path -LiteralPath $job.stage){throw 'Update staging folder already exists'}
  New-Item -ItemType Directory -Path $job.stage | Out-Null
  $stageCreated=$true
  (Get-Item -LiteralPath $job.stage -Force).Attributes = [IO.FileAttributes]::Directory -bor [IO.FileAttributes]::Hidden
  $next=Join-Path $job.stage 'next.exe'; $previous=Join-Path $job.stage 'previous.exe'
  Step 'Copying the update next to the app'
  Copy-Item -LiteralPath $job.payload -Destination $next
  if(-not (HashOK $next $job.sha256)){throw 'Target-volume staged digest mismatch'}
  $health=Join-Path $job.storage ('health-'+$job.id+'.txt')
  if(Test-Path -LiteralPath $health){throw 'Health receipt already exists'}
  Log 'Payload identity, digest and target-volume staging verified'
  Write-Json (Join-Path $job.storage ('ready-'+$job.id+'.json')) @{id=$job.id;helperPid=$PID}
  # Wait for the running app to close (it quits after this helper reports ready).
  for($i=0;$i -lt 240;$i++){
    if(Test-Path -LiteralPath (Join-Path $job.storage ('abort-'+$job.id))){throw 'Update preparation cancelled'}
    if(-not (Get-Process -Id $job.parentPid -ErrorAction SilentlyContinue)){$parentExited=$true;break}
    Start-Sleep -Seconds 1
  }
  if(-not $parentExited){throw 'Previous app has not closed'}
  Wait-Unlocked $job.target
  if(-not (HashOK $job.target $job.oldSha256)){throw 'Installed executable changed before replacement'}
  try {
    [IO.File]::Replace($next,$job.target,$previous,$true)
    $swapped=$true
  } catch [PlatformNotSupportedException] {
    Move-Item -LiteralPath $job.target -Destination $previous
    $swapped=$true
    Move-Item -LiteralPath $next -Destination $job.target
  } catch [NotSupportedException] {
    Move-Item -LiteralPath $job.target -Destination $previous
    $swapped=$true
    Move-Item -LiteralPath $next -Destination $job.target
  }
  $env:RMB_HEALTH_FILE=$health
  $env:RMB_HEALTH_TOKEN=$job.healthToken
  $child=Start-Process -FilePath $job.target -PassThru
  $healthy=$false
  # The portable EXE unpacks itself first; on a busy PC the first start has taken over 5 minutes.
  for($i=0;$i -lt 600;$i++){
    Track-Children
    Start-Sleep -Seconds 1
    if(-not (Test-Path -LiteralPath $health -PathType Leaf)){continue}
    $newExited=$false
    try {
      $receipt=Get-Content -LiteralPath $health -Encoding UTF8 -Raw | ConvertFrom-Json
      if($receipt.token -ceq $job.healthToken -and $receipt.version -ceq $job.version -and
         $receipt.windowVisible -eq $true -and $receipt.rendererReady -eq $true){
        $live=Get-Process -Id $receipt.pid -ErrorAction SilentlyContinue
        if($live -and $live.MainWindowHandle -ne 0){
          Start-Sleep -Seconds 3
          $live=Get-Process -Id $receipt.pid -ErrorAction SilentlyContinue
          if($live -and $live.MainWindowHandle -ne 0){$healthy=$true;break}
          if(-not $live){$newExited=$true}
        }
        if(-not $live){$newExited=$true}
      }
    } catch { }
    if($newExited){
      $running=@(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { $_.Name -ieq (Split-Path -Leaf $job.target) } | ForEach-Object { [string]$_.ProcessId })
      Log ('New version confirmed its window from pid '+$receipt.pid+', which then closed; app processes still running: '+($running -join ', '))
      throw 'New application exited before health confirmation'
    }
  }
  if(-not $healthy){throw 'New app did not confirm a responsive visible window'}
  Result 'success' 'The new version opened successfully.'
  Log 'Responsive visible window confirmed; cleanup deferred until helper exit'
  exit 0
} catch {
  $failure=[string]$_
  if($null -eq $job){Write-Error $failure;exit 1}
  Log ('Install failed: '+$failure)
  Remove-Item Env:RMB_HEALTH_FILE -ErrorAction SilentlyContinue
  Remove-Item Env:RMB_HEALTH_TOKEN -ErrorAction SilentlyContinue
  if($swapped){
    Stop-NewProcesses
    try {
      if(Test-Path -LiteralPath $job.target){Wait-Unlocked $job.target}
      if(-not (HashOK $previous $job.oldSha256)){throw 'Rollback backup unavailable'}
      if(Test-Path -LiteralPath $job.target){Remove-Item -LiteralPath $job.target -Force}
      Move-Item -LiteralPath $previous -Destination $job.target
      Start-Process -FilePath $job.target | Out-Null
      Result 'rolled-back' ('Update failed; the previous version was restored. '+$failure)
      Log 'Previous executable restored and restarted'
      Remove-RestoredStage
    } catch {
      Result 'recovery-required' ('Manual recovery required: '+[string]$_)
      Log ('Automatic rollback failed: '+[string]$_)
    }
  } else {
    Result 'failed' $failure
    Remove-RestoredStage
    if($parentExited -and (HashOK $job.target $job.oldSha256)){
      Start-Process -FilePath $job.target | Out-Null
    }
  }
  exit 1
}
