<#
.SYNOPSIS
  SUN <-> Arena help port control. Auto-approval is ON by default.

  No arguments: print the approval sheet with every exact Garlic request.
  -Auto off: create auto-approve.stop (new tickets require manual approval).
  -Auto on: remove auto-approve.stop (resume auto-approval).
  -Approve 1,2 / -ApproveAll: approve tickets queued while auto was off.
  -Approve 1,2 also writes approved-batch.json (SunPing reads it) and pushes
  best-effort through the GitHub-backed port.

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File .\approve.ps1
  powershell -NoProfile -ExecutionPolicy Bypass -File .\approve.ps1 -Auto off
  powershell -NoProfile -ExecutionPolicy Bypass -File .\approve.ps1 -Auto on
#>
param(
  [string[]]$Approve = @(),
  [switch]$ApproveAll,
  [ValidateSet('on','off')][string]$Auto,
  [string]$PortDir = $PSScriptRoot
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$stopFile = Join-Path $PortDir 'auto-approve.stop'
if ($Auto -eq 'off') {
  New-Item -ItemType File -Force -Path $stopFile | Out-Null
  Write-Output 'Auto-approve OFF: new help tickets will wait for manual approval.'
  exit 0
}
if ($Auto -eq 'on') {
  if (Test-Path $stopFile) { Remove-Item $stopFile -Force }
  Write-Output 'Auto-approve ON: bounded help tickets are approved and eligible for SunPing.'
  exit 0
}

$reqDir = Join-Path $PortDir 'requests'
if (-not (Test-Path $reqDir)) {
  Write-Output 'Approval sheet: no tickets queued.'
  exit 0
}

function Get-Ticket([string]$Id) {
  $path = Join-Path $reqDir ($Id + '.md')
  if (-not (Test-Path $path)) { return $null }
  return Get-Content $path -Raw
}

$tickets = Get-ChildItem $reqDir -Filter '*.md' -File |
  Where-Object { $_.BaseName -match '^\d+$' } |
  Sort-Object { [int]$_.BaseName }

Write-Output '=== SUN help port: owner approval sheet ==='
$allApproved = @()
foreach ($f in $tickets) {
  $raw = Get-Content $f.FullName -Raw
  $approved = [bool]($raw -match '(?m)^Approved by owner: yes\s*$')
  $goal = if ($raw -match '(?m)^Goal: (.*)$') { $Matches[1] } else { '' }
  $request = if ($raw -match '(?m)^Garlic request: (.*)$') { $Matches[1] } else { '' }
  $status = if ($approved) { 'APPROVED' } else { 'PENDING' }
  Write-Output ''
  Write-Output ("#{0} [{1}] {2}" -f $f.BaseName, $status, $goal)
  Write-Output ("  Exact Garlic request: {0}" -f $request)
  if ($approved) { $allApproved += $f.BaseName }
}
Write-Output ''

# One-command whole-batch approval after reviewing the sheet above.
# Still an explicit manual action: nothing is sent until this is run.
if ($ApproveAll) {
  foreach ($f in $tickets) {
    $raw = Get-Content $f.FullName -Raw
    if ($raw -match '(?m)^Approved by owner: pending\s*$') { $Approve += $f.BaseName }
  }
}

$newlyApproved = @()
foreach ($id in $Approve) {
  $id = $id.Trim()
  if ($id -notmatch '^\d+$') { Write-Warning "Ignoring invalid ticket id '$id'."; continue }
  $raw = Get-Ticket $id
  if ($null -eq $raw) { Write-Warning "Ticket #$id not found."; continue }
  if ($raw -match '(?m)^Approved by owner: yes\s*$') { continue }
  $updated = $raw -replace '(?m)^Approved by owner: pending\s*$', 'Approved by owner: yes'
  if ($updated -eq $raw) { Write-Warning "Ticket #$id has no pending marker; not approving."; continue }
  [System.IO.File]::WriteAllText((Join-Path $reqDir ($id + '.md')), $updated, (New-Object System.Text.UTF8Encoding($false)))
  $newlyApproved += $id
  $allApproved += $id
  Write-Output "Approved ticket #$id"
}

if ($newlyApproved.Count -gt 0) {
  $allApproved = @($allApproved | Select-Object -Unique | Sort-Object { [int]$_ })
  $batch = [ordered]@{ ids = $allApproved; updated = (Get-Date).ToString('o') }
  $batchPath = Join-Path $PortDir 'approved-batch.json'
  $batch | ConvertTo-Json -Depth 4 | Set-Content $batchPath -Encoding UTF8

  # Best-effort GitHub-backed sync, strictly inside a whtsel/Student- checkout.
  $repoRoot = Split-Path -Parent $PortDir
  try {
    $inside = & git -C $repoRoot rev-parse --is-inside-work-tree 2>$null
    $remote = & git -C $repoRoot remote get-url origin 2>$null
    if ($inside.Trim() -eq 'true' -and $remote -match 'whtsel/Student-(\.git)?\s*$') {
      & git -C $repoRoot add port | Out-Null
      $staged = & git -C $repoRoot diff --cached --name-only
      if ($staged.Trim()) {
        & git -C $repoRoot commit -m ("SUN port: approve help batch " + ($newlyApproved -join ',')) | Out-Null
        & git -C $repoRoot push origin 'HEAD:arena/f87fb875-student' | Out-Null
        Write-Output 'Approved batch pushed to whtsel/Student-.'
      }
    }
  } catch {
    Write-Output ('Git sync skipped: ' + $_.Exception.Message)
  }

  Write-Output ''
  Write-Output 'Allowed SunPing messages (approved tickets only):'
  foreach ($id in $newlyApproved) {
    $resp = Join-Path $PortDir ('responses\' + $id + '\answer.md')
    if (-not (Test-Path $resp)) { Write-Output ("  handle sun-port #{0}" -f $id) }
  }
}
