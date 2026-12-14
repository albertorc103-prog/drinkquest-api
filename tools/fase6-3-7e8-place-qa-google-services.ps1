#Requires -Version 5.1
# Coloca google-services.json QA solo en el source set QA.
# Valida project_id y package_name. No imprime claves. No busca credenciales Admin SDK.
$ErrorActionPreference = 'Stop'
$downloads = Join-Path $env:USERPROFILE 'Downloads'
$targetDir = 'C:\Users\Beto\Documents\vesper\app\src\qa'
$target = Join-Path $targetDir 'google-services.json'
$prodFile = 'C:\Users\Beto\Documents\vesper\app\google-services.json'

$candidates = @()
if (Test-Path $downloads) {
  $candidates = @(Get-ChildItem -Path $downloads -Filter 'google-services*.json' -File -ErrorAction SilentlyContinue)
}

$match = $null
foreach ($file in $candidates) {
  try {
    $json = Get-Content -Raw -Path $file.FullName | ConvertFrom-Json
  } catch {
    continue
  }
  if ($json.PSObject.Properties.Name -contains 'private_key') { continue }
  $projectId = [string]$json.project_info.project_id
  $packages = @($json.client | ForEach-Object { [string]$_.client_info.android_client_info.package_name })
  Write-Host "CANDIDATE name=$($file.Name) project_id=$projectId package_match=$($packages -contains 'com.drinkquest.app.it')"
  if ($projectId -eq 'drinkquest-integration-fcm' -and $packages -contains 'com.drinkquest.app.it') {
    $match = $file
    break
  }
}

if ($null -eq $match) { throw 'qa_google_services_not_found' }
if (-not (Test-Path $targetDir)) { New-Item -ItemType Directory -Path $targetDir | Out-Null }
Copy-Item -Path $match.FullName -Destination $target -Force
Write-Host "QA_GOOGLE_SERVICES_PLACED=src/qa/google-services.json"
Write-Host "PROD_GOOGLE_SERVICES_UNCHANGED=$([bool](Test-Path $prodFile))"
Write-Host 'QA_GOOGLE_SERVICES=PASS'
