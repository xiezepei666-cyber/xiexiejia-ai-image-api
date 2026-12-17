param([switch]$NoOpen, [string]$DirectHosts = 'pipio.io,images.tenant.example')
. (Join-Path $PSScriptRoot 'launch-settings.ps1')
$env:STUDIO_PIPIO_IMAGE_PROXY_RETRY = '0'
if ($DirectHosts) {
    $studioDirectHostList = $DirectHosts.Split(',') | ForEach-Object { $_.Trim().ToLowerInvariant() }
    foreach ($studioDirectHost in $studioDirectHostList) {
        if ($studioDirectHost -notmatch '^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$') {
            throw '直连域名参数只接受以逗号分隔的完整域名，不能包含网址、端口或路径。'
        }
    }
    $studioExistingNoProxy = @($env:NO_PROXY -split '[,\s]+' | Where-Object { $_ })
    if (-not $PSBoundParameters.ContainsKey('DirectHosts') -and $studioExistingNoProxy -notcontains 'images.tenant.example') {
        $env:STUDIO_PIPIO_IMAGE_PROXY_RETRY = '1'
    }
    $env:NO_PROXY = (@($studioExistingNoProxy + $studioDirectHostList) | Select-Object -Unique) -join ','
}
New-Item -ItemType Directory -Path $env:TEMP, $studioCache -Force | Out-Null
if (-not (Test-Path -LiteralPath $studioNode)) { throw '缺少自带运行环境，请重新安装。' }
& $studioNode -e 'require(process.argv[1]);require(process.argv[2]);' $env:STUDIO_SHARP_MODULE $env:STUDIO_UNDICI_MODULE
if ($LASTEXITCODE -ne 0) { throw '运行组件不可用，请重新安装或检查运行环境配置。' }
$studioStatus = Get-StudioStatus
if ($studioStatus) { Assert-StudioIdentity $studioStatus }
if (-not $studioStatus) {
    $studioLocationScript = Join-Path $PSScriptRoot 'lib\storage-location.mjs'
    $studioMigrationLog = Join-Path $env:TEMP ('creation-storage-start-' + (Get-Date -Format 'yyyyMMdd-HHmmss-fff') + '.log')
    $studioMigrationExit = 1
    try { $studioResolved = & $studioNode --disable-warning=ExperimentalWarning $studioLocationScript apply --config $env:STUDIO_LOCATION_FILE --root $env:STUDIO_DATA_DIR 2> $studioMigrationLog; $studioMigrationExit = $LASTEXITCODE } catch { $_ | Out-File -LiteralPath $studioMigrationLog -Append -Encoding utf8 }
    if ($studioMigrationExit -eq 0) {
        $studioResolved = $studioResolved | ConvertFrom-Json
        $env:STUDIO_DATA_DIR = $studioResolved.dataDir
        $env:STUDIO_STORAGE_DRIVE = [IO.Path]::GetPathRoot($env:STUDIO_DATA_DIR).TrimEnd('\').ToUpperInvariant()
        $env:STUDIO_STORAGE_MIGRATION_ERROR = ''
    } else {
        if ((Test-Path -LiteralPath (Join-Path $env:STUDIO_DATA_DIR '.storage-migrating.json')) -or (Test-Path -LiteralPath (Join-Path $env:STUDIO_DATA_DIR '.storage-moved.json'))) { throw "数据迁移尚未完成，请重新打开原启动器恢复。详情：$studioMigrationLog" }
        $env:STUDIO_STORAGE_MIGRATION_ERROR = '数据目录迁移未完成，已继续使用原位置。请在存储位置中检查目标目录后重新保存。'
        Write-Warning "$env:STUDIO_STORAGE_MIGRATION_ERROR 详情：$studioMigrationLog"
    }
    $env:STUDIO_STORAGE_RESOLVED = '1'
    $studioServer = Join-Path $PSScriptRoot 'server.mjs'
    $studioStamp = Get-Date -Format 'yyyyMMdd-HHmmss-fff'
    $studioLog = Join-Path $env:TEMP "creation-studio-$studioStamp"
    $studioProcess = Start-Process -FilePath $studioNode -ArgumentList @('--disable-warning=ExperimentalWarning', ('"' + $studioServer + '"')) -WorkingDirectory $PSScriptRoot -WindowStyle Hidden -RedirectStandardOutput "$studioLog.out.log" -RedirectStandardError "$studioLog.err.log" -PassThru
    for ($studioTry = 0; $studioTry -lt 60; $studioTry++) {
        Start-Sleep -Milliseconds 250
        $studioStatus = Get-StudioStatus
        if ($studioStatus) { break }
        if ($studioProcess.HasExited) { break }
    }
    if (-not $studioStatus) { throw "本地服务未能启动。请查看 $studioLog.err.log" }
    Assert-StudioIdentity $studioStatus
}
if (-not $NoOpen) {
    $studioBrowsers = @(
        (Join-Path $env:ProgramFiles 'Google\Chrome\Application\chrome.exe'),
        (Join-Path ${env:ProgramFiles(x86)} 'Google\Chrome\Application\chrome.exe'),
        (Join-Path $env:LOCALAPPDATA 'Google\Chrome\Application\chrome.exe'),
        (Join-Path ${env:ProgramFiles(x86)} 'Microsoft\Edge\Application\msedge.exe'),
        (Join-Path $env:ProgramFiles 'Microsoft\Edge\Application\msedge.exe')
    )
    $studioBrowser = $studioBrowsers | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
    if ($studioBrowser) {
        $studioBrowserData = Join-Path $studioCache 'Chrome'
        $studioBrowserCache = Join-Path $studioCache 'ChromeCache'
        New-Item -ItemType Directory -Path $studioBrowserData, $studioBrowserCache -Force | Out-Null
        Start-Process -FilePath $studioBrowser -ArgumentList @(('--user-data-dir="' + $studioBrowserData + '"'), ('--disk-cache-dir="' + $studioBrowserCache + '"'), '--no-first-run', '--no-default-browser-check', "--app=$studioUrl") -WindowStyle Normal
    } else {
        Start-Process $studioUrl
    }
}
Write-Output "小谢家图片创作已就绪：$studioUrl"
