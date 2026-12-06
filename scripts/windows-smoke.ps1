param(
    [Parameter(Mandatory = $true)][string]$Vsix,
    [string]$CodeExecutable
)

$ErrorActionPreference = 'Stop'
$vsixPath = (Resolve-Path -LiteralPath $Vsix).Path
$smokePath = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../test/extension-smoke.cjs')).Path
$work = Join-Path ([IO.Path]::GetTempPath()) ("agentkeys-smoke-" + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $work | Out-Null
Add-Type -AssemblyName System.IO.Compression.FileSystem
[IO.Compression.ZipFile]::ExtractToDirectory($vsixPath, (Join-Path $work 'vsix'))
$extension = Join-Path $work 'vsix/extension'
foreach ($file in @('package.json', 'dist/extension.cjs', 'dist/claude-hook.cjs',
        'dist/licenses/ws-LICENSE', 'dist/licenses/input-kit-LICENSE',
        'dist/licenses/input-kit-NOTICE', 'dist/licenses/agent-host-protocol-LICENSE')) {
    if (-not (Test-Path -LiteralPath (Join-Path $extension $file))) {
        throw "VSIX is missing $file"
    }
}
if (Get-ChildItem -LiteralPath $extension -Recurse -Filter '*.node') {
    throw 'Unexpected platform-native addon in universal VSIX'
}
$manifest = Get-Content -LiteralPath (Join-Path $work 'vsix/extension.vsixmanifest') -Raw
if ($manifest -match 'TargetPlatform=') { throw 'Expected a platform-neutral VSIX' }

if (-not $CodeExecutable) {
    $version = (Get-Content -LiteralPath (Join-Path $extension 'package.json') -Raw | ConvertFrom-Json).engines.vscode.TrimStart('^')
    $archive = Join-Path $work 'vscode.zip'
    Write-Host "Downloading isolated VS Code $version (no installation required)..."
    Invoke-WebRequest -UseBasicParsing -Uri "https://update.code.visualstudio.com/$version/win32-x64-archive/stable" -OutFile $archive
    [IO.Compression.ZipFile]::ExtractToDirectory($archive, (Join-Path $work 'code'))
    $CodeExecutable = Join-Path $work 'code/Code.exe'
}
$CodeExecutable = (Resolve-Path -LiteralPath $CodeExecutable).Path
$saved = @{}
foreach ($name in @('PATH', 'HOME', 'USERPROFILE', 'ELECTRON_RUN_AS_NODE', 'VSCODE_IPC_HOOK_CLI', 'AGENTKEYS_SMOKE_RESULT')) {
    $saved[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
}
$passed = $false
try {
    $homePath = Join-Path $work 'home'
    New-Item -ItemType Directory -Path $homePath | Out-Null
    $env:HOME = $homePath
    $env:USERPROFILE = $homePath
    $env:PATH = "$env:SystemRoot\System32;$env:SystemRoot"
    $env:AGENTKEYS_SMOKE_RESULT = Join-Path $work 'smoke-passed.json'
    Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
    Remove-Item Env:VSCODE_IPC_HOOK_CLI -ErrorAction SilentlyContinue
    $arguments = @(
        "--extensionDevelopmentPath=`"$extension`"",
        "--extensionTestsPath=`"$smokePath`"",
        "--user-data-dir=`"$(Join-Path $work 'user-data')`"",
        "--extensions-dir=`"$(Join-Path $work 'extensions')`"",
        '--skip-welcome', '--skip-release-notes', '--disable-updates', '--disable-workspace-trust'
    )
    $process = Start-Process -FilePath $CodeExecutable -ArgumentList $arguments -PassThru
    if (-not $process.WaitForExit(180000)) {
        Stop-Process -Id $process.Id -Force
        throw 'VSIX smoke test timed out after 3 minutes'
    }
    if ($process.ExitCode -ne 0) { throw "VSIX smoke test exited with code $($process.ExitCode)" }
    if (-not (Test-Path -LiteralPath $env:AGENTKEYS_SMOKE_RESULT)) {
        throw 'VS Code exited without completing the extension-host assertions'
    }
    $passed = $true
    Write-Host 'PASS: macOS-built VSIX activated on Windows without standalone Node on PATH.'
} finally {
    foreach ($name in $saved.Keys) {
        [Environment]::SetEnvironmentVariable($name, $saved[$name], 'Process')
    }
    if ($passed) {
        Remove-Item -LiteralPath $work -Recurse -Force
    } else {
        Write-Host "Smoke-test files and VS Code logs retained at $work"
    }
}
