<#
.SYNOPSIS
  Optional dynamic watcher that pulls Arena's approved response bundles from the
  GitHub-backed port into the laptop's SUN\port folder and stages verified
  codegen files into SUN\Workspace automatically.

  Pair with SunPing.ps1: Garlic calls sun_garlic_codegen (or sun_garlic_ask) ->
  SunPing pings Arena -> Arena writes port\responses\<id>\answer.md + code files
  and port\manifests\<id>.json -> this watcher verifies the sha256 bundle hash,
  copies files to SUN\Workspace for codegen tickets, and Garlic uses them.

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File .\Sync-Port.ps1
#>
param(
  [string]$PortDir = $PSScriptRoot,
  [string]$SunRoot = 'C:\Users\Selorm\Desktop\SUN',
  [string]$Repo = 'whtsel/Student-',
  [string]$Branch = 'arena/f87fb875-student',
  [int]$MinCheckSeconds = 3,
  [int]$MaxCheckSeconds = 120
)

$ErrorActionPreference = 'Stop'
$base = 'https://' + 'raw.' + 'githubusercontent.com/' + $Repo + '/' + $Branch + '/'
$stopFile = Join-Path $PortDir 'sync.stop'
$workspace = Join-Path $SunRoot 'Workspace'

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
  try { return (Invoke-WebRequest -Uri ($base + $Path) -UseBasicParsing -TimeoutSec 20).Content }
  catch { return $null }
}

function Get-BundleHash([string]$Dir) {
  $entries = @()
  foreach ($f in (Get-ChildItem $Dir -Recurse -File -Force)) {
    $rel = $f.FullName.Substring($Dir.Length).TrimStart('\', '/')
    if ($rel -eq 'answer.md' -or $rel.StartsWith('.')) { continue }
    $hash = (Get-FileHash $f.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
    $entries += ($rel.Replace('\', '/') + ':' + $hash)
  }
  $joined = (@($entries | Sort-Object)) -join "`n"
  $bytes = [System.Text.Encoding]::UTF8.GetBytes($joined)
  $sha = [System.Security.Cryptography.SHA256]::Create()
  try { return (($sha.ComputeHash($bytes) | ForEach-Object { $_.ToString('x2') }) -join '') }
  finally { $sha.Dispose() }
}

function Sync-Ticket([string]$Id) {
  $manifestText = Get-RawText ("port/manifests/$Id.json")
  if (-not $manifestText) { return $false }
  $answer = Get-RawText ("port/responses/$Id/answer.md")
  if (-not $answer) { return $false }
  if ($answer -notmatch '(?m)^sha256:([0-9a-f]{64})\s*$') { return $false }
  $declared = $Matches[1].ToLowerInvariant()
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

  $actual = Get-BundleHash $respDir
  if ($actual -ne $declared) {
    Write-Output "Port sync: HASH MISMATCH for ticket #$Id (declared $declared, actual $actual); files NOT staged."
    Remove-Item (Join-Path $respDir 'answer.md') -Force
    return $false
  }

  # Codegen tickets: stage the verified code directly into SUN\Workspace.
  $reqPath = Join-Path $PortDir ('requests\' + $Id + '.md')
  $isCodegen = (Test-Path $reqPath) -and [bool]((Get-Content $reqPath -Raw) -match '(?m)^Kind: codegen\s*$')
  if ($isCodegen) {
    foreach ($f in $files) {
      if ($f -match '\.\.|^[\\/]') { continue }
      $src = Join-Path $respDir $f
      $dst = Join-Path $workspace $f
      $parent = Split-Path -Parent $dst
      if ($parent) { New-Item -ItemType Directory -Force -Path $parent | Out-Null }
      Copy-Item $src $dst -Force
      $line = ((Get-Date).ToString('o') + " staged #$Id -> Workspace\$f")
      Write-Output "Port sync: $line"
      Add-Content -Path (Join-Path $workspace 'codegen-applied.log') -Value $line -Encoding UTF8
    }
  }
  Write-Output "Port sync: delivered verified response for ticket #$Id ($($files.Count) file(s), codegen=$isCodegen)."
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
  $secs = [math]::Max($MinCheckSeconds, $secs + $rand.Next(-1, 2))
  Write-Output ("Port sync next dynamic check in {0}s (waiting: {1})." -f $secs, $waiting.Count)
  Start-Sleep -Seconds $secs
}
