param([switch]$Quiet)
. (Join-Path $PSScriptRoot 'launch-settings.ps1')
$marker = Join-Path $env:STUDIO_DATA_DIR 'instance.lock'
$owner = $null
if (Test-Path -LiteralPath $marker) {
    $owner = Get-Content -LiteralPath $marker -Raw | ConvertFrom-Json
    if (-not $owner.pid -or -not $owner.token) { throw '实例标记尚未完成，请稍后再试。' }
}
if (-not $owner -or -not (Get-Process -Id $owner.pid -ErrorAction SilentlyContinue)) {
    if (-not $Quiet) { Write-Output '程序已经退出。' }
    exit 0
}
$studioStatus = Get-StudioStatus
if (-not $studioStatus) { throw '实例仍在启动或停止，请稍后再试。' }
Assert-StudioIdentity $studioStatus
try {
    $null = Invoke-RestMethod -Uri "$studioUrl/api/shutdown" -Method Post -ContentType 'application/json' -Headers @{'X-Local-Studio'='1'} -Body (@{token=$owner.token} | ConvertTo-Json -Compress) -TimeoutSec 15
} catch { throw '未能安全退出。请确认生成、识图和文件夹选择均已结束，再重试；旧版本需先手动退出服务。' }
for ($attempt=0; $attempt -lt 60; $attempt++) {
    if (-not (Test-Path -LiteralPath $marker) -and -not (Get-Process -Id $owner.pid -ErrorAction SilentlyContinue)) {
        if (-not $Quiet) { Write-Output '已安全退出，创作记录保留。' }
        exit 0
    }
    Start-Sleep -Milliseconds 250
}
throw '程序仍在收尾，请稍后再试。'
