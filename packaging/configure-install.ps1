param([Parameter(Mandatory=$true)][string]$DataHome, [int]$Port=4318)
$ErrorActionPreference='Stop'
$appRoot=Split-Path $PSScriptRoot -Parent
[Console]::OutputEncoding=New-Object Text.UTF8Encoding($false)
$OutputEncoding=[Console]::OutputEncoding
$configFile=Join-Path $appRoot 'install.json'
if(Test-Path -LiteralPath $configFile){Write-Output '保留已有安装配置与数据目录。';exit 0}
if($DataHome -notmatch '^[A-Za-z]:[\\/]' -or $Port -lt 1024 -or $Port -gt 65535){throw '数据目录或端口配置无效。'}
$DataHome=[IO.Path]::GetFullPath($DataHome).TrimEnd('\')
if($DataHome -ieq $appRoot -or $DataHome.StartsWith($appRoot.TrimEnd('\')+'\',[StringComparison]::OrdinalIgnoreCase)){throw '数据目录必须放在程序安装目录之外。'}
New-Item -ItemType Directory -Path $DataHome -Force | Out-Null
$node=Join-Path $appRoot 'runtime\node.exe'
$physical=& $node -e "console.log(require('node:fs').realpathSync(process.argv[1]));" $DataHome
if($LASTEXITCODE -ne 0){throw '无法验证数据目录。'}
if([IO.Path]::GetPathRoot($physical) -ine [IO.Path]::GetPathRoot($DataHome)){throw '数据目录的物理盘符与所选盘符不一致。'}
$cache=Join-Path $physical 'cache'
$temp=Join-Path $physical 'temp'
if($physical -ieq 'E:\AIData\CreationStudioReviewInstalled'){$cache='E:\SoftwareCaches\CreationStudioReviewInstalled';$temp='E:\Temp\CreationStudioReview'}
$config=@{schema=1;dataDir=(Join-Path $physical 'data\creation_studio');cacheDir=$cache;tempDir=$temp;port=$Port}
New-Item -ItemType Directory -Path $config.dataDir,$cache,$temp -Force | Out-Null
$config | ConvertTo-Json | Set-Content -LiteralPath $configFile -Encoding UTF8
Write-Output '安装目录配置完成。'
