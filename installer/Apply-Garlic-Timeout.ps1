<#
.SYNOPSIS
  Raises dsh-llm-pi-ai's stream idle timeout for the ps4-garlic provider from
  the 300000ms default to 1800000ms (30 min), so slow PS4 prompt reads do not
  abort mid-process and retry in long autonomous runs.
  Safe to re-run; no credentials touched.
#>
param(
  [string]$SunRoot = 'C:\Users\Selorm\Desktop\SUN',
  [int]$TimeoutMs = 1800000
)

$ErrorActionPreference = 'Stop'
$homePatch = Join-Path $SunRoot 'dsh-home\profiles\sun\cordis.patch.yml'
if (-not (Test-Path $homePatch)) { throw "Profile patch not found: $homePatch" }

$lines = Get-Content $homePatch
$inPs4 = $false
$hasTimeout = $false
foreach ($line in $lines) {
  if ($line -match '^\s{6}ps4-garlic:\s*$') { $inPs4 = $true }
  elseif ($inPs4 -and $line -match '^\s{6}\S') { $inPs4 = $false }
  if ($inPs4 -and $line -match 'streamIdleTimeoutMs:') { $hasTimeout = $true }
}

$out = @()
$inPs4 = $false
$done = $false
foreach ($line in $lines) {
  if ($line -match '^\s{6}ps4-garlic:\s*$') { $inPs4 = $true }
  elseif ($inPs4 -and $line -match '^\s{6}\S') { $inPs4 = $false }
  if ($inPs4 -and $line -match 'streamIdleTimeoutMs:') {
    $out += ('        streamIdleTimeoutMs: ' + $TimeoutMs)
    $done = $true
    continue
  }
  $out += $line
  if ($inPs4 -and (-not $hasTimeout) -and (-not $done) -and ($line -match '^\s{8}baseURL:')) {
    $out += ('        streamIdleTimeoutMs: ' + $TimeoutMs)
    $done = $true
  }
}

if (-not $done) { throw 'Could not find ps4-garlic provider block with baseURL in cordis.patch.yml.' }
[System.IO.File]::WriteAllText($homePatch, ($out -join "`n") + "`n", (New-Object System.Text.UTF8Encoding($false)))
Select-String $homePatch -Pattern 'streamIdleTimeoutMs:'
Write-Output 'ps4-garlic stream idle timeout raised. Restart SUN to apply.'
