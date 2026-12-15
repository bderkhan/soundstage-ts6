#requires -Version 5.1
<#
Run on a clean disposable Windows x64 desktop, from a checkout after npm run windows:
  powershell -NoProfile -File .\scripts\windows-acceptance.ps1
  pwsh -NoProfile -File .\scripts\windows-acceptance.ps1 -OutputDir 'D:\Test Build' -PreviousSetup 'D:\Old\Soundstage-older-Setup-x64.exe'
Uses only local artifacts, the current user and the Node.js used for the build. Do not
interact with the test windows. No login, media, network test or real identity: profile
checks use synthetic files, and the desktop smoke test uses its own temporary profile.
#>
[CmdletBinding()]
param([string]$OutputDir, [string]$PreviousSetup)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
if ($env:OS -ne 'Windows_NT' -or $env:PROCESSOR_ARCHITECTURE -ne 'AMD64' -or ![Environment]::UserInteractive) {
    throw 'Use a native x64 PowerShell session on an interactive Windows desktop.'
}
$root = Split-Path $PSScriptRoot -Parent
$meta = Get-Content -Raw -LiteralPath (Join-Path $root 'package.json') | ConvertFrom-Json
if (!$OutputDir) { $OutputDir = Join-Path $root $meta.build.directories.output }
$version = $meta.version
$setup = (Get-Item -LiteralPath (Join-Path $OutputDir "Soundstage-$version-Setup-x64.exe")).FullName
$portable = (Get-Item -LiteralPath (Join-Path $OutputDir "Soundstage-$version-Portable-x64.exe")).FullName
$unpacked = Join-Path $OutputDir 'win-unpacked'
$folder = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Programs\Soundstage'
$roaming = [Environment]::GetFolderPath('ApplicationData')
$data = Join-Path $roaming 'Soundstage'
$key = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\' + $meta.build.appId
$links = @('Programs','DesktopDirectory') | ForEach-Object { Join-Path ([Environment]::GetFolderPath($_)) 'Soundstage.lnk' }
$exe = Join-Path $folder 'Soundstage.exe'
$remove = Join-Path $folder 'Uninstall.exe'
$asar = Join-Path $folder 'resources\app.asar'
$expectedAsar = (Get-FileHash -LiteralPath (Join-Path $unpacked 'resources\app.asar')).Hash
$expectedExe = (Get-FileHash -LiteralPath (Join-Path $unpacked 'Soundstage.exe')).Hash
$node = (Get-Command node -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
foreach ($item in @($key,$folder,$data,(Join-Path $roaming $meta.name)) + $links) {
    if (Test-Path -LiteralPath $item) { throw 'Refusing to touch an existing installation, shortcut or profile. Use a clean disposable account.' }
}
foreach ($file in @($setup,$portable)) {
    $info = [Diagnostics.FileVersionInfo]::GetVersionInfo($file)
    if ($info.ProductName -ne 'Soundstage' -or $info.ProductVersion -ne $version) { throw 'Wrong package metadata' }
}
$first = $setup
if ($PreviousSetup) {
    $first = (Get-Item -LiteralPath $PreviousSetup).FullName
    $prior = [Diagnostics.FileVersionInfo]::GetVersionInfo($first)
    if ($prior.ProductName -ne 'Soundstage' -or $prior.ProductVersion -eq $version) { throw 'Expected an earlier Soundstage installer' }
}

function Invoke-Setup([string]$File, [int]$Expected = 0) {
    $process = Start-Process -FilePath $File -ArgumentList '/S' -Wait -PassThru
    if ($process.ExitCode -ne $Expected) { throw "Setup returned $($process.ExitCode), expected $Expected" }
}
function Assert-Payload([string]$Image) {
    $archive = Join-Path (Split-Path $Image) 'resources\app.asar'
    if ((Get-FileHash -LiteralPath $archive).Hash -ne $expectedAsar -or (Get-FileHash -LiteralPath $Image).Hash -ne $expectedExe) {
        throw 'Running payload differs from win-unpacked'
    }
    $reader = [IO.BinaryReader]::new([IO.File]::OpenRead($Image))
    try {
        $reader.BaseStream.Position = 60
        $reader.BaseStream.Position = $reader.ReadUInt32()
        if ($reader.ReadUInt32() -ne 0x4550 -or $reader.ReadUInt16() -ne 0x8664) { throw 'Expected an AMD64 PE' }
    } finally { $reader.Dispose() }
}
function Assert-NoStaging {
    # Setup stages in a temporary folder beside the files; it must never outlive a run.
    if (Get-ChildItem -LiteralPath $folder -Directory -Force | Where-Object Name -notin @('locales','resources')) {
        throw 'Setup left a staging directory behind'
    }
}
function Get-Snapshot {
    # Every installed file with its hash, plus the installed-app registry values.
    $files = Get-ChildItem -LiteralPath $folder -Recurse -File -Force | Sort-Object FullName |
        ForEach-Object { "$($_.FullName.Substring($folder.Length))=$((Get-FileHash -LiteralPath $_.FullName).Hash)" }
    $values = (Get-ItemProperty -LiteralPath $key).PSObject.Properties | Where-Object Name -notlike 'PS*' |
        Sort-Object Name | ForEach-Object { "$($_.Name)=$($_.Value)" }
    (@($files) + @($values)) -join "`n"
}
function Assert-Registration {
    $reg = Get-ItemProperty -LiteralPath $key
    if ($reg.DisplayName -ne 'Soundstage' -or $reg.DisplayVersion -ne $version -or $reg.InstallLocation -ne $folder -or
        $reg.Publisher -ne $meta.author -or $reg.UninstallString -ne "`"$remove`"" -or $reg.QuietUninstallString -ne "`"$remove`" /S") {
        throw 'Invalid installed-app metadata'
    }
    $shell = New-Object -ComObject WScript.Shell
    foreach ($link in $links) {
        if (!(Test-Path -LiteralPath $link) -or $shell.CreateShortcut($link).TargetPath -ne $exe) { throw 'Wrong shortcut' }
    }
    Assert-Payload $exe
    Assert-NoStaging
}
function Assert-Removed {
    foreach ($item in @($key,$exe,$remove,$asar) + $links) {
        if (Test-Path -LiteralPath $item) { throw "Unexpected installation residue: $(Split-Path $item -Leaf)" }
    }
}
function Test-Window([switch]$PortableBuild, [switch]$CheckBusy) {
    $file = if ($PortableBuild) { $portable } else { $exe }
    $launcher = Start-Process -FilePath $file -PassThru
    $app = $null
    try {
        $deadline = [DateTime]::UtcNow.AddSeconds(90)
        do {
            Start-Sleep -Milliseconds 400
            if ($launcher.HasExited) { throw 'Launcher exited before the window appeared' }
            if (!$PortableBuild) { $app = $launcher }
            elseif (!$app) {
                # The portable NSIS wrapper waits on a separate Electron child.
                $child = Get-CimInstance Win32_Process -Filter "ParentProcessId=$($launcher.Id) AND Name='Soundstage.exe'"
                if ($child) { $app = Get-Process -Id $child.ProcessId }
            }
            if ($app) {
                $app.Refresh()
                if ($app.MainWindowTitle -eq 'Soundstage' -and $app.Responding) { break }
            }
            if ([DateTime]::UtcNow -gt $deadline) { throw 'No responsive Soundstage window' }
        } while ($true)
        $image = $app.Path
        if ($PortableBuild -and $image -eq $exe) { throw 'Portable started the installed copy' }
        Assert-Payload $image
        if ($CheckBusy) {
            Invoke-Setup $setup 32
            # NSIS relaunches the uninstaller from TEMP: check effects, not just the stub exit.
            $null = Start-Process -FilePath $remove -ArgumentList '/S' -Wait -PassThru
            if ($app.HasExited -or !$app.Responding) { throw 'Setup interrupted the running application' }
            Assert-Registration
        }
    } finally {
        if ($app -and !$app.HasExited) {
            if (!$app.CloseMainWindow() -or !$app.WaitForExit(20000)) { throw 'Window did not close gracefully' }
        }
        if (!$launcher.WaitForExit(30000) -or $launcher.ExitCode -ne 0) { throw 'Launcher did not exit cleanly' }
    }
    if ($PortableBuild -and (Test-Path -LiteralPath $image)) { throw 'Portable payload left behind' }
}

# Use the actual default profile in a disposable account. Never inspect an existing identity.
$marker = [guid]::NewGuid().ToString('N')
$profileFiles = @('identity.bin','identities.bin','Local Storage\acceptance.marker') | ForEach-Object { Join-Path $data $_ }
$extras = @('unrelated.dll','unrelated.pak','locales\unrelated.pak','resources\unrelated.txt') | ForEach-Object { Join-Path $folder $_ }
function Assert-Markers {
    foreach ($path in $profileFiles + $extras) {
        if ([IO.File]::ReadAllText($path) -ne $marker) { throw 'A synthetic profile or unrelated file changed' }
    }
}
Test-Window -PortableBuild
Assert-Removed
if (Test-Path -LiteralPath $folder) { throw 'Portable created an install directory' }
Write-Host 'PASS portable window, payload and teardown'
Invoke-Setup $first
if (!(Test-Path -LiteralPath $exe)) { throw 'Initial installation failed' }
if ($PreviousSetup) {
    if ((Get-ItemProperty -LiteralPath $key).DisplayVersion -ne $prior.ProductVersion) { throw 'Wrong previous build' }
} else { Assert-Registration }
$null = [IO.Directory]::CreateDirectory((Join-Path $data 'Local Storage'))
foreach ($path in $profileFiles + $extras) {
    if (Test-Path -LiteralPath $path) { throw 'Unexpected existing marker target' }
    [IO.File]::WriteAllText($path, $marker)
}
# A late locked file must roll back the already moved executable, libraries and
# the installed-app entry (an upgrade from -PreviousSetup keeps the old version).
$before = Get-Snapshot
$lock = [IO.File]::Open($asar, 'Open', 'Read', 'None')
try { Invoke-Setup $setup 1603 } finally { $lock.Dispose() }
if ((Get-Snapshot) -ne $before) { throw 'Rollback did not restore every file and registry value' }
Assert-NoStaging
Assert-Markers
# Prove replacement even on a same-version reinstall, not just an exit code.
[IO.File]::WriteAllText($asar, 'stale test payload')
Invoke-Setup $setup
Assert-Registration
Assert-Markers
Test-Window -CheckBusy
Invoke-Setup $setup
Assert-Registration
Assert-Markers
Test-Window
# First-run smoke on the installed build: separate temporary profile, no server.
& $node (Join-Path $root 'scripts\smoke.cjs') "--app=$exe"
if ($LASTEXITCODE -ne 0) { throw 'Installed build failed the desktop smoke test' }
Assert-Markers
Write-Host 'PASS installed window, smoke, locks, rollback, replacement, metadata and relaunch'
Invoke-Setup $remove
Assert-Removed
Assert-Markers
foreach ($path in $extras) { [IO.File]::Delete($path) }
foreach ($dir in @('resources','locales','')) {
    $path = if ($dir) { Join-Path $folder $dir } else { $folder }
    [IO.Directory]::Delete($path, $false) # fail if any unexpected files remain
}
# Repeat without fixtures to prove the installer itself removes empty directories.
# A shortcut the user pointed elsewhere is theirs: uninstall must leave it.
Invoke-Setup $setup
Assert-Registration
$shell = New-Object -ComObject WScript.Shell
$retargeted = $shell.CreateShortcut($links[1])
$other = Join-Path $env:WINDIR 'notepad.exe'
$retargeted.TargetPath = $other
$retargeted.Save()
Invoke-Setup $remove
if ($shell.CreateShortcut($links[1]).TargetPath -ne $other) { throw 'Uninstall removed a retargeted shortcut' }
[IO.File]::Delete($links[1])
Assert-Removed
if (Test-Path -LiteralPath $folder) { throw 'Clean uninstall left a directory' }
foreach ($path in $profileFiles) {
    if ([IO.File]::ReadAllText($path) -ne $marker) { throw 'Profile marker changed' }
    [IO.File]::Delete($path)
}
Write-Host "PASS Soundstage $version Windows x64: clean uninstall and preservation. Discard the test account after use."
