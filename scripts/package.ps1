param([string]$OutputDirectory)
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$distRoot = [System.IO.Path]::GetFullPath((Join-Path $projectRoot 'dist'))
if (-not $OutputDirectory) { $OutputDirectory = Join-Path $distRoot 'LocalLedger-Windows' }
$destination = [System.IO.Path]::GetFullPath($OutputDirectory)
if (-not $destination.StartsWith($distRoot + [System.IO.Path]::DirectorySeparatorChar, [System.StringComparison]::OrdinalIgnoreCase)) { throw 'Package output must stay inside the project dist folder.' }
New-Item -ItemType Directory -Path $destination -Force | Out-Null
foreach ($name in @('package.json', 'package-lock.json', 'db.js', 'storage.js', 'server.js', 'Start.cmd', 'README.md', 'ADVANCED.md')) {
    Copy-Item -LiteralPath (Join-Path $projectRoot $name) -Destination (Join-Path $destination $name) -Force
}
foreach ($folder in @('public', 'scripts', 'runtime')) { New-Item -ItemType Directory -Path (Join-Path $destination $folder) -Force | Out-Null }
Get-ChildItem -LiteralPath (Join-Path $projectRoot 'public') | ForEach-Object { Copy-Item -LiteralPath $_.FullName -Destination (Join-Path $destination 'public') -Recurse -Force }
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'launch.js') -Destination (Join-Path $destination 'scripts\launch.js') -Force
$nodePath = (Get-Command node -ErrorAction Stop).Source
Copy-Item -LiteralPath $nodePath -Destination (Join-Path $destination 'runtime\node.exe') -Force
$nodeVersion = & $nodePath --version
$nodeLicense = Join-Path $projectRoot "licenses\node-$nodeVersion-LICENSE.txt"
if (-not (Test-Path -LiteralPath $nodeLicense)) { throw "Node.js license missing: $nodeLicense" }
Copy-Item -LiteralPath $nodeLicense -Destination (Join-Path $destination 'runtime\LICENSE') -Force
Push-Location $destination
try {
    & npm.cmd ci --omit=dev --ignore-scripts --offline --no-audit --no-fund --cache (Join-Path $projectRoot '.cache\npm')
    if ($LASTEXITCODE -ne 0) { throw 'Production dependency packaging failed.' }
} finally { Pop-Location }
Write-Output "Portable package ready: $destination"
Write-Output 'Double-click Start.cmd. Keep the complete folder when moving this application.'
