<#
.SYNOPSIS
  One-click installer for the SUN <-> Garlic 9B bridge update.
  Run Install-Garlic.cmd (or this script) after extracting the update zip.
#>
param(
  [string]$SunRoot = 'C:\Users\Selorm\Desktop\SUN',
  [string]$UpdateRoot = ''
)

$ErrorActionPreference = 'Stop'
if (-not $UpdateRoot) {
  # Script lives in <update-root>\installer\, so the package root is its parent.
  $UpdateRoot = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
}
$dshCmd = Join-Path $SunRoot 'engine\node_modules\.bin\dsh.cmd'

if (-not (Test-Path $dshCmd)) {
  throw "SUN engine not found at $dshCmd. Extract SUN_Copy.zip into $SunRoot first, then run this installer again."
}

function Copy-Tree($From, $To) {
  $parent = Split-Path -Parent $To
  New-Item -ItemType Directory -Force -Path $parent | Out-Null
  Copy-Item -Path $From -Destination $To -Recurse -Force
}

Write-Host '[1/5] Copying sun-garlic-bridge plugin...'
Copy-Tree (Join-Path $UpdateRoot 'sun\plugins\sun-garlic-bridge') (Join-Path $SunRoot 'plugins\sun-garlic-bridge')
# SUN's local plugins use their own node_modules; give the bridge the same
# resolvable @deepseek-ai/* packages so defineTool imports do not fail.
$wbModules = Join-Path $SunRoot 'plugins\sun-workbench\node_modules'
$bridgeModules = Join-Path $SunRoot 'plugins\sun-garlic-bridge\node_modules'
if ((Test-Path $wbModules) -and -not (Test-Path (Join-Path $bridgeModules '@deepseek-ai\dsh-tools'))) {
  Copy-Item $wbModules $bridgeModules -Recurse -Force
}

Write-Host '[2/5] Merging Garlic settings into profile cordis.patch.yml, copying port and notes...'
$homePatch = Join-Path $SunRoot 'dsh-home\profiles\sun\cordis.patch.yml'
$patchText = Get-Content $homePatch -Raw
$patchText = $patchText -replace '172\.20\.10\.2', '10.173.225.98'
$patchText = $patchText -replace '(?m)^(\s*provider: )google\s*$', '${1}ps4-garlic'
$patchText = $patchText -replace '(?m)^(\s*model: )gemini-2\.5-flash\s*$', '${1}Qwen3.5-9B'
if ($patchText -match '(?s)(\n\s{6}ps4-garlic:.*?)(?=\n\s{6}\S|\z)') {
  $block = $Matches[1]
  if ($block -match 'streamIdleTimeoutMs:') {
    $newBlock = $block -replace 'streamIdleTimeoutMs:\s*\d+', 'streamIdleTimeoutMs: 1800000'
  } else {
    $newBlock = $block -replace '(?m)^(\s*baseURL: .*)$', "`$1`n        streamIdleTimeoutMs: 1800000"
  }
  $patchText = $patchText.Replace($block, $newBlock)
}
if ($patchText -notmatch 'dsh-compaction-tool-result-pruner') {
  $patchText += @'

- id: dsh-compaction-tool-result-pruner
  name: '@deepseek-ai/dsh-compaction-tool-result-pruner'
  config:
    thresholdChars: 2400
    headChars: 1500
    tailChars: 600

- id: dsh-compaction-basic
  name: '@deepseek-ai/dsh-compaction-basic'
  config:
    modelPolicies:
      - provider: ps4-garlic
        model: Qwen3.5-9B
        thresholdRatio: 0.25
        headroomTokens: 8192
        retainTokens: 8000
        maxTokens: 2048
'@
}
# Disable local write/edit so Garlic routes code generation through the port.
if ($patchText -notmatch '(?m)^\s*name: ''@deepseek-ai/dsh-tool-fs''') {
  $patchText = $patchText.TrimEnd() + "`n`n- id: tool-fs`n  name: '@deepseek-ai/dsh-tool-fs'`n  config:`n    write: false`n    edit: false`n"
}

# Fixed standing persona so Garlic uses sun_garlic_codegen / sun_garlic_status on
# its own. Static text = byte-stable system prompt = prefix cache stays warm.
$personaFile = Join-Path $UpdateRoot 'sun\garlic-persona.txt'
if (Test-Path $personaFile) {
  $personaLines = (Get-Content $personaFile -Raw).TrimEnd() -split "`r?`n" | ForEach-Object { '      ' + $_ }
  $personaBlock = "- id: system-prompt`n  name: '@deepseek-ai/dsh-system-prompt'`n  config:`n    personaPrefix: |-`n" + ($personaLines -join "`n")
  if ($patchText -match '(?s)- id: system-prompt\s*\n\s*name: ''@deepseek-ai/dsh-system-prompt''') {
    $patchText = [regex]::Replace($patchText,
      "(?s)- id: system-prompt\s*\n\s*name: '@deepseek-ai/dsh-system-prompt'.*?(?=\r?\n- id: |\z)",
      $personaBlock)
  } else {
    $patchText = $patchText.TrimEnd() + "`n`n" + $personaBlock + "`n"
  }
}
[System.IO.File]::WriteAllText($homePatch, $patchText, (New-Object System.Text.UTF8Encoding($false)))
if (Test-Path $personaFile) { Copy-Item $personaFile (Join-Path $SunRoot 'garlic-persona.txt') -Force }
New-Item -ItemType Directory -Force -Path (Join-Path $SunRoot 'port') | Out-Null
Copy-Item (Join-Path $UpdateRoot 'port\*') (Join-Path $SunRoot 'port') -Recurse -Force
Copy-Tree (Join-Path $UpdateRoot 'sunping') (Join-Path $SunRoot 'sunping')
Copy-Tree (Join-Path $UpdateRoot 'sun\autopilot') (Join-Path $SunRoot 'autopilot')
Copy-Item (Join-Path $UpdateRoot 'sun\INTEGRATION-NOTES.md') (Join-Path $SunRoot 'INTEGRATION-NOTES.md') -Force

Write-Host '[3/5] Updating profile package.json...'
$profilePkg = Join-Path $SunRoot 'dsh-home\profiles\sun\package.json'
$pkg = Get-Content $profilePkg -Raw | ConvertFrom-Json
$dep = '@local/sun-garlic-bridge'
if (-not $pkg.dependencies.PSObject.Properties[$dep]) {
  $pkg.dependencies | Add-Member -NotePropertyName $dep -NotePropertyValue 'link:C:/Users/Selorm/Desktop/SUN/plugins/sun-garlic-bridge'
}
if ($pkg.dsh.profile.bundles -notcontains $dep) {
  $pkg.dsh.profile.bundles += $dep
}
$json = $pkg | ConvertTo-Json -Depth 10
[System.IO.File]::WriteAllText($profilePkg, $json, (New-Object System.Text.UTF8Encoding($false)))

Write-Host '[4/5] Writing Start SUN (Garlic).cmd launcher...'
$launcher = @'
@echo off
setlocal
title SUN - Garlic 9B (offline)
set "SUN_ROOT=%~dp0"
set "DSH_HOME=%SUN_ROOT%dsh-home"
set "DSH_PROFILE=sun"
set "NODE_OPTIONS=--require=%SUN_ROOT%installer\garlic-fetch-preload.cjs %NODE_OPTIONS%"
for %%V in (DSH_PROFILE_DIR DSH_SESSION_ID DSH_WEB_URL DSH_SHELL AUTO_AGENT_POOL_MODE AUTO_AGENT_POOL_PORT) do set "%%V="
cd /d "%SUN_ROOT%Workspace"
echo Starting SUN with Garlic 9B overlay on http://127.0.0.1:3081 ...
echo Keep this window open while using SUN.
call "%SUN_ROOT%engine\node_modules\.bin\dsh.cmd" --profile sun --port 3081
if errorlevel 1 (
  echo.
  echo [ERROR] SUN could not start. Check the console output above.
  pause
)
endlocal
'@
[System.IO.File]::WriteAllText((Join-Path $SunRoot 'Start SUN (Garlic).cmd'), $launcher, (New-Object System.Text.UTF8Encoding($false)))

Write-Host '[5/5] Linking profile dependencies (best effort)...'
try {
  $env:DSH_HOME = Join-Path $SunRoot 'dsh-home'
  $env:DSH_PROFILE = 'sun'
  & $dshCmd plugin --profile sun install
} catch {
  Write-Warning "Profile dependency install did not finish: $($_.Exception.Message)"
  Write-Warning 'Run manually if needed: dsh plugin --profile sun install'
}

Write-Host ''
Write-Host 'DONE. Next steps:'
Write-Host '  1. On the PS4, open Garlic 9B and press L3 so it shows API · 10.173.225.98:8080'
Write-Host '  2. Double-click "Start SUN (Garlic).cmd" in' $SunRoot
Write-Host '  3. In SUN select "PS4 Garlic 9B (offline)" and try a small task'
Write-Host '  4. Do not touch the PS4 chat/keyboard/voice/Python while SUN is running'
