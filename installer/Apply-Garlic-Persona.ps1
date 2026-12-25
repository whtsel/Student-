<#
.SYNOPSIS
  Adds the fixed Garlic standing persona to an existing SUN profile patch so
  Garlic 9B proactively uses sun_garlic_ask / sun_garlic_status on its own.
  Safe to re-run; never touches credentials or engine files.
#>
param(
  [string]$SunRoot = 'C:\Users\Selorm\Desktop\SUN',
  [string]$PersonaFile = (Join-Path $SunRoot 'garlic-persona.txt')
)

$ErrorActionPreference = 'Stop'
$homePatch = Join-Path $SunRoot 'dsh-home\profiles\sun\cordis.patch.yml'
if (-not (Test-Path $homePatch)) { throw "Profile patch not found: $homePatch" }

$text = Get-Content $homePatch -Raw
if ($text -match 'dsh-system-prompt') {
  Write-Output 'Standing persona already present in cordis.patch.yml.'
  exit 0
}
if (-not (Test-Path $PersonaFile)) { throw "Persona text not found: $PersonaFile" }

$lines = (Get-Content $PersonaFile -Raw).TrimEnd() -split "`r?`n" | ForEach-Object { '      ' + $_ }
$block = "`n`n- id: system-prompt`n  name: '@deepseek-ai/dsh-system-prompt'`n  config:`n    personaPrefix: |-`n" + ($lines -join "`n") + "`n"
[System.IO.File]::WriteAllText($homePatch, $text.TrimEnd() + $block, (New-Object System.Text.UTF8Encoding($false)))
$destPersona = Join-Path $SunRoot 'garlic-persona.txt'
if ([System.IO.Path]::GetFullPath($PersonaFile) -ne [System.IO.Path]::GetFullPath($destPersona)) {
  Copy-Item $PersonaFile $destPersona -Force
}
Write-Output 'Standing persona added. Restart SUN to load the new system prompt.'
