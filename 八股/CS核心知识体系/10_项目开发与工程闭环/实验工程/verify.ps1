param(
    [ValidateSet('Debug', 'Release')][string]$Configuration = 'Debug',
    [string]$TempRoot = [System.IO.Path]::GetTempPath()
)
$ErrorActionPreference = 'Stop'
$cmakeCommand = Get-Command cmake -ErrorAction SilentlyContinue
$cmake = if ($cmakeCommand) { $cmakeCommand.Source } else { 'D:/CLion/bin/cmake/win/x64/bin/cmake.exe' }
if (-not (Test-Path -LiteralPath $cmake)) { throw 'CMake not found; set PATH or use CLion bundled CMake.' }
$ctest = Join-Path (Split-Path $cmake) 'ctest.exe'
if (-not (Test-Path -LiteralPath $ctest)) {
    $ctest = (Get-Command ctest -ErrorAction Stop).Source
}
$compiler = (Get-Command g++ -ErrorAction Stop).Source
# 构建仅放系统 TEMP；每次新目录，不删除旧目录、不在仓库留下可执行文件。
$runDir = Join-Path $TempRoot ('prj-kv-' + [guid]::NewGuid().ToString('N'))
if ($runDir -match '[^\x00-\x7F]') { throw 'Use an ASCII TEMP path, for example -TempRoot D:/Temp.' }
$sourceDir = Join-Path $runDir 'source'
$buildDir = Join-Path $runDir 'build'
$generator = if ([System.Environment]::OSVersion.Platform -eq 'Win32NT') { 'MinGW Makefiles' } else { 'Unix Makefiles' }
& "$PSScriptRoot/sync_mirrors.ps1"
# MinGW Makefiles 在中文绝对路径上可能找不到依赖；只复制独立实验的构建输入。
New-Item -ItemType Directory -Path $sourceDir -Force | Out-Null
foreach ($item in @('CMakeLists.txt', 'include', 'src', 'tests')) {
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot $item) -Destination $sourceDir -Recurse
}
& $cmake -S $sourceDir -B $buildDir -G $generator "-DCMAKE_CXX_COMPILER=$compiler" "-DCMAKE_BUILD_TYPE=$Configuration"
if ($LASTEXITCODE -ne 0) { throw "Configure failed: $LASTEXITCODE" }
& $cmake --build $buildDir --parallel 2
if ($LASTEXITCODE -ne 0) { throw "Build failed: $LASTEXITCODE" }
& $ctest --test-dir $buildDir --output-on-failure
if ($LASTEXITCODE -ne 0) { throw "Tests failed: $LASTEXITCODE" }
Write-Output "BUILD_DIR=$buildDir"
