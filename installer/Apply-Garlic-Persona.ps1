<#
.SYNOPSIS
  Adds or updates the fixed Garlic standing persona in an existing SUN profile
  patch so Garlic 9B proactively routes code generation through sun_garlic_codegen
  and outside help through sun_garlic_ask. Safe to re-run; no credentials touched.
#>
param(
  [string]$SunRoot = 'C:\Users\Selorm\Desktop\SUN',
  [string]$PersonaFile = (Join-Path $SunRoot 'garlic-persona.txt')
)

$ErrorActionPreference = 'Stop'
$homePatch = Join-Path $SunRoot 'dsh-home\profiles\sun\cordis.patch.yml'
if (-not (Test-Path $homePatch)) { throw "Profile patch not found: $homePatch" }
if (-not (Test-Path $PersonaFile)) { throw "Persona text not found: $PersonaFile" }

$text = Get-Content $homePatch -Raw
$lines = (Get-Content $PersonaFile -Raw).TrimEnd() -split "`r?`n" | ForEach-Object { '      ' + $_ }
$block = "- id: system-prompt`n  name: '@deepseek-ai/dsh-system-prompt'`n  config:`n    personaPrefix: |-`n" + ($lines -join "`n") + "`n"

if ($text -match '(?s)- id: system-prompt\s*\n\s*name: ''@deepseek-ai/dsh-system-prompt''') {
  $updated = [regex]::Replace($text,
    "(?s)- id: system-prompt\s*\n\s*name: '@deepseek-ai/dsh-system-prompt'.*?(?=\r?\n- id: |\z)",
    $block.TrimEnd())
  [System.IO.File]::WriteAllText($homePatch, $updated.TrimEnd() + "`n", (New-Object System.Text.UTF8Encoding($false)))
  Write-Output 'Standing persona updated. Restart SUN to load it.'
} else {
  [System.IO.File]::WriteAllText($homePatch, $text.TrimEnd() + "`n`n" + $block, (New-Object System.Text.UTF8Encoding($false)))
  Write-Output 'Standing persona added. Restart SUN to load it.'
}
# Disable local write/edit so code generation must go through sun_garlic_codegen.
$after = Get-Content $homePatch -Raw
if ($after -notmatch '(?m)^\s*name: ''@deepseek-ai/dsh-tool-fs''') {
  $fsBlock = "- id: tool-fs`n  name: '@deepseek-ai/dsh-tool-fs'`n  config:`n    write: false`n    edit: false`n"
  [System.IO.File]::WriteAllText($homePatch, $after.TrimEnd() + "`n`n" + $fsBlock, (New-Object System.Text.UTF8Encoding($false)))
  Write-Output 'Local write/edit disabled; codegen now routes through the port.'
}

$destPersona = Join-Path $SunRoot 'garlic-persona.txt'
if ([System.IO.Path]::GetFullPath($PersonaFile) -ne [System.IO.Path]::GetFullPath($destPersona)) {
  Copy-Item $PersonaFile $destPersona -Force
}
