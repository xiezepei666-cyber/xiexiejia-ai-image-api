$ErrorActionPreference = 'Stop'
$studioConfigFile = Join-Path $PSScriptRoot 'install.json'
[Console]::OutputEncoding=New-Object Text.UTF8Encoding($false)
$OutputEncoding=[Console]::OutputEncoding
$studioInstalled = Test-Path -LiteralPath $studioConfigFile
if ($studioInstalled) {
    $env:STUDIO_LOCATION_FILE = $studioConfigFile
    $studioConfig = Get-Content -LiteralPath $studioConfigFile -Raw -Encoding UTF8 | ConvertFrom-Json
    foreach ($field in @('dataDir','cacheDir','tempDir')) {
        if ($studioConfig.$field -notmatch '^[A-Za-z]:[\\/]') { throw "安装配置中的 $field 不是本机绝对路径。" }
    }
    $env:STUDIO_DATA_DIR = $studioConfig.dataDir
    $env:STUDIO_STORAGE_DRIVE = [IO.Path]::GetPathRoot($studioConfig.dataDir).TrimEnd('\').ToUpperInvariant()
    $env:STUDIO_TEMP_DIR = $studioConfig.tempDir
    $studioCache = $studioConfig.cacheDir
    $env:STUDIO_PORT = [string]$studioConfig.port
    $studioNode = Join-Path $PSScriptRoot 'runtime\node.exe'
    $env:STUDIO_SHARP_MODULE = Join-Path $PSScriptRoot 'runtime\node_modules\sharp'
    $env:STUDIO_UNDICI_MODULE = Join-Path $PSScriptRoot 'runtime\node_modules\undici'
} else {
    $env:STUDIO_DATA_DIR = 'E:\AIData\CreationStudioReview\data\creation_studio'
    $env:STUDIO_STORAGE_DRIVE = 'E:'
    $env:STUDIO_TEMP_DIR = 'E:\Temp\CreationStudioReview'
    $env:STUDIO_PORT = '4318'
    $studioCache = 'E:\SoftwareCaches\CreationStudioReview'
    $studioNode = 'E:\SoftwareCaches\CreationStudioReview\runtime\node\bin\node.exe'
    if (-not (Test-Path -LiteralPath $studioNode)) { $studioNode = (Get-Command node -ErrorAction Stop).Source }
    if (-not $env:STUDIO_SHARP_MODULE) { $env:STUDIO_SHARP_MODULE = 'E:\SoftwareCaches\CreationStudioReview\runtime\node\node_modules\sharp' }
    if (-not $env:STUDIO_UNDICI_MODULE) { $env:STUDIO_UNDICI_MODULE = 'E:\SoftwareCaches\CreationStudioReview\runtime\node\node_modules\pnpm\dist\node_modules\undici' }
    if (-not $env:STUDIO_LOCATION_FILE) { $env:STUDIO_LOCATION_FILE = 'E:\AIData\CreationStudioReview\creation-studio-location.json' }
    if (Test-Path -LiteralPath $env:STUDIO_LOCATION_FILE) {
        $studioLocation = Get-Content -LiteralPath $env:STUDIO_LOCATION_FILE -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($studioLocation.schema -ne 1 -or $studioLocation.dataDir -notmatch '^[A-Za-z]:[\\/]') { throw '软件存储位置配置无效，请恢复存储配置备份。' }
        $env:STUDIO_DATA_DIR = $studioLocation.dataDir
        $env:STUDIO_STORAGE_DRIVE = [IO.Path]::GetPathRoot($studioLocation.dataDir).TrimEnd('\').ToUpperInvariant()
    }
}
if ([int]$env:STUDIO_PORT -lt 1024 -or [int]$env:STUDIO_PORT -gt 65535) { throw '安装端口配置无效。' }
$env:TEMP = $env:STUDIO_TEMP_DIR
$env:TMP = $env:STUDIO_TEMP_DIR
$env:TMPDIR = $env:STUDIO_TEMP_DIR
$env:NODE_COMPILE_CACHE = Join-Path $studioCache 'node-compile-cache'
$studioUrl = "http://127.0.0.1:$env:STUDIO_PORT"
function Get-StudioStatus {
    try { return Invoke-RestMethod -Uri "$studioUrl/api/status" -TimeoutSec 2 } catch { return $null }
}
function Assert-StudioIdentity($status) {
    if ($status.app -ne 'xiaoxiejia-creation-studio' -or [IO.Path]::GetFullPath($status.settings.dataDir).TrimEnd('\') -ine [IO.Path]::GetFullPath($env:STUDIO_DATA_DIR).TrimEnd('\')) {
        throw "端口 $env:STUDIO_PORT 正在运行另一份程序或数据目录。本次未操作它，请先退出另一份程序。"
    }
}
