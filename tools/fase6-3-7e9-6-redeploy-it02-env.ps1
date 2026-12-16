#Requires -Version 5.1
<#
.SYNOPSIS
  Redeploy IT-02 con el MISMO SHA autorizado (aplica DATABASE_URL nueva).
  No actualiza código a E.9. No toca producción.

.EXAMPLE
  $env:RENDER_API_KEY = '<render>'
  $env:DRINKQUEST_IT_DEPLOY_AUTHORIZED = '1'
  powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\fase6-3-7e9-6-redeploy-it02-env.ps1
#>
param(
  [string]$CommitId = '5fd345f7a9ca824104ff528b72a5535d0086dea9'
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

function Write-Info([string]$Msg) { Write-Host "[e9.6-redeploy-it02] $Msg" }

if ([string]$env:DRINKQUEST_IT_DEPLOY_AUTHORIZED -ne '1') {
  throw 'DRINKQUEST_IT_DEPLOY_AUTHORIZED=1 requerido'
}
if (-not $env:RENDER_API_KEY) { throw 'RENDER_API_KEY ausente' }
$sha = $CommitId.Trim().ToLowerInvariant()
if ($sha -ne '5fd345f7a9ca824104ff528b72a5535d0086dea9') {
  throw 'it02_sha_must_remain_5fd345f7a9ca824104ff528b72a5535d0086dea9'
}

$It02 = @{ Name = 'drinkquest-api-integration-test-02'; Id = 'srv-dcg06dks728c73eou7ug' }
$headers = @{
  Authorization = "Bearer $($env:RENDER_API_KEY)"
  Accept = 'application/json'
  'Content-Type' = 'application/json'
}

function Get-Json($method, $uri, $body) {
  if ($null -eq $body) {
    return (Invoke-WebRequest -Method $method -Uri $uri -Headers $headers -UseBasicParsing).Content | ConvertFrom-Json
  }
  return (Invoke-WebRequest -Method $method -Uri $uri -Headers $headers -Body $body -UseBasicParsing).Content | ConvertFrom-Json
}

try {
  $svc = Get-Json GET "https://api.render.com/v1/services/$($It02.Id)" $null
  if ([string]$svc.name -ne $It02.Name) { throw 'it02_name_mismatch' }
  if ([string]$svc.branch -ne 'integration/cloud-it') { throw 'it02_branch_mismatch' }
  Write-Info "PRECHECK name=$($svc.name) branch=$($svc.branch)"
  Write-Info "REDEPLOY_SAME_SHA=$sha (env DATABASE_URL only)"
  Write-Info 'CODE_UPGRADE_TO_E9=0'

  $payload = @{ commitId = $sha; clearCache = 'do_not_clear' } | ConvertTo-Json
  $created = Get-Json POST "https://api.render.com/v1/services/$($It02.Id)/deploys" $payload
  $deploy = if ($created.deploy) { $created.deploy } else { $created }
  $deployId = [string]$deploy.id
  Write-Info "DEPLOY_START id=$deployId"

  $deadline = (Get-Date).AddMinutes(20)
  $final = $null
  do {
    Start-Sleep -Seconds 15
    $cur = Get-Json GET "https://api.render.com/v1/services/$($It02.Id)/deploys/$deployId" $null
    $item = if ($cur.deploy) { $cur.deploy } else { $cur }
    Write-Info "DEPLOY_POLL status=$($item.status) commit=$($item.commit.id)"
    $final = $item
  } while (
    $final.status -notin @('live', 'build_failed', 'update_failed', 'canceled', 'deactivated', 'pre_deploy_failed') -and
    (Get-Date) -lt $deadline
  )

  if ([string]$final.status -ne 'live') { throw "deploy_not_live status=$($final.status)" }
  if ([string]$final.commit.id -ne $sha) { throw "commit_mismatch got=$($final.commit.id)" }
  Write-Info 'REDEPLOY_IT02_ENV=PASS'
}
finally {
  Remove-Item Env:DRINKQUEST_IT_DEPLOY_AUTHORIZED -ErrorAction SilentlyContinue
}
