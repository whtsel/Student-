<#
.SYNOPSIS
  Self-contained fix for Node fetch's 300s headersTimeout on slow PS4 Garlic
  prompt reads. Downloads undici@7.19.1 (one 372KB tarball), writes the
  preload script, and adds NODE_OPTIONS to Start SUN.cmd. Safe to re-run.
#>
param(
  [string]$SunRoot = 'C:\Users\Selorm\Desktop\SUN'
)

$ErrorActionPreference = 'Stop'
$installerDir = Join-Path $SunRoot 'installer'
$undiciDir = Join-Path $installerDir 'node_modules\undici'
New-Item -ItemType Directory -Force -Path $undiciDir | Out-Null

if (-not (Test-Path (Join-Path $undiciDir 'package.json'))) {
  $tgz = Join-Path $env:TEMP 'undici-7.19.1.tgz'
  $u = 'https://' + 'registry.' + 'npmjs.org/' + 'undici/-/undici-7.19.1.tgz'
  Invoke-WebRequest -Uri $u -OutFile $tgz -UseBasicParsing
  & tar.exe -xzf $tgz -C $undiciDir --strip-components=1
  if ($LASTEXITCODE -ne 0) { throw 'undici extraction failed; ensure tar.exe is available.' }
  Write-Output ('undici installed: ' + (Test-Path (Join-Path $undiciDir 'index.js')))
}

$preload = @'
// Preloaded by Start SUN.cmd via NODE_OPTIONS=--require=...
// Raises Node/undici fetch headersTimeout & bodyTimeout from 300s to 30 min so
// slow PS4 Garlic prompt reads are not aborted before response headers arrive.
try {
  const { Agent, setGlobalDispatcher } = require('undici');
  setGlobalDispatcher(new Agent({
    headersTimeout: 1800000,
    bodyTimeout: 1800000,
    connectTimeout: 60000,
    keepAliveTimeout: 60000,
  }));
  console.log('[garlic-fetch] undici headersTimeout/bodyTimeout = 1800000ms');
} catch (err) {
  console.warn('[garlic-fetch] undici preload failed:', err.message);
}
'@
[System.IO.File]::WriteAllText((Join-Path $installerDir 'garlic-fetch-preload.cjs'), $preload, (New-Object System.Text.UTF8Encoding($false)))

$launcher = Join-Path $SunRoot 'Start SUN.cmd'
if (-not (Test-Path $launcher)) { throw "Launcher not found: $launcher" }
$text = Get-Content $launcher -Raw
if ($text -notmatch 'garlic-fetch-preload\.cjs') {
  $line = 'set "NODE_OPTIONS=--require=%SUN_ROOT%installer\garlic-fetch-preload.cjs %NODE_OPTIONS%"'
  if ($text -match '(?m)^(.*set "DSH_PROFILE=sun".*)$') {
    $text = $text -replace '(?m)^(.*set "DSH_PROFILE=sun".*)$', ('$1' + "`r`n" + $line)
  } else {
    $text = $text -replace '(?m)^(@echo off.*)$', ('$1' + "`r`n" + $line)
  }
  [System.IO.File]::WriteAllText($launcher, $text, (New-Object System.Text.UTF8Encoding($false)))
  Write-Output 'Start SUN.cmd updated with undici preload.'
} else {
  Write-Output 'Start SUN.cmd already has undici preload.'
}
Write-Output 'Done. Restart SUN to apply the 30-minute fetch timeout.'
