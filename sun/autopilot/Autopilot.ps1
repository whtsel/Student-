<#
.SYNOPSIS
  Durable, resumable goal runner for SUN + Garlic 9B. Types the next unstarted
  goal from Workspace\goals.txt into the open SUN chat window automatically,
  then waits for Garlic to finish (and for any help tickets to be answered)
  before sending the next goal. No per-step prompting needed.

  Off by default: requires -Enable. Kill switch: Workspace\autopilot.stop.
  State lives in Workspace\autopilot-state.json so restarts resume, not repeat.

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File .\Autopilot.ps1 -Enable
#>
param(
  [switch]$Enable,
  [string]$SunRoot = 'C:\Users\Selorm\Desktop\SUN',
  [string]$WindowTitle = 'SUN',
  [int]$IdleSeconds = 10,
  [int]$MinWaitSeconds = 120,
  [int]$MaxWaitSeconds = 600
)

$ErrorActionPreference = 'Stop'
if (-not $Enable) {
  Write-Output 'Autopilot disabled (pass -Enable or use Start Autopilot.cmd).'
  exit 0
}

$goalsFile = Join-Path $SunRoot 'Workspace\goals.txt'
$stateFile = Join-Path $SunRoot 'Workspace\autopilot-state.json'
$stopFile = Join-Path $SunRoot 'Workspace\autopilot.stop'
$logFile = Join-Path $SunRoot 'Workspace\autopilot-log.txt'
$portDir = Join-Path $SunRoot 'port'
New-Item -ItemType Directory -Force -Path (Split-Path -Parent $goalsFile) | Out-Null

if (-not (Test-Path $goalsFile)) {
  @(
    '# One durable goal per line. Lines starting with # are ignored.',
    '# Add more goals any time; Autopilot resumes from the first unsent goal.',
    '# Example: Summarize the port contract in Workspace\port-summary.md'
  ) | Set-Content $goalsFile -Encoding UTF8
  Write-Output "Created $goalsFile — add your goals there."
  exit 0
}

$state = @{}
if (Test-Path $stateFile) {
  try {
    $loaded = Get-Content $stateFile -Raw | ConvertFrom-Json
    foreach ($p in $loaded.PSObject.Properties) { $state[$p.Name] = $p.Value }
  } catch { $state = @{} }
}
if (-not $state.ContainsKey('sent')) { $state['sent'] = @() }
function Save-State { $state | ConvertTo-Json -Depth 5 | Set-Content $stateFile -Encoding UTF8 }
function Write-Log([string]$Msg) {
  $line = ((Get-Date).ToString('o') + ' ' + $Msg)
  Write-Output $line
  Add-Content -Path $logFile -Value $line -Encoding UTF8
}

function Get-Goals {
  $out = @()
  $i = 0
  foreach ($line in (Get-Content $goalsFile)) {
    $i++
    $t = $line.Trim()
    if (-not $t -or $t.StartsWith('#')) { continue }
    $out += [pscustomobject]@{ Key = ('L' + $i + ':' + $t); Line = $i; Text = $t }
  }
  return $out
}

function Get-WaitingTickets {
  $reqDir = Join-Path $portDir 'requests'
  if (-not (Test-Path $reqDir)) { return @() }
  $waiting = @()
  foreach ($f in (Get-ChildItem $reqDir -Filter '*.md' -File | Where-Object { $_.BaseName -match '^\d+$' })) {
    $raw = Get-Content $f.FullName -Raw
    if ($raw -notmatch '(?m)^Approved by owner: yes\s*$') { continue }
    if (-not (Test-Path (Join-Path $portDir ('responses\' + $f.BaseName + '\answer.md')))) { $waiting += $f.BaseName }
  }
  return $waiting
}

Add-Type @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class AutopilotWin {
  [StructLayout(LayoutKind.Sequential)] public struct LASTINPUTINFO { public uint cbSize; public uint dwTime; }
  [DllImport("user32.dll")] public static extern bool GetLastInputInfo(ref LASTINPUTINFO plii);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
  public static uint IdleMs() { var i = new LASTINPUTINFO(); i.cbSize = (uint)Marshal.SizeOf(i); return GetLastInputInfo(ref i) ? (uint)Environment.TickCount - i.dwTime : 0u; }
  public static string ForegroundTitle() { var sb = new StringBuilder(512); GetWindowText(GetForegroundWindow(), sb, sb.Capacity); return sb.ToString(); }
}
'@

function Test-SunFocus([string]$Title) {
  return ($Title -like "*$WindowTitle*" -or $Title -like '*3081*')
}

function Send-Goal([string]$Text) {
  Add-Type -AssemblyName System.Windows.Forms
  $rand = [Random]::new()
  foreach ($ch in $Text.ToCharArray()) {
    $key = [string]$ch
    if ($key -match '[+^%~(){}\[\]]') { $key = "{$key}" }
    [System.Windows.Forms.SendKeys]::SendWait($key)
    Start-Sleep -Milliseconds $rand.Next(25, 61)
  }
  [System.Windows.Forms.SendKeys]::SendWait('{ENTER}')
}

Write-Log 'Autopilot started (durable goal runner, Ctrl+C to stop).'
while ($true) {
  if (Test-Path $stopFile) { Write-Log 'Autopilot stopped by autopilot.stop.'; exit 0 }

  $goals = @(Get-Goals)
  $sent = @($state['sent'] | ForEach-Object { [string]$_ })
  $next = $goals | Where-Object { $sent -notcontains $_.Key } | Select-Object -First 1

  $waiting = @(Get-WaitingTickets)
  if ($waiting.Count -gt 0) {
    $secs = [math]::Min(60, $MinWaitSeconds)
    Write-Log "Waiting for help ticket(s) $($waiting -join ',') to be answered; check in ${secs}s."
    Start-Sleep -Seconds $secs
    continue
  }

  if (-not $next) {
    Write-Log 'No unsent goals. Checking again in 60s (add lines to goals.txt any time).'
    Start-Sleep -Seconds 60
    continue
  }

  $lastSent = $null
  try { $lastSent = $state['lastSent'] } catch { $lastSent = $null }
  if ($lastSent) {
    $elapsed = (Get-Date) - [datetime]::Parse([string]$lastSent)
    if ($elapsed.TotalSeconds -lt $MinWaitSeconds) {
      $sleep = [int][math]::Ceiling($MinWaitSeconds - $elapsed.TotalSeconds)
      Write-Log "Giving Garlic time to finish current goal; next check in $sleep s."
      Start-Sleep -Seconds ([math]::Min($sleep, 60))
      continue
    }
  }

  $title = [AutopilotWin]::ForegroundTitle()
  $idleMs = [AutopilotWin]::IdleMs()
  if (-not (Test-SunFocus $title) -or $idleMs -lt ($IdleSeconds * 1000)) {
    $deferrals = 0
    try { $deferrals = [int]$state['deferrals'] } catch { $deferrals = 0 }
    $state['deferrals'] = $deferrals + 1
    Save-State
    $backoff = [math]::Min($MaxWaitSeconds, 20 + ($deferrals * 20))
    Write-Log "Deferred: foreground='$title', idle=$([math]::Round($idleMs / 1000, 1))s; retry in $backoff s."
    Start-Sleep -Seconds $backoff
    continue
  }

  Send-Goal $next.Text
  $sent += $next.Key
  $state['sent'] = $sent
  $state['lastSent'] = (Get-Date).ToString('o')
  $state['lastGoal'] = $next.Text
  $state['deferrals'] = 0
  Save-State
  Write-Log ("Sent goal L{0}: {1}" -f $next.Line, $next.Text)
  Start-Sleep -Seconds ([math]::Min($MinWaitSeconds, 60))
}
