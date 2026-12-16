#Requires -Version 5.1
<#
.SYNOPSIS
  Despliega SOLO IT-01 al SHA autorizado E.9.6. No toca IT-02 ni producción.

.EXAMPLE
  $env:RENDER_API_KEY = '<render>'   # no echo
  $env:DRINKQUEST_IT_DEPLOY_AUTHORIZED = '1'
  $env:DRINKQUEST_IT_EXPECTED_HEAD = '<sha40>'
  powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\fase6-3-7e9-6-deploy-it01.ps1
#>
param(
  [string]$CommitId = ''
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

function Write-Info([string]$Msg) { Write-Host "[e9.6-deploy-it01] $Msg" }

if ([string]$env:DRINKQUEST_IT_DEPLOY_AUTHORIZED -ne '1') {
  throw 'DRINKQUEST_IT_DEPLOY_AUTHORIZED=1 requerido'
}
if (-not $env:RENDER_API_KEY) { throw 'RENDER_API_KEY ausente' }

$sha = if ($CommitId) { $CommitId.Trim().ToLowerInvariant() } else { [string]$env:DRINKQUEST_IT_EXPECTED_HEAD }
if ($sha -notmatch '^[0-9a-f]{40}$') { throw 'CommitId/DRINKQUEST_IT_EXPECTED_HEAD inválido' }

$It01 = @{ Name = 'drinkquest-api-integration-test-01'; Id = 'srv-dccos7brjlhs739od40g' }
$It02Id = 'srv-dcg06dks728c73eou7ug'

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
  $svc = Get-Json GET "https://api.render.com/v1/services/$($It01.Id)" $null
  if ([string]$svc.name -ne $It01.Name) { throw 'it01_name_mismatch' }
  if ([string]$svc.branch -ne 'integration/cloud-it') { throw 'it01_branch_mismatch' }
  Write-Info "PRECHECK name=$($svc.name) branch=$($svc.branch) plan=$($svc.serviceDetails.plan)"
  Write-Info "AUTHORIZED_SHA=$sha"
  Write-Info 'SCOPE=IT01_ONLY it02_deploy=0'

  # Confirmar IT-02 no se toca (solo lectura)
  $svc2 = Get-Json GET "https://api.render.com/v1/services/$It02Id" $null
  Write-Info "IT02_READONLY name=$($svc2.name) (no deploy)"

  $payload = @{ commitId = $sha; clearCache = 'do_not_clear' } | ConvertTo-Json
  $created = Get-Json POST "https://api.render.com/v1/services/$($It01.Id)/deploys" $payload
  $deploy = if ($created.deploy) { $created.deploy } else { $created }
  $deployId = [string]$deploy.id
  Write-Info "DEPLOY_START id=$deployId status=$($deploy.status)"

  $deadline = (Get-Date).AddMinutes(20)
  $final = $null
  do {
    Start-Sleep -Seconds 15
    $cur = Get-Json GET "https://api.render.com/v1/services/$($It01.Id)/deploys/$deployId" $null
    $item = if ($cur.deploy) { $cur.deploy } else { $cur }
    Write-Info "DEPLOY_POLL status=$($item.status) commit=$($item.commit.id)"
    $final = $item
  } while (
    $final.status -notin @('live', 'build_failed', 'update_failed', 'canceled', 'deactivated', 'pre_deploy_failed') -and
    (Get-Date) -lt $deadline
  )

  if ([string]$final.status -ne 'live') {
    throw "deploy_not_live status=$($final.status)"
  }
  if ([string]$final.commit.id -ne $sha) {
    throw "deploy_commit_mismatch got=$($final.commit.id)"
  }
  Write-Info 'DEPLOY_IT01=PASS'
  Write-Info 'NEXT=health + env effective + webhook E9 manual enable'
}
finally {
  Remove-Item Env:DRINKQUEST_IT_DEPLOY_AUTHORIZED -ErrorAction SilentlyContinue
}
