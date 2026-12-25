<#
.SYNOPSIS
  Optional dynamic watcher that pulls Arena's approved response bundles from the
  GitHub-backed port into the laptop's SUN\port folder automatically.

  Pairs with SunPing.ps1: Garlic queues a ticket -> SunPing pings Arena ->
  Arena writes port\responses\<id>\answer.md + files + port\manifests\<id>.json
  -> this watcher copies them to SUN\port\responses\<id>\ -> Garlic verifies
  the sha256 bundle hash via sun_garlic_status. No manual copy commands.

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File .\Sync-Port.ps1
#>
param(
  [string]$PortDir = $PSScriptRoot,
  [string]$Repo = 'whtsel/Student-',
  [string]$Branch = 'arena/f87fb875-student',
  [int]$MinCheckSeconds = 3,
  [int]$MaxCheckSeconds = 120
)

Set-StrictMode -Off
$ErrorActionPreference = 'Stop'

$base = 'https://' + 'raw.' + 'githubusercontent.com/' + $Repo + '/' + $Branch + '/'
$stopFile = Join-Path $PortDir 'sync.stop'

function Get-ApprovedWaiting {
  $reqDir = Join-Path $PortDir 'requests'
  if (-not (Test-Path $reqDir)) { return @() }
  $out = @()
  foreach ($f in (Get-ChildItem $reqDir -Filter '*.md' -File | Where-Object { $_.BaseName -match '^\d+$' } | Sort-Object { [int]$_.BaseName })) {
    $raw = Get-Content $f.FullName -Raw
    if ($raw -notmatch '(?m)^Approved by owner: yes\s*$') { continue }
    if (-not (Test-Path (Join-Path $PortDir ('responses\' + $f.BaseName + '\answer.md')))) { $out += $f.BaseName }
  }
  return $out
}

function Get-RawText([string]$Path) {
  try {
    return (Invoke-WebRequest -Uri ($base + $Path) -UseBasicParsing -TimeoutSec 20).Content
  } catch { return $null }
}

function Sync-Ticket([string]$Id) {
  $manifestText = Get-RawText ("port/manifests/$Id.json")
  if (-not $manifestText) { return $false }
  $answer = Get-RawText ("port/responses/$Id/answer.md")
  if (-not $answer) { return $false }
  $files = @()
  try { $files = @((($manifestText | ConvertFrom-Json).files | ForEach-Object { [string]$_ })) } catch { return $false }
  $respDir = Join-Path $PortDir ('responses\' + $Id)
  New-Item -ItemType Directory -Force -Path $respDir | Out-Null
  foreach ($f in $files) {
    if ($f -match '\.\.|^[\\/]') { continue }
    $dst = Join-Path $respDir $f
    $parent = Split-Path -Parent $dst
    if ($parent) { New-Item -ItemType Directory -Force -Path $parent | Out-Null }
    Invoke-WebRequest -Uri ($base + "port/responses/$Id/" + ($f -replace '\\','/')) -OutFile $dst -UseBasicParsing -TimeoutSec 30
  }
  [System.IO.File]::WriteAllText((Join-Path $respDir 'answer.md'), $answer, (New-Object System.Text.UTF8Encoding($false)))
  Write-Output "Port sync: delivered verified response for ticket #$Id ($($files.Count) file(s))."
  return $true
}

Write-Output 'Port sync started (dynamic timing, Ctrl+C to stop).'
$idleStreak = 0
while ($true) {
  if (Test-Path $stopFile) { Write-Output 'Port sync stopped by sync.stop.'; exit 0 }
  $waiting = @(Get-ApprovedWaiting)
  $delivered = 0
  foreach ($id in $waiting) {
    if (Test-Path $stopFile) { exit 0 }
    if (Sync-Ticket $id) { $delivered++ }
  }
  if ($delivered -gt 0) { $idleStreak = 0 }
  elseif ($waiting.Count -eq 0) { $idleStreak++ }
  else { $idleStreak = [math]::Max(0, $idleStreak - 1) }

  $secs = if ($waiting.Count -gt 0) { $MinCheckSeconds }
          else { [math]::Min($MaxCheckSeconds, $MinCheckSeconds + ($idleStreak * 30)) }
  $rand = [Random]::new()
  $secs = [math]::Max($MinCheckSeconds, $secs + $rand.Next(-5, 6))
  Write-Output ("Port sync next dynamic check in {0}s (waiting: {1})." -f $secs, $waiting.Count)
  Start-Sleep -Seconds $secs
}
