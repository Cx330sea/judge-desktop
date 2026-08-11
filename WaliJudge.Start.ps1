param([switch]$NoBrowser)

$ErrorActionPreference = 'Stop'

try {
    $root = [System.IO.Path]::GetFullPath($PSScriptRoot)
    Set-Location -LiteralPath $root

    $compilerFile = Join-Path $root 'compiler.path'
    $gpp = $null
    if (Test-Path -LiteralPath $compilerFile) {
        $savedCompiler = (Get-Content -LiteralPath $compilerFile -First 1).Trim()
        if ($savedCompiler -and (Test-Path -LiteralPath $savedCompiler)) { $gpp = $savedCompiler }
    }
    if (-not $gpp) {
        $command = Get-Command 'g++.exe' -ErrorAction SilentlyContinue
        if ($command) { $gpp = $command.Source }
    }
    if (-not $gpp) {
        throw 'g++ was not found. Run Install-Wali-Judge.bat first.'
    }
    $env:Path = [System.IO.Path]::GetDirectoryName($gpp) + ';' + $env:Path

    $server = Join-Path $root 'judge_server.exe'
    if (-not (Test-Path -LiteralPath $server)) {
        Write-Host 'Compiling the judge service for the first run...' -ForegroundColor Cyan
        $serverSource = Join-Path $root 'server\judge_server.cpp'
        $resourceFile = Join-Path $root 'server\app-icon.res'
        $resourceScript = Join-Path $root 'server\app-icon.rc'
        $windres = Join-Path ([System.IO.Path]::GetDirectoryName($gpp)) 'windres.exe'
        $compileInputs = @($serverSource)
        if ((Test-Path -LiteralPath $resourceScript) -and (Test-Path -LiteralPath $windres)) {
            & $windres $resourceScript '-O' 'coff' '-o' $resourceFile
            if ($LASTEXITCODE -eq 0 -and (Test-Path -LiteralPath $resourceFile)) { $compileInputs += $resourceFile }
        }
        & $gpp '-O2' '-std=c++11' '-static' @compileInputs '-o' $server '-lws2_32'
        if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $server)) {
            throw 'The judge service could not be compiled.'
        }
    }

    Write-Host ''
    Write-Host 'Starting Wali Judge 2.0...' -ForegroundColor Green
    if ($NoBrowser) { & $server '--no-browser' }
    else { & $server }
    exit $LASTEXITCODE
} catch {
    Write-Host ''
    Write-Host ('Start failed: ' + $_.Exception.Message) -ForegroundColor Red
    Write-Host 'Run Install-Wali-Judge.bat again, or send this screen to the teacher.' -ForegroundColor Yellow
    exit 1
}
