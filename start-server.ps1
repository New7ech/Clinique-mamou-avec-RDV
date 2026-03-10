$ErrorActionPreference = 'Stop'

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $scriptDir

$localConfig = Join-Path $scriptDir 'server.local.ps1'
$exampleConfig = Join-Path $scriptDir 'server.local.example.ps1'

if (-not (Test-Path $localConfig)) {
  Write-Host 'Configuration locale introuvable: server.local.ps1' -ForegroundColor Yellow
  Write-Host 'Copiez server.local.example.ps1 vers server.local.ps1 puis renseignez vos vraies valeurs.' -ForegroundColor Yellow
  Write-Host ''
  Write-Host "Exemple:" -ForegroundColor Cyan
  Write-Host "Copy-Item '$exampleConfig' '$localConfig'"
  exit 1
}

. $localConfig

if (-not $env:BREVO_API_KEY) {
  Write-Host 'BREVO_API_KEY est vide dans server.local.ps1.' -ForegroundColor Red
  exit 1
}

Write-Host "Demarrage du serveur avec la configuration locale..." -ForegroundColor Green
node server.js
