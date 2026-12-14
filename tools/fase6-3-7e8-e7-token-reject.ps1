#Requires -Version 5.1
# Comprueba el rechazo del controlador E.7 tras retirar el token temporal.
# Modo offline por defecto. No procesa jobs. No imprime secretos.
param(
  [ValidateSet('offline', 'check')]
  [string]$Mode = 'offline'
)

$ErrorActionPreference = 'Stop'
Set-Location 'C:\Users\Beto\Documents\vesper\backend'

function Write-Safe([string]$Message) { Write-Host $Message }

$targets = @(
  @{ Name = 'IT-01'; Url = 'https://drinkquest-api-integration-test-01.onrender.com/api/v1/internal/e7/storage-jobs/preservation' },
  @{ Name = 'IT-02'; Url = 'https://drinkquest-api-integration-test-02.onrender.com/api/v1/internal/e7/storage-jobs/preservation' }
)

if ($Mode -eq 'offline') {
  if ($targets.Count -ne 2) { throw 'targets' }
  foreach ($t in $targets) {
    if ($t.Url -notmatch '^https://drinkquest-api-integration-test-0[12]\.onrender\.com/') {
      throw 'target_must_be_it'
    }
    if ($t.Url -match 'drinkquest-api\.onrender\.com') { throw 'prod_target_rejected' }
  }
  Write-Safe 'E7_REJECT_TARGET=IT_ONLY'
  Write-Safe 'E7_REJECT_NO_PROCESS_TOKEN=prepared'
  Write-Safe 'E7_REJECT_EXPECT=403_OR_404'
  Write-Safe 'OFFLINE_E7_TOKEN_REJECT=PASS'
  exit 0
}

if ([string]$env:DRINKQUEST_IT_E7_REJECT_CHECK -ne '1') {
  throw 'DRINKQUEST_IT_E7_REJECT_CHECK=1 requerido'
}

foreach ($t in $targets) {
  foreach ($header in @($null, 'retirado')) {
    try {
      $reqHeaders = @{ 'Content-Type' = 'application/json' }
      if ($null -ne $header) { $reqHeaders['x-drinkquest-e7-process'] = $header }
      $res = Invoke-WebRequest -Method POST -Uri $t.Url -Headers $reqHeaders -Body '{"fixtureOwnerIds":[]}' -UseBasicParsing
      $code = [int]$res.StatusCode
    } catch {
      $code = 0
      if ($_.Exception.Response) { $code = [int]$_.Exception.Response.StatusCode }
    }
    Write-Safe "E7_REJECT $($t.Name) status=$code"
    if ($code -ne 403 -and $code -ne 404) { throw "e7_controller_still_open $($t.Name) status=$code" }
  }
}
Write-Safe 'E7_TOKEN_REJECT=PASS'
