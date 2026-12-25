<#
.SYNOPSIS
  Installs an undici preload into SUN so Node's global fetch uses a 30-minute
  headersTimeout/bodyTimeout instead of the 300s default that aborts PS4 Garlic
  prompt reads. Safe to re-run; no credentials touched.
#>
param(
  [string]$SunRoot = 'C:\Users\Selorm\Desktop\SUN',
  [string]$InstallerDir = $PSScriptRoot
)

$ErrorActionPreference = 'Stop'
$undiciSrc = Join-Path $InstallerDir 'undici'
$preloadSrc = Join-Path $InstallerDir 'garlic-fetch-preload.cjs'
if (-not (Test-Path $undiciSrc)) { throw "undici package not found: $undiciSrc" }
if (-not (Test-Path $preloadSrc)) { throw "preload script not found: $preloadSrc" }

$nodeModules = Join-Path $SunRoot 'installer\node_modules'
New-Item -ItemType Directory -Force -Path $nodeModules | Out-Null
Copy-Item $undiciSrc (Join-Path $nodeModules 'undici') -Recurse -Force
Copy-Item $preloadSrc (Join-Path $SunRoot 'installer\garlic-fetch-preload.cjs') -Force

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
Write-Output 'undici 30-minute fetch timeout installed. Restart SUN to apply.'
