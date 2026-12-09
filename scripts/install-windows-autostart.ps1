$ErrorActionPreference = 'Stop'
$startup = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Startup'
$shortcutPath = Join-Path $startup 'B-feed WSL services.lnk'
$wsl = Join-Path $env:WINDIR 'System32\wsl.exe'
$shell = New-Object -ComObject WScript.Shell
$shortcut = $shell.CreateShortcut($shortcutPath)
$shortcut.TargetPath = $wsl
$shortcut.Arguments = '--exec /bin/true'
$shortcut.WorkingDirectory = $env:USERPROFILE
$shortcut.WindowStyle = 7
$shortcut.Description = 'Start the WSL distribution that runs B-feed services.'
$shortcut.Save()
Write-Output 'B-feed WSL startup shortcut installed.'
