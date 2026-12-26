param(
    [Parameter(Mandatory=$true)][string]$Binary,
    [Parameter(Mandatory=$true)][string]$OutputDirectory
)
# 仅在 Windows 上测量已经构建好的示例进程。父进程的工作集不含编译器或重启校验子进程。
$ErrorActionPreference = "Stop"
$exe = (Resolve-Path -LiteralPath $Binary).Path
if ([IO.Path]::GetFileName($exe) -ne "memory_review.exe") { throw "请指定已构建的 memory_review.exe" }
$root = (New-Item -ItemType Directory -Path $OutputDirectory -Force).FullName
$oldTemp = $env:TEMP
$oldTmp = $env:TMP
try {
    $env:TEMP = $root
    $env:TMP = $root
    foreach ($size in 128,512) {
        $outFile = Join-Path $root "cache-$size.jsonl"
        $errorFile = Join-Path $root "cache-$size.err"
        $peakPath = Join-Path $root "memory-$size.json"
        if ((Test-Path -LiteralPath $outFile) -or (Test-Path -LiteralPath $errorFile) -or (Test-Path -LiteralPath $peakPath)) {
            throw "结果文件已存在，请指定新目录"
        }
        $proc = Start-Process -FilePath $exe -ArgumentList @("--cache","$size") -WindowStyle Hidden -PassThru -RedirectStandardOutput $outFile -RedirectStandardError $errorFile
        $peak = 0L
        try {
            while (-not $proc.WaitForExit(50)) {
                $proc.Refresh()
                if (-not $proc.HasExited) { $peak = [Math]::Max($peak, $proc.PeakWorkingSet64) }
            }
            $proc.WaitForExit()
            if ($proc.ExitCode -ne 0) { throw (Get-Content -LiteralPath $errorFile -Raw -Encoding UTF8) }
            if ($peak -le 0) { throw "未采集到工作集峰值" }
            $record = [PSCustomObject]@{capacity_kib=$size; peak_working_set_bytes=$peak}
            $record | ConvertTo-Json -Compress | Set-Content -LiteralPath $peakPath -Encoding UTF8
            $record
        } finally {
            $proc.Dispose()
        }
    }
} finally {
    $env:TEMP = $oldTemp
    $env:TMP = $oldTmp
}
