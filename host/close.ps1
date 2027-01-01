# Close what is left of a game. PC Portal's Sunshine entries call it after a game ends, and for "Close all games".
#   close.ps1 -Dir "D:\SteamLibrary\steamapps\common\Some Game"   everything that runs from this folder
#   close.ps1 -All                                                the same for every folder in games.txt next to this file
# Asks nicely first, so a game can save, and ends what is still there after a few seconds.
param([string[]]$Dir = @(), [switch]$All, [int]$Wait = 10, [switch]$List)
$ErrorActionPreference = 'SilentlyContinue'
if ($All) { $Dir += Get-Content -LiteralPath (Join-Path $PSScriptRoot 'games.txt') -Encoding UTF8 }

# A folder too close to the root, or one of Windows or a launcher, would take far more than a game with it.
$never = @($env:windir, $env:ProgramFiles, ${env:ProgramFiles(x86)}, $env:ProgramData, $env:USERPROFILE, $PSScriptRoot) | ? { $_ }
$folders = @($Dir | ? { $_ -match '^[A-Za-z]:\\[^\\]+' } | % { $_.TrimEnd('\') + '\' } | ? {
  $f = $_
  -not ($never | ? { ($_.TrimEnd('\') + '\').StartsWith($f, 'OrdinalIgnoreCase') }) -and
  $f -notlike "$env:windir\*" -and $f -notmatch '\\steamapps\\(common\\)?$|\\(Steam|Epic Games|Riot Games|XboxGames|Riot Client|Launcher|SteamLibrary|Games|GOG Games)\\$'
})
function Left {
  Get-CimInstance Win32_Process | ? { $p = $_.ExecutablePath; $p -and ($folders | ? { $p.StartsWith($_, 'OrdinalIgnoreCase') }) }
}
$found = @(Left)
if ($List) { $found | % { "$($_.ProcessId) $($_.ExecutablePath)" }; exit }
if (-not $found) { exit }
$found | % { [void](Get-Process -Id $_.ProcessId).CloseMainWindow() }
for ($i = 0; $i -lt $Wait * 2 -and (Left); $i++) { Start-Sleep -Milliseconds 500 }
Left | % { Stop-Process -Id $_.ProcessId -Force }
