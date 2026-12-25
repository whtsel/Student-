<#
.SYNOPSIS
  Optional, off-by-default helper that types a short approved SUN port ping into
  the open Arena chat at a human pace. Never sends arbitrary text or credentials.
.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File .\SunPing.ps1 -Enable -Message "handle sun-port #42"
#>
param(
  [switch]$Enable,
  [Parameter(Mandatory = $true)][string]$Message,
  [string]$WindowTitle = 'Arena',
  [int]$IdleSeconds = 10,
  [int]$CooldownMinutes = 15,
  [string]$StateFile = (Join-Path $PSScriptRoot 'sunping-state.json'),
  [string]$PortDir = (Join-Path (Split-Path -Parent $PSScriptRoot) 'port')
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

if (-not $Enable) {
  Write-Output 'SunPing disabled (pass -Enable to allow typing).'
  exit 0
}

# Strict allowlist: ticket numbers only, never question text or secrets.
if ($Message -match '^handle sun-port #(?<id>\d+)(-\d+)?$') {
  $ticketId = $Matches['id']
} else {
  throw 'SunPing rejects messages outside the allowlist: "handle sun-port #<id>".'
}

# Only fire for tickets the owner explicitly approved in a batch.
$approved = $false
$batchPath = Join-Path $PortDir 'approved-batch.json'
if (Test-Path $batchPath) {
  try {
    $batch = Get-Content $batchPath -Raw | ConvertFrom-Json
    $approved = @($batch.ids | ForEach-Object { [string]$_ }) -contains $ticketId
  } catch { $approved = $false }
}
$ticketPath = Join-Path $PortDir ('requests\' + $ticketId + '.md')
if ($approved -and (Test-Path $ticketPath)) {
  $approved = [bool]((Get-Content $ticketPath -Raw) -match '(?m)^Approved by owner: yes\s*$')
}
if (-not $approved) {
  Write-Output "SunPing refused: ticket #$ticketId is not in an owner-approved batch. Run port\approve.ps1 to review and approve."
  exit 3
}

if (Test-Path (Join-Path $PSScriptRoot 'sunping.stop')) {
  Write-Output 'SunPing stopped by sunping.stop.'
  exit 0
}

$lastSent = $null
if (Test-Path $StateFile) {
  try { $lastSent = (Get-Content $StateFile -Raw | ConvertFrom-Json).lastSent }
  catch { $lastSent = $null }
}
if ($lastSent) {
  $elapsed = (Get-Date) - [datetime]::Parse($lastSent)
  if ($elapsed.TotalMinutes -lt $CooldownMinutes) {
    Write-Output "SunPing cooldown active ($([math]::Round($CooldownMinutes - $elapsed.TotalMinutes, 1)) min left)."
    exit 0
  }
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

$title = [SunPingWin]::ForegroundTitle()
$idleMs = [SunPingWin]::IdleMs()
if ($title -notlike "*$WindowTitle*" -or $idleMs -lt ($IdleSeconds * 1000)) {
  Write-Output "SunPing deferred: foreground='$title', idle=$([math]::Round($idleMs / 1000, 1))s."
  exit 2
}

Add-Type -AssemblyName System.Windows.Forms
$rand = [Random]::new()
foreach ($ch in $Message.ToCharArray()) {
  $key = [string]$ch
  if ($key -match '[+^%~(){}\[\]]') { $key = "{$key}" }
  [System.Windows.Forms.SendKeys]::SendWait($key)
  Start-Sleep -Milliseconds $rand.Next(40, 91)
}
[System.Windows.Forms.SendKeys]::SendWait('{ENTER}')

@{ lastSent = (Get-Date).ToString('o'); message = $Message } | ConvertTo-Json | Set-Content $StateFile -Encoding UTF8
Write-Output "SunPing sent: $Message"
