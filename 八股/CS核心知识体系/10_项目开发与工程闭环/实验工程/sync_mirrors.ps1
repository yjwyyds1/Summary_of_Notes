param([switch]$Update)
$ErrorActionPreference = 'Stop'
$encoding = [System.Text.UTF8Encoding]::new($false)
$sources = foreach ($folder in @('include', 'src', 'tests')) {
    Get-ChildItem -LiteralPath (Join-Path $PSScriptRoot $folder) -File -Recurse |
        Where-Object { $_.Extension -in @('.cpp', '.hpp') }
}
foreach ($source in $sources) {
    $code = [System.IO.File]::ReadAllText($source.FullName)
    $mirror = [System.IO.Path]::ChangeExtension($source.FullName, '.md')
    $expected = '# ' + $source.Name + "`n`n" +
        '完整源码镜像（包含全部中文注释）。修改源码后运行 `./sync_mirrors.ps1 -Update`，检查用 `./sync_mirrors.ps1`。' +
        "`n`n" + '```cpp' + "`n" + $code + '```' + "`n"
    if ($Update) { [System.IO.File]::WriteAllText($mirror, $expected, $encoding) }
    elseif (-not (Test-Path -LiteralPath $mirror) -or
            [System.IO.File]::ReadAllText($mirror) -cne $expected) {
        throw "Mirror differs: $mirror"
    }
}
Write-Output "PASS $(@($sources).Count) complete source mirrors"
