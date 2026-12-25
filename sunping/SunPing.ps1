<#
.SYNOPSIS
  Optional, off-by-default helper that types a short approved SUN port ping into
  the open Arena chat at a human pace. Never sends arbitrary text or credentials.

  Cooldown and check timing are DYNAMIC by default: immediate (3s checks, no
  cooldown, once per ticket) while an approved ticket waits for code/help,
  backing off gradually when idle. Pass -CooldownMinutes to force a fixed value.

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File .\SunPing.ps1 -Enable -Message "handle sun-port #42"
  powershell -NoProfile -ExecutionPolicy Bypass -File .\SunPing.ps1 -Enable -Watch
#>
param(
  [switch]$Enable,
  [string]$Message = '',
  [switch]$Watch,
  [string]$WindowTitle = 'Arena',
  [int]$IdleSeconds = 10,
  [double]$CooldownMinutes = 0,
  [int]$MinCheckSeconds = 3,
  [int]$MaxCheckSeconds = 120,
  [string]$StateFile = (Join-Path $PSScriptRoot 'sunping-state.json'),
  [string]$PortDir = (Join-Path (Split-Path -Parent $PSScriptRoot) 'port')
)

# Keep permissive property access: Windows PowerShell StrictMode throws on
# scalar .Count / missing hashtable keys, which broke dynamic watch loops.
Set-StrictMode -Off
$ErrorActionPreference = 'Stop'

if (-not $Enable) {
  Write-Output 'SunPing disabled (pass -Enable to allow typing).'
  exit 0
}

$stopFile = Join-Path $PSScriptRoot 'sunping.stop'
function Test-KillSwitch {
  if (Test-Path $stopFile) {
    Write-Output 'SunPing stopped by sunping.stop.'
    return $true
  }
  return $false
}
if (Test-KillSwitch) { exit 0 }

$state = @{}
if (Test-Path $StateFile) {
  try {
    $loaded = Get-Content $StateFile -Raw | ConvertFrom-Json
    foreach ($prop in $loaded.PSObject.Properties) { $state[$prop.Name] = $prop.Value }
  } catch { $state = @{} }
}
function Save-State {
  $state | ConvertTo-Json -Depth 4 | Set-Content $StateFile -Encoding UTF8
}

function Get-WaitingTickets {
  $reqDir = Join-Path $PortDir 'requests'
  if (-not (Test-Path $reqDir)) { return @() }
  $waiting = @()
  foreach ($f in (Get-ChildItem $reqDir -Filter '*.md' -File | Where-Object { $_.BaseName -match '^\d+$' } | Sort-Object { [int]$_.BaseName })) {
    $raw = Get-Content $f.FullName -Raw
    if ($raw -notmatch '(?m)^Approved by owner: yes\s*$') { continue }
    $resp = Join-Path $PortDir ('responses\' + $f.BaseName + '\answer.md')
    if (-not (Test-Path $resp)) { $waiting += $f.BaseName }
  }
  return $waiting
}

# Dynamic cooldown: none for a fresh waiting ticket (once-per-ticket via sentIds),
# otherwise 2/4/6... up to 15 min based on deferrals so idle never gets spammed.
function Get-DynamicCooldown([string[]]$Waiting) {
  if ($CooldownMinutes -gt 0) { return $CooldownMinutes }
  if ($Waiting.Count -gt 0) { return 0.0 }
  $deferrals = 0
  try { $deferrals = [int]$state['deferrals'] } catch { $deferrals = 0 }
  return [math]::Min(15.0, 2.0 + ($deferrals * 2.0))
}

# Dynamic check cadence for -Watch: fast during active help, slow when quiet.
function Get-DynamicCheckSeconds([string[]]$Waiting) {
  if ($Waiting.Count -gt 0) { return $MinCheckSeconds }
  $deferrals = 0
  try { $deferrals = [int]$state['deferrals'] } catch { $deferrals = 0 }
  $secs = [math]::Min($MaxCheckSeconds, $MinCheckSeconds + ($deferrals * 30))
  $rand = [Random]::new()
  return [int][math]::Max($MinCheckSeconds, $secs + $rand.Next(-5, 6))
}

function Test-Approved([string]$TicketId) {
  $batchPath = Join-Path $PortDir 'approved-batch.json'
  $approved = $false
  if (Test-Path $batchPath) {
    try {
      $batch = Get-Content $batchPath -Raw | ConvertFrom-Json
      $approved = @($batch.ids | ForEach-Object { [string]$_ }) -contains $TicketId
    } catch { $approved = $false }
  }
  $ticketPath = Join-Path $PortDir ('requests\' + $TicketId + '.md')
  if ($approved -and (Test-Path $ticketPath)) {
    $approved = [bool]((Get-Content $ticketPath -Raw) -match '(?m)^Approved by owner: yes\s*$')
  }
  return $approved
}

Add-Type @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class SunPingWin {
  [StructLayout(LayoutKind.Sequential)] public struct LASTINPUTINFO { public uint cbSize; public uint dwTime; }
  [DllImport("user32.dll")] public static extern bool GetLastInputInfo(ref LASTINPUTINFO plii);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
  public static uint IdleMs() { var i = new LASTINPUTINFO(); i.cbSize = (uint)Marshal.SizeOf(i); return GetLastInputInfo(ref i) ? (uint)Environment.TickCount - i.dwTime : 0u; }
  public static string ForegroundTitle() { var sb = new StringBuilder(512); GetWindowText(GetForegroundWindow(), sb, sb.Capacity); return sb.ToString(); }
}
'@

# Returns 0=sent, 1=cooldown/deferred, 2=refused/error
function Invoke-SunPingOnce([string]$Candidate) {
  if ($Candidate -match '^handle sun-port #(?<id>\d+)(-\d+)?$') {
    $ticketId = $Matches['id']
  } else {
    throw 'SunPing rejects messages outside the allowlist: "handle sun-port #<id>".'
  }

  if (-not (Test-Approved $ticketId)) {
    Write-Output "SunPing refused: ticket #$ticketId is not approved. Run port\approve.ps1 to review."
    return 2
  }

  $sentIds = @()
  try { $sentIds = @($state['sentIds'] | ForEach-Object { [string]$_ }) } catch { $sentIds = @() }
  if ($sentIds -contains $ticketId) { return 1 }

  $waiting = @(Get-WaitingTickets)
  $limit = Get-DynamicCooldown $waiting
  $lastSent = $null
  try { $lastSent = $state['lastSent'] } catch { $lastSent = $null }
  if ($lastSent) {
    $elapsed = (Get-Date) - [datetime]::Parse([string]$lastSent)
    if ($elapsed.TotalMinutes -lt $limit) {
      $left = [math]::Round($limit - $elapsed.TotalMinutes, 1)
      Write-Output "SunPing dynamic cooldown active ($left min left of $limit min)."
      return 1
    }
  }

  $title = [SunPingWin]::ForegroundTitle()
  $idleMs = [SunPingWin]::IdleMs()
  if ($title -notlike "*$WindowTitle*" -or $idleMs -lt ($IdleSeconds * 1000)) {
    $deferrals = 0
    try { $deferrals = [int]$state['deferrals'] } catch { $deferrals = 0 }
    $state['deferrals'] = $deferrals + 1
    Save-State
    Write-Output "SunPing deferred: foreground='$title', idle=$([math]::Round($idleMs / 1000, 1))s; next dynamic check ~$(Get-DynamicCheckSeconds $waiting)s."
    return 1
  }

  Add-Type -AssemblyName System.Windows.Forms
  $rand = [Random]::new()
  foreach ($ch in $Candidate.ToCharArray()) {
    $key = [string]$ch
    if ($key -match '[+^%~(){}\[\]]') { $key = "{$key}" }
    [System.Windows.Forms.SendKeys]::SendWait($key)
    Start-Sleep -Milliseconds $rand.Next(40, 91)
  }
  [System.Windows.Forms.SendKeys]::SendWait('{ENTER}')

  $state['lastSent'] = (Get-Date).ToString('o')
  $state['message'] = $Candidate
  $state['sentIds'] = @($sentIds + $ticketId | Select-Object -Unique)
  $state['deferrals'] = 0
  Save-State
  Write-Output "SunPing sent: $Candidate"
  return 0
}

if (-not $Watch) {
  if (-not $Message) { throw 'Pass -Message "handle sun-port #<id>" or use -Watch.' }
  $rc = Invoke-SunPingOnce $Message
  exit $rc
}

Write-Output 'SunPing watch started (dynamic timing, Ctrl+C to stop).'
while ($true) {
  if (Test-KillSwitch) { exit 0 }
  $waiting = @(Get-WaitingTickets)
  if ($waiting.Count -gt 0) {
    $lastMsg = ''
    try { $lastMsg = [string]$state['message'] } catch { $lastMsg = '' }
    $sentIds = @()
    try { $sentIds = @($state['sentIds'] | ForEach-Object { [string]$_ }) } catch { $sentIds = @() }
    $candidate = $waiting | Where-Object { ("handle sun-port #$_") -ne $lastMsg -and ($sentIds -notcontains $_) } | Select-Object -First 1
    if ($candidate) {
      $rc = Invoke-SunPingOnce ("handle sun-port #$candidate")
      if ($rc -eq 2) {
        Start-Sleep -Seconds (Get-DynamicCheckSeconds $waiting)
        continue
      }
    }
  }
  $sleepSecs = Get-DynamicCheckSeconds $waiting
  Write-Output ("SunPing next dynamic check in {0}s (waiting tickets: {1})." -f $sleepSecs, $waiting.Count)
  Start-Sleep -Seconds $sleepSecs
}
