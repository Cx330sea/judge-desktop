[CmdletBinding()]
param(
    [string]$InstallRoot = $(if ($env:LOCALAPPDATA) { Join-Path $env:LOCALAPPDATA 'WaliJudge2' } else { '' }),
    [switch]$NoShortcut,
    [switch]$NoLaunch,
    [switch]$NoPathUpdate
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

function Write-Step([string]$Message) {
    Write-Host ('  > ' + $Message) -ForegroundColor Cyan
}

function Find-Gpp {
    $command = Get-Command 'g++.exe' -ErrorAction SilentlyContinue
    if ($command -and (Test-Path -LiteralPath $command.Source)) {
        return [System.IO.Path]::GetFullPath($command.Source)
    }

    $knownBins = @(
        (Join-Path $env:LOCALAPPDATA 'Microsoft\WinGet\Links'),
        'C:\Program Files (x86)\Dev-Cpp\MinGW64\bin',
        'C:\Program Files\Dev-Cpp\MinGW64\bin',
        'C:\Program Files (x86)\Dev-Cpp\MinGW32\bin',
        'C:\Program Files\Dev-Cpp\MinGW32\bin',
        'C:\Dev-Cpp\MinGW64\bin',
        'C:\Dev-Cpp\MinGW32\bin',
        'C:\Dev-Cpp\bin',
        'D:\Dev-Cpp\MinGW64\bin',
        'C:\Program Files (x86)\Embarcadero\Dev-Cpp\TDM-GCC-64\bin',
        'C:\Program Files\Embarcadero\Dev-Cpp\TDM-GCC-64\bin',
        'C:\Program Files\CodeBlocks\MinGW\bin',
        'C:\Program Files (x86)\CodeBlocks\MinGW\bin',
        'C:\MinGW\bin',
        'C:\mingw64\bin',
        'C:\msys64\mingw64\bin'
    )
    foreach ($bin in $knownBins) {
        if (-not $bin) { continue }
        $candidate = Join-Path $bin 'g++.exe'
        if (Test-Path -LiteralPath $candidate) {
            return [System.IO.Path]::GetFullPath($candidate)
        }
    }

    $packageRoot = Join-Path $env:LOCALAPPDATA 'Microsoft\WinGet\Packages'
    if (Test-Path -LiteralPath $packageRoot) {
        $candidate = Get-ChildItem -LiteralPath $packageRoot -Filter 'g++.exe' -File -Recurse -ErrorAction SilentlyContinue |
            Where-Object { $_.DirectoryName -like '*\bin' } |
            Select-Object -First 1
        if ($candidate) { return $candidate.FullName }
    }
    return $null
}

function Add-CompilerToUserPath([string]$CompilerExe) {
    $bin = [System.IO.Path]::GetDirectoryName($CompilerExe)
    $env:Path = $bin + ';' + $env:Path
    $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
    $segments = @($userPath -split ';' | Where-Object { $_ -and $_.Trim() })
    if (-not ($segments | Where-Object { $_.TrimEnd('\') -ieq $bin.TrimEnd('\') })) {
        $newPath = (($segments + $bin) -join ';')
        [Environment]::SetEnvironmentVariable('Path', $newPath, 'User')
    }
}

function Ensure-Gpp {
    $gpp = Find-Gpp
    if ($gpp) {
        Write-Step ('Found compiler: ' + $gpp)
        if (-not $NoPathUpdate) { Add-CompilerToUserPath $gpp }
        return $gpp
    }

    $winget = Get-Command 'winget.exe' -ErrorAction SilentlyContinue
    if (-not $winget) {
        throw 'g++ was not found and winget is unavailable. Install Dev-C++, CodeBlocks, or WinLibs GCC, then run this installer again.'
    }

    Write-Step 'g++ was not found. Installing WinLibs GCC with winget (network required)...'
    & $winget.Source install --exact --id BrechtSanders.WinLibs.POSIX.UCRT --source winget --silent --accept-package-agreements --accept-source-agreements
    if ($LASTEXITCODE -ne 0) {
        throw ('winget failed with exit code ' + $LASTEXITCODE + '.')
    }

    for ($i = 0; $i -lt 10; $i++) {
        $gpp = Find-Gpp
        if ($gpp) { break }
        Start-Sleep -Seconds 2
    }
    if (-not $gpp) {
        throw 'GCC installation finished, but g++.exe could not be located. Restart Windows and run the installer again.'
    }
    if (-not $NoPathUpdate) { Add-CompilerToUserPath $gpp }
    Write-Step ('Compiler installed: ' + $gpp)
    return $gpp
}

function Stop-InstalledServer([string]$Root) {
    $expected = [System.IO.Path]::GetFullPath((Join-Path $Root 'judge_server.exe'))
    Get-Process -Name 'judge_server' -ErrorAction SilentlyContinue | ForEach-Object {
        try {
            if ($_.Path -and [System.IO.Path]::GetFullPath($_.Path) -ieq $expected) {
                Write-Step 'Stopping the installed server for update...'
                Stop-Process -Id $_.Id
                Wait-Process -Id $_.Id -ErrorAction SilentlyContinue
            }
        } catch {}
    }
}

function New-AppShortcut([string]$ShortcutPath, [string]$TargetRoot) {
    $shell = New-Object -ComObject WScript.Shell
    try {
        $shortcut = $shell.CreateShortcut($ShortcutPath)
        $shortcut.TargetPath = Join-Path $TargetRoot 'Start-Wali-Judge.bat'
        $shortcut.WorkingDirectory = $TargetRoot
        $shortcut.IconLocation = (Join-Path $TargetRoot 'assets\wali-judge-v2.ico') + ',0'
        $shortcut.Description = 'Wali Judge 2.0 - Local C++ Online Judge'
        $shortcut.Save()
    } finally {
        if ($shell) { [void][Runtime.InteropServices.Marshal]::ReleaseComObject($shell) }
    }
}

try {
    if (-not $InstallRoot) { throw 'LOCALAPPDATA is unavailable; an install location could not be selected.' }
    $sourceRoot = [System.IO.Path]::GetFullPath($PSScriptRoot)
    $InstallRoot = [System.IO.Path]::GetFullPath($InstallRoot)
    if ($InstallRoot.Length -lt 10) { throw 'The install path is unsafe.' }
    $sourceRequired = @('judge_server.exe', 'Start-Wali-Judge.bat', 'WaliJudge.Start.ps1',
        'web\index.html', 'web\app.js', 'web\style.css', 'assets\wali-judge-v2.ico',
        'problems', 'server\judge_server.cpp')
    $missingSource = @($sourceRequired | Where-Object { -not (Test-Path -LiteralPath (Join-Path $sourceRoot $_)) })
    if ($missingSource.Count -gt 0) {
        throw ('The source package is incomplete. Missing: ' + ($missingSource -join ', ') +
            '. Copy or extract the entire WaliJudge2 folder, including web, problems, and server, then run setup again.')
    }

    Write-Host ''
    Write-Host '  ============================================' -ForegroundColor DarkCyan
    Write-Host '       Wali Judge 2.0 - One-click Setup' -ForegroundColor White
    Write-Host '  ============================================' -ForegroundColor DarkCyan
    Write-Host ''

    $gpp = Ensure-Gpp
    Write-Step ('Install location: ' + $InstallRoot)
    Stop-InstalledServer $InstallRoot
    New-Item -ItemType Directory -Path $InstallRoot -Force | Out-Null

    if ($sourceRoot -ine $InstallRoot) {
        $excludeFiles = @('solution.*', 'answer.*', '*.zip')
        if (Test-Path -LiteralPath (Join-Path $InstallRoot 'groups.json')) { $excludeFiles += 'groups.json' }
        $copyArgs = @($sourceRoot, $InstallRoot, '/E', '/COPY:DAT', '/DCOPY:DAT', '/R:2', '/W:1', '/NP', '/NFL', '/NDL', '/NJH', '/NJS',
            '/XD', (Join-Path $sourceRoot 'saves'), (Join-Path $sourceRoot '_work'), (Join-Path $sourceRoot '.git'), '/XF') + $excludeFiles
        & robocopy @copyArgs | Out-Null
        $copyCode = $LASTEXITCODE
        if ($copyCode -gt 7) { throw ('File copy failed with robocopy exit code ' + $copyCode + '.') }
    }

    $required = @('judge_server.exe', 'Start-Wali-Judge.bat', 'WaliJudge.Start.ps1',
        'assets\wali-judge-v2.ico', 'web\index.html', 'problems')
    foreach ($item in $required) {
        if (-not (Test-Path -LiteralPath (Join-Path $InstallRoot $item))) { throw ('Installed file is missing: ' + $item) }
    }
    Set-Content -LiteralPath (Join-Path $InstallRoot 'compiler.path') -Value $gpp -Encoding UTF8

    if (-not $NoShortcut) {
        $desktop = [Environment]::GetFolderPath('Desktop')
        $programs = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'
        New-AppShortcut (Join-Path $desktop 'Wali Judge 2.0.lnk') $InstallRoot
        New-AppShortcut (Join-Path $programs 'Wali Judge 2.0.lnk') $InstallRoot
        $iconRefresh = Join-Path $env:WINDIR 'System32\ie4uinit.exe'
        if (Test-Path -LiteralPath $iconRefresh) { & $iconRefresh '-show' | Out-Null }
        Write-Step 'Desktop and Start menu shortcuts created.'
    }

    Write-Host ''
    Write-Host '  Installation completed successfully.' -ForegroundColor Green
    Write-Host ('  Installed at: ' + $InstallRoot)
    Write-Host ''

    if (-not $NoLaunch) {
        Write-Step 'Starting Wali Judge 2.0...'
        Start-Process -FilePath (Join-Path $InstallRoot 'Start-Wali-Judge.bat') -WorkingDirectory $InstallRoot
    }
    exit 0
} catch {
    Write-Host ''
    Write-Host ('  Installation failed: ' + $_.Exception.Message) -ForegroundColor Red
    Write-Host '  You can send a screenshot of this window to the teacher.' -ForegroundColor Yellow
    Write-Host ''
    exit 1
}
