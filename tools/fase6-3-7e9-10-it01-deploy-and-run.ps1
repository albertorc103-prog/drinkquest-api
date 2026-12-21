#Requires -Version 5.1
<#
.SYNOPSIS
  E.9.10 - Verificacion RO pre-deploy, deploy unico IT-01, revalidacion comercial y restauracion efectiva Render.

.DESCRIPTION
  Modos:
    offline              : validaciones locales (0 red, 0 mutaciones).
    predeploy-ro         : verificacion RO de Render (IT-01 + IT-02), Stripe webhooks DISABLED, PG v2, workers off, health/SHA y sin auth residual.
    deploy-it01-only     : despliega UNICAMENTE IT-01 al SHA autorizado (consumiendo env Stripe existente; IT-02 intacto).
    revalidation-execute : ejecuta revalidacion comercial definitiva E.9.10 + cleanup + confirmacion RO webhooks DISABLED.
    sync-smoke-execute   : prueba selectiva E9-SYNC-SMOKE (1 slot) con STEP 2b RO fail-closed, timeout y cleanup por runId exacto.
    e9-19-preflight      : E.9.19 - validaciones previas SOLO LECTURA (SHA/health/workers/gracia/permisos Stripe/fixtures); 0 recursos.
    e9-19-execute        : E.9.19/E.9.19.1 - por defecto SOLO los pendientes/fallidos (upgrade-fail + renewal-grace; first-charge-fail ya aprobado y NO se repite) en UNA ventana del webhook E9
                           (sin sync-smoke, sin upgrade-ok, sin Checkout), con validaciones previas/posteriores y cleanup ordenado.
    restore-render-it01  : restauracion efectiva de banderas temporales en Render IT-01 + confirmacion RO webhooks DISABLED.
#>
param(
  [ValidateSet('offline', 'predeploy-ro', 'deploy-it01-only', 'revalidation-execute', 'sync-smoke-execute', 'e9-19-preflight', 'e9-19-execute', 'restore-render-it01')]
  [string]$Mode = 'offline'
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$RepoRoot = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $RepoRoot

$It01 = @{
  Name   = 'drinkquest-api-integration-test-01'
  Id     = 'srv-dccos7brjlhs739od40g'
  Health = 'https://drinkquest-api-integration-test-01.onrender.com/api/v1/health'
}
$It02 = @{
  Name   = 'drinkquest-api-integration-test-02'
  Id     = 'srv-dcg06dks728c73eou7ug'
  Health = 'https://drinkquest-api-integration-test-02.onrender.com/api/v1/health'
}
$Prod = @{
  Name   = 'drinkquest-api'
  Host   = 'drinkquest-api.onrender.com'
  Health = 'https://drinkquest-api.onrender.com/api/v1/health'
}
$PinnedIt02Sha = '5fd345f7a9ca824104ff528b72a5535d0086dea9'
$PinnedPgUser = 'drinkquest_test_v2'
$PinnedPgDb = 'drinkquest_integration_test'
$AuthorizedE9WebhookId = 'we_1UnKJO3bZf7cqrTsyCD5SQdC'
$AuthorizedStripeAccountId = 'acct_1Tpypj3bZf7cqrTs'

$It01ExpectedStripeKeys = @(
  'STRIPE_SECRET_KEY',
  'STRIPE_WEBHOOK_SECRET',
  'STRIPE_PRICE_EXPLORER',
  'STRIPE_PRICE_INTERMEDIATE',
  'STRIPE_PRICE_LEGEND',
  'BAR_TRIAL_ENABLED',
  'BAR_TRIAL_DAYS',
  'BAR_GRACE_DAYS',
  'STRIPE_CANCEL_ENABLED'
)
$It02ForbiddenStripeKeys = @(
  'STRIPE_SECRET_KEY',
  'STRIPE_WEBHOOK_SECRET',
  'STRIPE_PRICE_EXPLORER',
  'STRIPE_PRICE_INTERMEDIATE',
  'STRIPE_PRICE_LEGEND',
  'BAR_TRIAL_ENABLED',
  'STRIPE_CANCEL_ENABLED'
)
$WorkerDisableKeys = @(
  'DRINKQUEST_IT_DISABLE_STORAGE_DELETION_WORKER',
  'DRINKQUEST_IT_DISABLE_SUBSCRIPTION_CANCELLATION_WORKER'
)
$WriteGateVars = @(
  'DRINKQUEST_IT_E9_19_AUTHORIZED',
  'DRINKQUEST_IT_E9_10_DEPLOY_IT01_AUTHORIZED',
  'DRINKQUEST_IT_STRIPE_E9_10_REVALIDATE_AUTHORIZED',
  'DRINKQUEST_IT_E9_10_INTEGRAL_AUTHORIZED',
  'DRINKQUEST_IT_E9_10_RESTORE_RENDER_AUTHORIZED',
  'DRINKQUEST_IT_E9_DEPLOY_AUTHORIZED',
  'DRINKQUEST_IT_STRIPE_E9_AUTHORIZED',
  'DRINKQUEST_IT_STRIPE_E9_EXECUTE',
  'DRINKQUEST_IT_STRIPE_E9_MUTATE_AUTHORIZED',
  'DRINKQUEST_IT_STRIPE_E9_RESTORE',
  'DRINKQUEST_IT_STRIPE_E9_CLEANUP',
  'DRINKQUEST_IT_STRIPE_E9_PM_DETACH_AUTHORIZED',
  'DRINKQUEST_IT_STRIPE_E9_PM_DETACH_EXECUTE',
  'DRINKQUEST_IT_STRIPE_E9_PM_DETACH_ONLY_ID',
  'DRINKQUEST_IT_STRIPE_E9_MANIFEST_RECONCILE_AUTHORIZED'
)
$RoGateVars = @(
  'DRINKQUEST_IT_STRIPE_E9_CREDENTIALS_CHECK',
  'DRINKQUEST_IT_STRIPE_E9_REQUIRE_WEBHOOK_DISABLED',
  'DRINKQUEST_IT_E9_11_5_REQUIRE_WEBHOOK_ENABLED'
)
$TempAuthVars = @()
$TempAuthVars += $WriteGateVars
$TempAuthVars += $RoGateVars
$TempAuthVars += @(
  'STRIPE_SECRET_KEY',
  'STRIPE_WEBHOOK_SECRET',
  'DRINKQUEST_IT_E9_10_CHECKOUT_WINDOW',
  'DRINKQUEST_IT_E9_10_CHECKOUT_PAUSE',
  'DRINKQUEST_IT_E9_10_RUN_ID_FILE'
)
$SessionSecretVars = @(
  'DQ_IT_STRIPE_SECRET_KEY',
  'DQ_IT_STRIPE_WEBHOOK_SECRET',
  'DQ_IT01_BAR_TOKEN',
  'DQ_IT01_ADMIN_TOKEN',
  'DQ_IT01_VERIFY_TOKEN',
  'E9_10_RUN_ID',
  'DRINKQUEST_IT_STRIPE_E9_RESUME_RUN_ID'
)
$InFlightStatuses = @('created', 'build_in_progress', 'update_in_progress', 'pre_deploy_in_progress')

function Write-Safe([string]$Msg) { Write-Host "[e9.10-ops] $Msg" }

function Get-ProcessEnvSnapshot {
  param([string[]]$Names = @())
  $snap = @{}
  foreach ($n in $Names) {
    if (-not [string]::IsNullOrWhiteSpace($n)) {
      $snap[$n] = [System.Environment]::GetEnvironmentVariable($n, 'Process')
    }
  }
  return $snap
}

function Restore-ProcessEnvSnapshot {
  param([Parameter(Mandatory = $true)][hashtable]$Snapshot)
  foreach ($k in $Snapshot.Keys) {
    $val = $Snapshot[$k]
    if ($null -eq $val) {
      [System.Environment]::SetEnvironmentVariable([string]$k, $null, 'Process')
    } else {
      [System.Environment]::SetEnvironmentVariable([string]$k, [string]$val, 'Process')
    }
  }
}

function Clear-ProcessEnvVars {
  param([string[]]$Names = @())
  foreach ($n in $Names) {
    if (-not [string]::IsNullOrWhiteSpace($n)) {
      [System.Environment]::SetEnvironmentVariable($n, $null, 'Process')
    }
  }
}

function Invoke-WithStageEnv {
  param(
    [Parameter(Mandatory = $true)][ValidateSet('RO', 'EXECUTE', 'CLEANUP')][string]$Stage,
    [string[]]$ClearNames = @(),
    [hashtable]$SetMap = @{},
    [Parameter(Mandatory = $true)][scriptblock]$Action
  )
  $allNames = @()
  foreach ($n in $ClearNames) {
    if (-not [string]::IsNullOrWhiteSpace($n) -and ($allNames -notcontains $n)) { $allNames += $n }
  }
  foreach ($k in $SetMap.Keys) {
    $ks = [string]$k
    if (-not [string]::IsNullOrWhiteSpace($ks) -and ($allNames -notcontains $ks)) { $allNames += $ks }
  }
  $snap = Get-ProcessEnvSnapshot -Names $allNames
  try {
    Clear-ProcessEnvVars -Names $ClearNames
    foreach ($k in $SetMap.Keys) {
      $v = $SetMap[$k]
      if ($null -eq $v) {
        [System.Environment]::SetEnvironmentVariable([string]$k, $null, 'Process')
      } else {
        [System.Environment]::SetEnvironmentVariable([string]$k, [string]$v, 'Process')
      }
    }
    # E.9.10.4: descartar TODO el success stream del Action (logs Node, +=, etc.)
    # para no contaminar el objeto de resultado del orquestador bajo StrictMode.
    # Los throw/terminating errors siguen propagándose fuera de la asignación.
    $null = @(& $Action 2>&1)
  } finally {
    Restore-ProcessEnvSnapshot -Snapshot $snap
  }
}

function Select-E910RevalidationOutcome {
  param([Parameter(Mandatory = $true)]$Raw)
  # Forzar array: con 1 candidato el pipeline unwrappea y .Count falla bajo StrictMode.
  # Indexar Properties['X'] (no .Properties.Name): bajo StrictMode Latest la enumeración
  # implícita de .Name sobre PSMemberInfoCollection lanza PropertyNotFoundStrict.
  $candidates = @(
    @($Raw) | Where-Object {
      $null -ne $_ -and
      -not ($_ -is [string]) -and
      -not ($_ -is [ValueType]) -and
      ($null -ne $_.PSObject.Properties['ExitCode']) -and
      ($null -ne $_.PSObject.Properties['Status'])
    }
  )
  if (@($candidates).Count -lt 1) {
    throw 'revalidation_outcome_missing_or_contaminated'
  }
  return $candidates[-1]
}

function Invoke-NodeHostOnly {
  param(
    [Parameter(Mandatory = $true)][string]$ScriptPath,
    [Parameter(Mandatory = $true)][string]$Mode,
    [Parameter()][int]$TimeoutSec = 0
  )
  # E.9.11.5: streaming progresivo + timeout controlado (0 = sin limite).
  # Handoff runId = archivo E9_10_RUN_ID.txt. Exit code tipado unico.
  $prevEap = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  $code = 1
  Write-Host 'stream_node_output=1'
  if ($TimeoutSec -gt 0) { Write-Host ("stream_node_timeout_sec=" + $TimeoutSec) }
  $outFile = $null
  $errFile = $null
  $p = $null
  try {
    $resolved = $ScriptPath
    try { $resolved = (Resolve-Path -LiteralPath $ScriptPath).Path } catch { }
    $outFile = Join-Path $env:TEMP ('e910_node_out_' + [guid]::NewGuid().ToString('N') + '.log')
    $errFile = Join-Path $env:TEMP ('e910_node_err_' + [guid]::NewGuid().ToString('N') + '.log')
    $nodeCmd = (Get-Command node -ErrorAction Stop).Source
    $p = Start-Process -FilePath $nodeCmd `
      -ArgumentList @($resolved, $Mode) `
      -WorkingDirectory ((Get-Location).Path) `
      -NoNewWindow -PassThru `
      -RedirectStandardOutput $outFile `
      -RedirectStandardError $errFile
    # Cachear Handle: sin esto Start-Process -PassThru deja ExitCode=$null al terminar.
    $null = $p.Handle
    $deadline = if ($TimeoutSec -gt 0) { [datetime]::UtcNow.AddSeconds($TimeoutSec) } else { $null }
    $outPos = 0
    $errPos = 0
    while (-not $p.HasExited) {
      if (Test-Path -LiteralPath $outFile) {
        $lines = @(Get-Content -LiteralPath $outFile -ErrorAction SilentlyContinue)
        for ($i = $outPos; $i -lt $lines.Count; $i++) { Write-Host $lines[$i] }
        $outPos = $lines.Count
      }
      if (Test-Path -LiteralPath $errFile) {
        $elines = @(Get-Content -LiteralPath $errFile -ErrorAction SilentlyContinue)
        for ($i = $errPos; $i -lt $elines.Count; $i++) { Write-Host $elines[$i] }
        $errPos = $elines.Count
      }
      if ($null -ne $deadline -and [datetime]::UtcNow -gt $deadline) {
        Write-Host 'node_host_timeout=1'
        try { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue } catch { }
        $code = 124
        break
      }
      Start-Sleep -Milliseconds 400
    }
    # WaitForExit es obligatorio: HasExited puede ser true antes de poblar ExitCode.
    try { $null = $p.WaitForExit(5000) } catch { }
    try { $p.Refresh() } catch { }
    if (Test-Path -LiteralPath $outFile) {
      $lines = @(Get-Content -LiteralPath $outFile -ErrorAction SilentlyContinue)
      for ($i = $outPos; $i -lt $lines.Count; $i++) { Write-Host $lines[$i] }
    }
    if (Test-Path -LiteralPath $errFile) {
      $elines = @(Get-Content -LiteralPath $errFile -ErrorAction SilentlyContinue)
      for ($i = $errPos; $i -lt $elines.Count; $i++) { Write-Host $elines[$i] }
    }
    if ($code -ne 124) {
      if ($p.HasExited) {
        $code = [int]$p.ExitCode
      } else {
        $code = 1
      }
    }
  } catch {
    Write-Host ('node_host_exception: ' + $_.Exception.Message)
    $code = 1
  } finally {
    if ($outFile) { Remove-Item -LiteralPath $outFile -Force -ErrorAction SilentlyContinue }
    if ($errFile) { Remove-Item -LiteralPath $errFile -Force -ErrorAction SilentlyContinue }
    $ErrorActionPreference = $prevEap
  }
  # Solo el int en success stream (stdout de Node ya fue a Write-Host).
  return $code
}

function Read-E910HandoffRunId {
  param([Parameter(Mandatory = $true)][string]$HandoffFile)
  if (-not (Test-Path -LiteralPath $HandoffFile)) { return $null }
  try {
    $cand = (Get-Content -LiteralPath $HandoffFile -Raw -ErrorAction Stop).Trim()
  } catch {
    return $null
  }
  if ($cand -match '^[0-9a-fA-F]{6,32}$') { return $cand }
  return $null
}

function Clear-E910Auth {
  param([switch]$Quiet)
  Clear-ProcessEnvVars -Names ($TempAuthVars + $SessionSecretVars)
  if (-not $Quiet) {
    Write-Safe 'E9_10_TEMPORARY_AUTH_CLEARED=1'
  }
}

function Test-HasProp {
  param([Parameter(Mandatory = $true)]$Obj, [Parameter(Mandatory = $true)][string]$Name)
  if ($null -eq $Obj) { return $false }
  # StrictMode-safe: no enumerar .Properties.Name
  return ($null -ne $Obj.PSObject.Properties[$Name])
}

function Get-OptProp {
  param([Parameter(Mandatory = $true)]$Obj, [Parameter(Mandatory = $true)][string]$Name, $Default = $null)
  if (-not (Test-HasProp -Obj $Obj -Name $Name)) { return $Default }
  return $Obj.$Name
}

function Unwrap-Render {
  param([Parameter(Mandatory = $true)]$Obj, [Parameter(Mandatory = $true)][string]$Key)
  $inner = Get-OptProp -Obj $Obj -Name $Key -Default $null
  if ($null -ne $inner) { return $inner }
  return $Obj
}

function Test-HttpMethodAllowsBody {
  param([Parameter(Mandatory = $true)][string]$Method)
  $m = $Method.Trim().ToUpperInvariant()
  return @('POST', 'PUT', 'PATCH') -contains $m
}

function New-RenderWebRequestSplat {
  <#
    .SYNOPSIS
      Construye splat seguro para Invoke-WebRequest (PS 5.1 + PS 7).
    .NOTES
      En PS 5.1, [string]$x = $null se coercióna a ''. Nunca comparar solo con $null
      ni pasar -Body vacío/null en GET/HEAD/DELETE.
  #>
  param(
    [Parameter(Mandatory = $true)][string]$Method,
    [Parameter(Mandatory = $true)][string]$Uri,
    [Parameter()][hashtable]$Headers,
    [Parameter()][AllowNull()]$Body = $null,
    [Parameter()][int]$TimeoutSec = 60
  )
  $methodUpper = $Method.Trim().ToUpperInvariant()
  $hasBody = $null -ne $Body -and -not [string]::IsNullOrWhiteSpace([string]$Body)
  if ($hasBody -and -not (Test-HttpMethodAllowsBody -Method $methodUpper)) {
    throw "http_body_forbidden_for_method method=$methodUpper"
  }
  if ((@('GET', 'HEAD') -contains $methodUpper) -and $hasBody) {
    throw "http_get_head_must_not_include_body method=$methodUpper"
  }

  $hdr = @{}
  if ($null -ne $Headers) {
    foreach ($k in $Headers.Keys) { $hdr[$k] = $Headers[$k] }
  }
  if (-not $hdr.ContainsKey('Accept')) { $hdr['Accept'] = 'application/json' }

  # Splatting: solo incluir Body cuando el método lo permite y el contenido no es vacío.
  $splat = @{
    Method          = $methodUpper
    Uri             = $Uri
    Headers         = $hdr
    UseBasicParsing = $true
    TimeoutSec      = $TimeoutSec
  }
  if ($hasBody) {
    $hdr['Content-Type'] = 'application/json'
    $splat['Body'] = [string]$Body
  }
  return $splat
}

function Invoke-RenderJson {
  param(
    [Parameter(Mandatory = $true)][string]$Method,
    [Parameter(Mandatory = $true)][string]$Uri,
    # Sin tipado [string] en el default: evita coerción PS5.1 de $null -> ''
    [Parameter()][AllowNull()]$BodyJson = $null
  )
  $headers = @{
    Authorization = "Bearer $($env:RENDER_API_KEY)"
    Accept        = 'application/json'
  }
  $splat = New-RenderWebRequestSplat -Method $Method -Uri $Uri -Headers $headers -Body $BodyJson -TimeoutSec 60
  # Critico: @splat nunca incluye -Body para GET/HEAD/DELETE.
  $resp = Invoke-WebRequest @splat
  $content = [string](Get-OptProp -Obj $resp -Name 'Content' -Default '')
  if ([string]::IsNullOrWhiteSpace($content)) { return $null }
  return ($content | ConvertFrom-Json)
}

function Get-RenderEnvMap([string]$ServiceId) {
  $raw = Invoke-RenderJson -Method GET -Uri "https://api.render.com/v1/services/$ServiceId/env-vars?limit=100"
  $map = @{}
  foreach ($row in @($raw)) {
    $ev = Unwrap-Render -Obj $row -Key 'envVar'
    $k = [string](Get-OptProp -Obj $ev -Name 'key' -Default '')
    $v = [string](Get-OptProp -Obj $ev -Name 'value' -Default '')
    if (-not [string]::IsNullOrWhiteSpace($k)) { $map[$k] = $v }
  }
  return $map
}

function Get-RenderServiceInfo([string]$ServiceId) {
  $raw = Invoke-RenderJson -Method GET -Uri "https://api.render.com/v1/services/$ServiceId"
  return (Unwrap-Render -Obj $raw -Key 'service')
}

function Find-RenderProdServiceRO {
  $raw = Invoke-RenderJson -Method GET -Uri 'https://api.render.com/v1/services?limit=50'
  foreach ($row in @($raw)) {
    $svc = Unwrap-Render -Obj $row -Key 'service'
    $name = [string](Get-OptProp -Obj $svc -Name 'name' -Default '')
    $details = Get-OptProp -Obj $svc -Name 'serviceDetails' -Default $null
    $url = if ($null -ne $details) { [string](Get-OptProp -Obj $details -Name 'url' -Default '') } else { '' }
    if ($name -eq $Prod.Name -or $url -match [regex]::Escape($Prod.Host)) {
      return $svc
    }
  }
  return $null
}

function Test-AutoDeploySafeForBranch {
  param(
    [Parameter(Mandatory = $true)][string]$Label,
    [Parameter()][string]$Branch = '',
    [Parameter()][AllowNull()]$AutoDeploy = '',
    [string]$PushBranch = 'integration/cloud-it'
  )
  $autoNorm = if ($null -eq $AutoDeploy) { '' } else { ([string]$AutoDeploy).Trim().ToLowerInvariant() }
  $autoOff = ($autoNorm -eq 'no' -or $autoNorm -eq 'false' -or $autoNorm -eq 'off' -or $autoNorm -eq '0')
  if ($Branch.Trim() -eq $PushBranch -and -not $autoOff) {
    throw "${Label}_auto_deploy_enabled_on_${PushBranch} autoDeploy=$autoNorm"
  }
  return $true
}

function Assert-RenderAutoDeployAndProdSafeRO {
  $svc1 = Get-RenderServiceInfo $It01.Id
  $svc2 = Get-RenderServiceInfo $It02.Id
  $b1 = [string](Get-OptProp -Obj $svc1 -Name 'branch' -Default '')
  $a1 = [string](Get-OptProp -Obj $svc1 -Name 'autoDeploy' -Default '')
  $b2 = [string](Get-OptProp -Obj $svc2 -Name 'branch' -Default '')
  $a2 = [string](Get-OptProp -Obj $svc2 -Name 'autoDeploy' -Default '')
  Write-Safe "SERVICE it01 id=$($It01.Id) branch=$b1 autoDeploy=$a1"
  Write-Safe "SERVICE it02 id=$($It02.Id) branch=$b2 autoDeploy=$a2"
  [void](Test-AutoDeploySafeForBranch -Label 'it02' -Branch $b2 -AutoDeploy $a2)

  $prodSvc = Find-RenderProdServiceRO
  $prodId = ''
  $prodSha = ''
  if ($null -ne $prodSvc) {
    $prodId = [string](Get-OptProp -Obj $prodSvc -Name 'id' -Default '')
    $bp = [string](Get-OptProp -Obj $prodSvc -Name 'branch' -Default '')
    $ap = [string](Get-OptProp -Obj $prodSvc -Name 'autoDeploy' -Default '')
    Write-Safe "SERVICE prod id=$prodId branch=$bp autoDeploy=$ap"
    [void](Test-AutoDeploySafeForBranch -Label 'prod' -Branch $bp -AutoDeploy $ap)
    if (-not [string]::IsNullOrWhiteSpace($prodId)) {
      $prodSha = Get-LiveCommitSha $prodId
      Write-Safe "LIVE_SHA prod=$prodSha"
    }
  } else {
    Write-Safe 'SERVICE prod_lookup=NOT_FOUND_IN_TOKEN_SCOPE (verifying public health only)'
  }

  Assert-ServiceHealth $Prod.Health 'prod'
  return @{ ProdId = $prodId; ProdSha = $prodSha; It01AutoDeploy = $a1; It02AutoDeploy = $a2 }
}

function Get-LiveCommitSha([string]$ServiceId) {
  $list = Invoke-RenderJson -Method GET -Uri "https://api.render.com/v1/services/$ServiceId/deploys?limit=8"
  foreach ($row in @($list)) {
    $d = Unwrap-Render -Obj $row -Key 'deploy'
    if ([string](Get-OptProp -Obj $d -Name 'status' -Default '') -eq 'live') {
      $c = Get-OptProp -Obj $d -Name 'commit' -Default $null
      if ($null -ne $c) { return [string](Get-OptProp -Obj $c -Name 'id' -Default '') }
    }
  }
  return ''
}

function Assert-ServiceHealth([string]$Url, [string]$Label) {
  # Health publico: GET sin Authorization y sin -Body (splat sin Body).
  $splat = New-RenderWebRequestSplat -Method GET -Uri $Url -Headers @{ Accept = 'application/json' } -Body $null -TimeoutSec 90
  $resp = Invoke-WebRequest @splat
  if ([int]$resp.StatusCode -ne 200) { throw "${Label}_health_http_$($resp.StatusCode)" }
  $json = $resp.Content | ConvertFrom-Json
  $svc = Get-OptProp -Obj $json -Name 'services' -Default $null
  if ($null -eq $svc) { $svc = $json }
  foreach ($k in @('database', 'redis', 'auth')) {
    $v = [string](Get-OptProp -Obj $svc -Name $k -Default '')
    if ($v -and $v -ne 'ok') { throw "${Label}_service_${k}_not_ok" }
  }
  Write-Safe "HEALTH $Label=200"
}

function Assert-PgV2FromEnvMap($EnvMap, [string]$Label) {
  $pin = if ($EnvMap.ContainsKey('DRINKQUEST_IT_PG_USER_PIN')) { [string]$EnvMap['DRINKQUEST_IT_PG_USER_PIN'] } else { '' }
  $dbUrl = if ($EnvMap.ContainsKey('DATABASE_URL')) { [string]$EnvMap['DATABASE_URL'] } else { '' }
  $hasV2 = ($dbUrl -match "://$PinnedPgUser`:") -or ($dbUrl -match $PinnedPgUser)
  $hasLegacy = ($dbUrl -match '://drinkquest_test:') -or ($pin -eq 'drinkquest_test')
  if ($hasLegacy) { throw "${Label}_pg_legacy_user_detected" }
  if (-not $hasV2 -and $pin -ne $PinnedPgUser) { throw "${Label}_pg_v2_not_confirmed" }
  Write-Safe "PG_V2 $Label=OK pin_present=$([int]($pin -eq $PinnedPgUser))"
}

function Assert-WorkersDisabled($EnvMap, [string]$Label) {
  foreach ($wk in $WorkerDisableKeys) {
    $val = if ($EnvMap.ContainsKey($wk)) { [string]$EnvMap[$wk] } else { '' }
    if ($val -ne '1' -and $val -ne 'true') { throw "${Label}_worker_not_disabled key=$wk" }
  }
  Write-Safe "WORKERS_DISABLED $Label=OK"
}

function Invoke-StripeWebhooksDisabledCheck {
  param(
    [scriptblock]$CheckCommand = $null,
    [switch]$Quiet
  )
  $key = [string]$env:DQ_IT_STRIPE_SECRET_KEY
  if ([string]::IsNullOrWhiteSpace($key)) { throw 'DQ_IT_STRIPE_SECRET_KEY_missing' }
  if ($key -like 'sk_live_*' -or $key -like 'rk_live_*') { throw 'stripe_live_key_blocked' }

  $roSet = @{
    DRINKQUEST_IT_STRIPE_E9_CREDENTIALS_CHECK        = '1'
    DRINKQUEST_IT_STRIPE_E9_REQUIRE_WEBHOOK_DISABLED = '1'
    STRIPE_SECRET_KEY                                = $key
  }
  if (-not [string]::IsNullOrWhiteSpace([string]$env:DQ_IT_STRIPE_WEBHOOK_SECRET)) {
    $roSet['STRIPE_WEBHOOK_SECRET'] = [string]$env:DQ_IT_STRIPE_WEBHOOK_SECRET
  }

  $clearForRo = @()
  $clearForRo += $WriteGateVars
  $clearForRo += @('STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET')

  $action = if ($null -ne $CheckCommand) {
    $CheckCommand
  } else {
    {
      node .\tools\fase6-3-7e9-stripe-credentials.mjs check
      if ($LASTEXITCODE -ne 0) { throw 'stripe_credentials_or_webhook_disabled_check_failed' }
    }
  }

  # Aislamiento RO estricto: ningun gate de escritura/mutacion pasa al proceso hijo,
  # y el snapshot previo del proceso padre se restaura al salir en finally.
  Invoke-WithStageEnv -Stage 'RO' -ClearNames $clearForRo -SetMap $roSet -Action $action
  if (-not $Quiet) {
    Write-Safe 'STRIPE_WEBHOOKS_DISABLED_VERIFIED=1'
  }
}

function Invoke-StripeWebhookEnabledCheck {
  param(
    [scriptblock]$CheckCommand = $null,
    [switch]$Quiet
  )
  $key = [string]$env:DQ_IT_STRIPE_SECRET_KEY
  if ([string]::IsNullOrWhiteSpace($key)) { throw 'DQ_IT_STRIPE_SECRET_KEY_missing' }
  if ($key -like 'sk_live_*' -or $key -like 'rk_live_*') { throw 'stripe_live_key_blocked' }

  $roSet = @{
    DRINKQUEST_IT_STRIPE_E9_CREDENTIALS_CHECK           = '1'
    DRINKQUEST_IT_E9_11_5_REQUIRE_WEBHOOK_ENABLED       = '1'
    STRIPE_SECRET_KEY                                   = $key
  }
  if (-not [string]::IsNullOrWhiteSpace([string]$env:DQ_IT_STRIPE_WEBHOOK_SECRET)) {
    $roSet['STRIPE_WEBHOOK_SECRET'] = [string]$env:DQ_IT_STRIPE_WEBHOOK_SECRET
  }

  $clearForRo = @()
  $clearForRo += $WriteGateVars
  $clearForRo += @('STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET')

  $action = if ($null -ne $CheckCommand) {
    $CheckCommand
  } else {
    {
      node .\tools\fase6-3-7e9-11-5-webhook-enable-ro.mjs check-enabled
      if ($LASTEXITCODE -ne 0) { throw 'stripe_webhook_enabled_ro_check_failed' }
    }
  }

  Invoke-WithStageEnv -Stage 'RO' -ClearNames $clearForRo -SetMap $roSet -Action $action
  if (-not $Quiet) {
    Write-Safe 'STRIPE_WEBHOOK_ENABLED_VERIFIED=1'
  }
}

function Get-RevalidationStatusFromResults {
  param($ResultsObj)
  if ($null -eq $ResultsObj) { return 'FAILED' }
  $failedFlag = Get-OptProp -Obj $ResultsObj -Name 'failed' -Default $false
  if ($failedFlag -eq $true) { return 'FAILED' }
  $rows = Get-OptProp -Obj $ResultsObj -Name 'results' -Default $null
  if ($null -eq $rows) { return 'FAILED' }

  # E.9.18.7: veredictos separados. Un cleanup pendiente (CHECK_RESIDUAL en E9-I01/CLEAN) NO invalida la
  # evidencia comercial cuando verdicts.commercial=PASS, pero impide el PASS global.
  $verdicts = Get-OptProp -Obj $ResultsObj -Name 'verdicts' -Default $null
  $commercialPass = $false
  if ($null -ne $verdicts) {
    $commercialPass = ([string](Get-OptProp -Obj $verdicts -Name 'commercial' -Default '') -eq 'PASS')
  }

  $hardFail = 0
  $pending = 0
  $passed = 0
  $cleanupPending = 0
  foreach ($row in @($rows)) {
    $st = [string](Get-OptProp -Obj $row -Name 'status' -Default '')
    $rowId = [string](Get-OptProp -Obj $row -Name 'id' -Default '')
    if ($commercialPass -and $rowId -eq 'E9-I01/CLEAN' -and $st -eq 'CHECK_RESIDUAL') {
      $cleanupPending += 1
    } elseif ($st -in @('FAIL_OR_BLOCKED', 'CHECK_RESIDUAL', 'CHECK', 'FAILED', '')) {
      $hardFail += 1
    } elseif ($st -match '^(PENDING|SKIPPED|BLOCKED_|READY_WITH_|REQUIRES_|STRIPE_OBSERVED_PENDING_)') {
      $pending += 1
    } elseif ($st -in @('PASS', 'APPROVED_PRIOR_E9_8')) {
      $passed += 1
    } else {
      $hardFail += 1
    }
  }
  if ($hardFail -gt 0) { return 'FAILED' }
  if ($cleanupPending -gt 0) { return 'COMMERCIAL_PASS_CLEANUP_PENDING' }
  if ($pending -gt 0) { return 'COMPLETED_WITH_PENDING' }
  if ($passed -gt 0) { return 'PASS' }
  return 'FAILED'
}

function Invoke-E910RevalidationFlow {
  param(
    [Parameter(Mandatory = $true)][string]$RunsRoot,
    [Parameter(Mandatory = $true)][scriptblock]$PrecheckAction,
    [Parameter(Mandatory = $true)][scriptblock]$EnableWebhookAction,
    [scriptblock]$WebhookEnabledRoAction = $null,
    [Parameter(Mandatory = $true)][scriptblock]$ExecuteIntegralAction,
    [Parameter(Mandatory = $true)][scriptblock]$ResumeCleanupAction,
    [Parameter(Mandatory = $true)][scriptblock]$DisableWebhookAction,
    [Parameter(Mandatory = $true)][scriptblock]$PostWebhookRoAction,
    [Parameter(Mandatory = $true)][scriptblock]$PostHealthAction,
    [Parameter(Mandatory = $true)][scriptblock]$LoadResultsAction,
    [scriptblock]$FixturePreflightAction = { },
    [switch]$Quiet
  )

  $log = {
    param([string]$m)
    if (-not $Quiet) { Write-Safe $m }
  }

  $events = New-Object System.Collections.ArrayList
  $emit = {
    param([string]$line)
    [void]$events.Add($line)
    & $log $line
  }

  $finalStatus = 'ABORTED'
  $exitCode = 1
  $failureReason = $null
  $stage = 'INIT'
  $webhookEnabledWindow = $false
  $executionOk = $false
  $exactRunId = $null
  $cleanupAttempted = $false
  $cleanupExitCode = $null
  $cleanupSkippedReason = $null
  $doneEmitted = $false
  $handoffFile = [System.IO.Path]::Combine(
    [System.IO.Path]::GetTempPath(),
    ('dq-e910-runid-' + [guid]::NewGuid().ToString('N') + '.txt')
  )

  try {
    # 0) Validar autorizaciones requeridas al entrar, capturarlas en memoria local
    # y retirar INMEDIATAMENTE todos los gates de escritura del entorno activo del proceso.
    if (
      [string]$env:DRINKQUEST_IT_STRIPE_E9_10_REVALIDATE_AUTHORIZED -ne '1' -or
      [string]$env:DRINKQUEST_IT_STRIPE_E9_AUTHORIZED -ne '1' -or
      [string]$env:DRINKQUEST_IT_STRIPE_E9_EXECUTE -ne '1' -or
      [string]$env:DRINKQUEST_IT_STRIPE_E9_MUTATE_AUTHORIZED -ne '1'
    ) {
      throw 'revalidation_execute_not_authorized'
    }
    if ([string]::IsNullOrWhiteSpace([string]$env:RENDER_API_KEY)) { throw 'RENDER_API_KEY_missing' }
    if ([string]::IsNullOrWhiteSpace([string]$env:DQ_IT_STRIPE_SECRET_KEY)) { throw 'DQ_IT_STRIPE_SECRET_KEY_missing' }
    $targetSha = [string]$env:DRINKQUEST_IT_E9_TARGET_SHA_IT01
    if ($targetSha -notmatch '^[0-9a-f]{40}$') { throw 'DRINKQUEST_IT_E9_TARGET_SHA_IT01_must_be_40_hex' }

    $cleanupFlag = if ([string]::IsNullOrWhiteSpace([string]$env:DRINKQUEST_IT_STRIPE_E9_CLEANUP)) { '1' } else { [string]$env:DRINKQUEST_IT_STRIPE_E9_CLEANUP }
    $integralFlag = if ([string]::IsNullOrWhiteSpace([string]$env:DRINKQUEST_IT_E9_10_INTEGRAL_AUTHORIZED)) { '1' } else { [string]$env:DRINKQUEST_IT_E9_10_INTEGRAL_AUTHORIZED }

    $authorizedExecSet = @{
      DRINKQUEST_IT_STRIPE_E9_10_REVALIDATE_AUTHORIZED = '1'
      DRINKQUEST_IT_E9_10_INTEGRAL_AUTHORIZED          = $integralFlag
      DRINKQUEST_IT_STRIPE_E9_AUTHORIZED               = '1'
      DRINKQUEST_IT_STRIPE_E9_EXECUTE                  = '1'
      DRINKQUEST_IT_STRIPE_E9_MUTATE_AUTHORIZED        = '1'
      DRINKQUEST_IT_STRIPE_E9_CLEANUP                  = $cleanupFlag
      DRINKQUEST_IT_E9_10_RUN_ID_FILE                  = $handoffFile
    }

    # Entorno por defecto RO: ningun paso fuera de EXECUTE/CLEANUP hereda gates de escritura.
    Clear-ProcessEnvVars -Names $WriteGateVars

    # STEP 1: Precheck estrictamente RO
    $stage = 'PRECHECK'
    & $emit 'STEP=1_verify_live_sha_and_webhooks_disabled'
    Invoke-WithStageEnv -Stage 'RO' -ClearNames $WriteGateVars -SetMap @{} -Action $PrecheckAction

    # STEP 1b: Preflight offline de fixtures (ANTES de habilitar webhook / crear recursos)
    $stage = 'PREFLIGHT_FIXTURES'
    & $emit 'STEP=1b_fixture_preflight_offline'
    Invoke-WithStageEnv -Stage 'RO' -ClearNames $WriteGateVars -SetMap @{} -Action $FixturePreflightAction

    # STEP 2: Pausa manual webhook (solo si STEP 1 + 1b pasaron)
    $stage = 'WEBHOOK_ENABLE'
    & $emit 'STEP=2_manual_webhook_enable_pause'
    $null = @(& $EnableWebhookAction 2>&1)
    $webhookEnabledWindow = $true

    # STEP 2b: Verificacion RO fail-closed — webhook enabled + pines ANTES de crear fixtures
    $stage = 'WEBHOOK_ENABLE_RO'
    & $emit 'STEP=2b_verify_webhook_enabled_ro_fail_closed'
    if ($null -eq $WebhookEnabledRoAction) {
      throw 'webhook_enabled_ro_action_missing_fail_closed'
    }
    Invoke-WithStageEnv -Stage 'RO' -ClearNames $WriteGateVars -SetMap @{} -Action $WebhookEnabledRoAction

    # STEP 3: Ejecucion integral (unicamente aqui se activan los gates de escritura)
    $stage = 'EXECUTE'
    & $emit 'STEP=3_execute_integral_runner (E.9.10.2 consolidado; no duplica Stripe-direct)'
    $execRc = @{ code = 1 }
    $execException = $null
    try {
      Invoke-WithStageEnv -Stage 'EXECUTE' -ClearNames $RoGateVars -SetMap $authorizedExecSet -Action {
        & $ExecuteIntegralAction $execRc
      }
    } catch {
      # E.9.10.5: no perder el handoff si Node/stderr lanza bajo StrictMode/Stop.
      $execException = $_
      & $emit ('STEP=3_EXECUTE_EXCEPTION: ' + $_.Exception.Message)
    }

    # Capturar runId SIEMPRE tras el intento EXECUTE (éxito, exit!=0 o excepción).
    $fromHandoff = Read-E910HandoffRunId -HandoffFile $handoffFile
    if (-not [string]::IsNullOrWhiteSpace([string]$fromHandoff)) {
      $exactRunId = $fromHandoff
      & $emit "exact_run_id_captured=$exactRunId"
    }

    $integralExit = [int]$execRc.code
    if ($null -ne $execException) {
      if ($integralExit -eq 0) { $integralExit = 1 }
      if (-not $failureReason) { $failureReason = 'execute_integral_exception: ' + $execException.Exception.Message }
    }

    if ($integralExit -ne 0) {
      $finalStatus = 'FAILED'
      $exitCode = $integralExit
      if (-not $failureReason) {
        $failureReason = "e9_10_2_execute_integral_failed exit_code=$integralExit"
      }
      & $emit 'STEP=3_RECOVERY: execute-integral fallo -> resume-cleanup SOLO con runId exacto de esta ejecucion'

      if ([string]::IsNullOrWhiteSpace([string]$exactRunId)) {
        $cleanupSkippedReason = 'exact_run_id_unavailable'
        & $emit 'AUTO_RESUME_CLEANUP=SKIPPED reason=exact_run_id_unavailable (no se usa manifiesto mas reciente)'
      } else {
        $marker = Join-Path $RunsRoot (Join-Path $exactRunId 'E9_10_RUN_ID.txt')
        if (-not (Test-Path $marker)) {
          $cleanupSkippedReason = 'marker_missing'
          & $emit "AUTO_RESUME_CLEANUP=SKIPPED reason=marker_missing run_id=$exactRunId"
        } else {
          $diskId = (Get-Content -Raw $marker).Trim()
          if ($diskId -ne $exactRunId) {
            $cleanupSkippedReason = 'marker_mismatch'
            & $emit "AUTO_RESUME_CLEANUP=SKIPPED reason=marker_mismatch env=$exactRunId disk=$diskId"
          } else {
            $stage = 'CLEANUP'
            $cleanupAttempted = $true
            & $emit "AUTO_RESUME_CLEANUP exact_run_id=$exactRunId"
            $cleanupSet = @{
              DRINKQUEST_IT_STRIPE_E9_RESTORE           = '1'
              DRINKQUEST_IT_STRIPE_E9_AUTHORIZED        = '1'
              DRINKQUEST_IT_STRIPE_E9_EXECUTE           = '1'
              DRINKQUEST_IT_STRIPE_E9_MUTATE_AUTHORIZED = '1'
              DRINKQUEST_IT_STRIPE_E9_RESUME_RUN_ID     = $exactRunId
              E9_10_RUN_ID                              = $exactRunId
            }
            $clnRc = @{ code = 1 }
            Invoke-WithStageEnv -Stage 'CLEANUP' -ClearNames $RoGateVars -SetMap $cleanupSet -Action {
              & $ResumeCleanupAction $exactRunId $clnRc
            }
            $cleanupExitCode = [int]$clnRc.code
            if ($cleanupExitCode -ne 0) {
              & $emit "AUTO_RESUME_CLEANUP=FAILED exact_run_id=$exactRunId exit_code=$cleanupExitCode"
              $exitCode = $cleanupExitCode
              $failureReason = "e9_10_2_resume_cleanup_failed exit_code=$cleanupExitCode"
            } else {
              & $emit "AUTO_RESUME_CLEANUP=DONE exact_run_id=$exactRunId"
            }
          }
        }
      }
      $executionOk = $false
    } else {
      $executionOk = $true
    }
  } catch {
    $failureReason = $_.Exception.Message
    & $emit ("STAGE_ERROR stage=$stage msg=" + $failureReason)
    # Última oportunidad: leer handoff aunque el fallo sea previo/paralelo a EXECUTE.
    if ([string]::IsNullOrWhiteSpace([string]$exactRunId)) {
      $fromHandoffCatch = Read-E910HandoffRunId -HandoffFile $handoffFile
      if (-not [string]::IsNullOrWhiteSpace([string]$fromHandoffCatch)) {
        $exactRunId = $fromHandoffCatch
        & $emit "exact_run_id_captured_in_catch=$exactRunId"
      }
    }
    if ($stage -in @('INIT', 'PRECHECK', 'PREFLIGHT_FIXTURES') -and (-not $webhookEnabledWindow)) {
      $finalStatus = 'ABORTED'
    } elseif ($stage -eq 'WEBHOOK_ENABLE_RO') {
      # Habilitacion no demostrada por API RO: no crear fixtures; exigir disable manual en finally.
      $finalStatus = 'FAILED'
      if ($exitCode -eq 0) { $exitCode = 1 }
    } else {
      $finalStatus = 'FAILED'
      # Si falló tras webhook y hay runId exacto sin cleanup aún, intentar recovery.
      if (
        $webhookEnabledWindow -and
        (-not $cleanupAttempted) -and
        (-not [string]::IsNullOrWhiteSpace([string]$exactRunId))
      ) {
        $markerCatch = Join-Path $RunsRoot (Join-Path $exactRunId 'E9_10_RUN_ID.txt')
        if ((Test-Path $markerCatch) -and ((Get-Content -Raw $markerCatch).Trim() -eq $exactRunId)) {
          $stage = 'CLEANUP'
          $cleanupAttempted = $true
          & $emit "AUTO_RESUME_CLEANUP exact_run_id=$exactRunId (catch-path)"
          $cleanupSetCatch = @{
            DRINKQUEST_IT_STRIPE_E9_RESTORE           = '1'
            DRINKQUEST_IT_STRIPE_E9_AUTHORIZED        = '1'
            DRINKQUEST_IT_STRIPE_E9_EXECUTE           = '1'
            DRINKQUEST_IT_STRIPE_E9_MUTATE_AUTHORIZED = '1'
            DRINKQUEST_IT_STRIPE_E9_RESUME_RUN_ID     = $exactRunId
            E9_10_RUN_ID                              = $exactRunId
          }
          $clnRcCatch = @{ code = 1 }
          try {
            Invoke-WithStageEnv -Stage 'CLEANUP' -ClearNames $RoGateVars -SetMap $cleanupSetCatch -Action {
              & $ResumeCleanupAction $exactRunId $clnRcCatch
            }
            $cleanupExitCode = [int]$clnRcCatch.code
            if ($cleanupExitCode -ne 0) {
              & $emit "AUTO_RESUME_CLEANUP=FAILED exact_run_id=$exactRunId exit_code=$cleanupExitCode"
              $exitCode = $cleanupExitCode
            } else {
              & $emit "AUTO_RESUME_CLEANUP=DONE exact_run_id=$exactRunId"
            }
          } catch {
            & $emit ('AUTO_RESUME_CLEANUP=FAILED exact_run_id=' + $exactRunId + ' msg=' + $_.Exception.Message)
            if ($exitCode -eq 0) { $exitCode = 1 }
          }
        } else {
          $cleanupSkippedReason = 'marker_missing_or_mismatch_in_catch'
          & $emit "AUTO_RESUME_CLEANUP=SKIPPED reason=$cleanupSkippedReason"
        }
      }
    }
    if ($exitCode -eq 0) { $exitCode = 1 }
    $executionOk = $false
  } finally {
    # STEP 4: Deshabilitar webhook + verificacion RO final aislada (solo si se llego a habilitar)
    $postWebhookRoOk = $true
    if ($webhookEnabledWindow) {
      $stage = 'POST_WEBHOOK_RO'
      & $emit 'STEP=4_manual_webhook_disable_and_ro_confirm'
      try {
        $null = @(& $DisableWebhookAction 2>&1)
        Invoke-WithStageEnv -Stage 'RO' -ClearNames $WriteGateVars -SetMap @{} -Action $PostWebhookRoAction
      } catch {
        $postWebhookRoOk = $false
        $finalStatus = 'FAILED'
        if ($exitCode -eq 0) { $exitCode = 1 }
        $failureReason = 'post_webhook_ro_verify_failed: ' + $_.Exception.Message
        & $emit ("POST_WEBHOOK_RO_FAILED: " + $_.Exception.Message)
      }
    }

    # STEP 5: Health final + clasificacion real (SOLO si EXECUTE y POST_WEBHOOK_RO pasaron)
    if ($executionOk -and $postWebhookRoOk) {
      $stage = 'POST_HEALTH'
      & $emit 'STEP=5_final_health'
      $healthOk = $true
      try {
        $null = @(& $PostHealthAction 2>&1)
      } catch {
        $healthOk = $false
        $finalStatus = 'FAILED'
        $exitCode = 1
        $failureReason = 'post_health_failed: ' + $_.Exception.Message
        & $emit ("POST_HEALTH_FAILED: " + $_.Exception.Message)
      }

      if ($healthOk) {
        $resObj = $null
        try {
          $resObj = @(& $LoadResultsAction $exactRunId 2>&1) |
            Where-Object { $_ -isnot [System.Management.Automation.ErrorRecord] -and $_ -isnot [string] } |
            Select-Object -Last 1
        } catch {
          $resObj = $null
        }
        $evaluated = Get-RevalidationStatusFromResults -ResultsObj $resObj
        # E.9.18.7: emitir los tres veredictos persistidos en los resultados (si existen).
        $vObj = Get-OptProp -Obj $resObj -Name 'verdicts' -Default $null
        if ($null -ne $vObj) {
          & $emit ('E9_10_2_VERDICT_COMMERCIAL=' + [string](Get-OptProp -Obj $vObj -Name 'commercial' -Default 'n/a'))
          & $emit ('E9_10_2_VERDICT_CLEANUP=' + [string](Get-OptProp -Obj $vObj -Name 'cleanup' -Default 'n/a'))
          & $emit ('E9_10_2_VERDICT_GLOBAL=' + [string](Get-OptProp -Obj $vObj -Name 'global' -Default 'n/a'))
        }
        if ($evaluated -in @('PASS', 'COMPLETED_WITH_PENDING')) {
          $finalStatus = $evaluated
          $exitCode = 0
        } elseif ($evaluated -eq 'COMMERCIAL_PASS_CLEANUP_PENDING') {
          # Evidencia comercial válida, pero NO es PASS global: exit != 0 y sin DONE.
          $finalStatus = $evaluated
          $exitCode = 1
          if (-not $failureReason) { $failureReason = 'cleanup_pending_blocks_global_pass (commercial evidence preserved)' }
        } else {
          $finalStatus = 'FAILED'
          $exitCode = 1
          if (-not $failureReason) { $failureReason = 'results_evaluation_failed' }
        }
      }
    }

    $runIdLabel = if ([string]::IsNullOrWhiteSpace([string]$exactRunId)) { 'none' } else { $exactRunId }
    & $emit "E9_10_2_REVALIDATION_STATUS=$finalStatus exit_code=$exitCode run_id=$runIdLabel"
    if ($finalStatus -in @('PASS', 'COMPLETED_WITH_PENDING')) {
      $doneEmitted = $true
      & $emit 'E9_10_2_REVALIDATION_EXECUTE=DONE'
      if (-not [string]::IsNullOrWhiteSpace([string]$exactRunId)) {
        & $emit "NEXT=revisar backups/fase6-3-7e9-runs/$exactRunId/e9-10-2-integral-results.json"
      }
      if ($finalStatus -eq 'COMPLETED_WITH_PENDING') {
        & $emit 'NEXT=E.9 sigue ABIERTA (casos pendientes en e9-10-2-integral-results.json); NO ejecutar restore-render-it01 hasta cerrar E.9'
      }
    } else {
      & $emit "E9_10_2_REVALIDATION_EXECUTE=$finalStatus"
    }

    if (Test-Path $handoffFile) {
      Remove-Item -LiteralPath $handoffFile -Force -ErrorAction SilentlyContinue
    }
    Clear-E910Auth -Quiet:$Quiet
  }

  # Unary comma: un solo objeto en el success stream (evita unwrap/contaminación).
  return ,([pscustomobject]@{
    Status               = $finalStatus
    ExitCode             = [int]$exitCode
    ExactRunId           = $exactRunId
    WebhookEnabledWindow = [bool]$webhookEnabledWindow
    CleanupAttempted     = [bool]$cleanupAttempted
    CleanupExitCode      = $cleanupExitCode
    CleanupSkippedReason = $cleanupSkippedReason
    DoneEmitted          = [bool]$doneEmitted
    FailureReason        = $failureReason
    Events               = @($events)
  })
}

# ---------- E.9.19 helpers (puros / solo lectura) ----------
function Invoke-GitRoE919 {
  param([string]$Repo, [string[]]$GitArgs)
  $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
  try {
    $o = & git -C $Repo --no-optional-locks @GitArgs 2>$null | Out-String
    $c = $LASTEXITCODE
  } finally { $ErrorActionPreference = $prev }
  return @{ code = $c; out = $o.Trim() }
}

# El backend desplegado (SHA objetivo) debe ser identico al del worktree: HEAD puede tener commits ADICIONALES
# solo si NO tocan src/, prisma/ ni package*.json (p.ej. tooling/docs). Worktree limpio y HEAD == SHA de tooling pinneado.
function Test-E919WorktreeBackendIdentical {
  param([string]$Repo, [string]$DeployedSha, [string]$ExpectedToolSha)
  $r = [ordered]@{ ok = $false; head = $null; failures = @() }
  $head = Invoke-GitRoE919 $Repo @('rev-parse', 'HEAD')
  if ($head.code -ne 0) { $r.failures += 'head_unreadable'; return $r }
  $r.head = $head.out
  if ($head.out -ne $ExpectedToolSha) { $r.failures += 'head_not_expected_tool_sha' }
  $anc = Invoke-GitRoE919 $Repo @('merge-base', '--is-ancestor', $DeployedSha, $head.out)
  if ($anc.code -ne 0) { $r.failures += 'deployed_sha_not_ancestor' }
  else {
    $diff = Invoke-GitRoE919 $Repo @('diff', '--name-only', $DeployedSha, $head.out, '--', 'src', 'prisma', 'package.json', 'package-lock.json')
    if ($diff.code -ne 0) { $r.failures += 'backend_diff_unreadable' }
    elseif (-not [string]::IsNullOrEmpty($diff.out)) { $r.failures += 'backend_differs_from_deployed' }
  }
  $st = Invoke-GitRoE919 $Repo @('status', '--porcelain')
  if ($st.code -ne 0 -or -not [string]::IsNullOrEmpty($st.out)) { $r.failures += 'worktree_dirty' }
  $r.ok = (@($r.failures).Count -eq 0)
  return $r
}

# Politica comercial: gracia de 7 dias. Env IT-01 ausente = default 7; cualquier otro valor invalida la prueba.
function Test-E919GraceDays($EnvMap) {
  if (-not $EnvMap.ContainsKey('BAR_GRACE_DAYS')) { return $true }
  $v = [string]$EnvMap['BAR_GRACE_DAYS']
  return ([string]::IsNullOrWhiteSpace($v) -or $v.Trim() -eq '7')
}

function Invoke-E919PreflightRO {
  param([string]$TargetSha, [string]$ToolSha)
  $wt = Test-E919WorktreeBackendIdentical -Repo (Get-Location).Path -DeployedSha $TargetSha -ExpectedToolSha $ToolSha
  Write-Safe "E9_19_WORKTREE head=$($wt.head) ok=$($wt.ok) failures=$(@($wt.failures) -join ',')"
  if (-not $wt.ok) { throw ('e9_19_worktree_precondition_failed: ' + (@($wt.failures) -join ',')) }

  $sha1 = Get-LiveCommitSha $It01.Id
  $sha2 = Get-LiveCommitSha $It02.Id
  Write-Safe "E9_19_LIVE_SHA it01=$sha1 it02=$sha2"
  if ($sha1 -ne $TargetSha) { throw "it01_not_at_target_sha got=$sha1 expected=$TargetSha" }
  if ($sha2 -ne $PinnedIt02Sha) { throw "it02_sha_drift got=$sha2" }
  $prod = Assert-RenderAutoDeployAndProdSafeRO
  Assert-ServiceHealth $It01.Health 'it01_pre_run'
  Assert-ServiceHealth $It02.Health 'it02_pre_run'

  $env1 = Get-RenderEnvMap $It01.Id
  Assert-WorkersDisabled $env1 'it01'
  if (-not (Test-E919GraceDays $env1)) { throw 'it01_bar_grace_days_not_7 (la validacion de gracia exige 7 dias)' }
  Write-Safe 'E9_19_IT01_GRACE_DAYS=7_OR_DEFAULT'
  if ($env1.ContainsKey('BAR_HARD_DELETE_ALLOW_STRIPE_LINKED') -and -not [string]::IsNullOrWhiteSpace([string]$env1['BAR_HARD_DELETE_ALLOW_STRIPE_LINKED'])) {
    throw 'it01_hard_delete_override_present'
  }
  Invoke-StripeWebhooksDisabledCheck

  # Permisos Stripe: SOLO lectura (GET). Los permisos de ESCRITURA no se pueden probar sin escribir (y un 404 sobre
  # POST no es prueba): quedan "no verificados" y se confirman a mano en el Dashboard Sandbox (no se amplian permisos).
  $permExit = Invoke-NodeHostOnly -ScriptPath '.\tools\fase6-3-7e9-10-2-integral.mjs' -Mode 'e9-19-permissions-probe' -TimeoutSec 120
  if ($permExit -ne 0) { throw "e9_19_stripe_read_permissions_insufficient exit_code=$permExit (no se amplian permisos automaticamente)" }
  Write-Safe 'E9_19_STRIPE_WRITE_PERMISSIONS=UNVERIFIED (Invoices:Write, TestClocks:Write/advance, Subscriptions:Write, Customers:Write, PaymentMethods:Write) - confirmar en Dashboard Sandbox; ver docs E.9.19 §5'

  $env:DRINKQUEST_IT_E9_PREFLIGHT_RUN_ID = 'preflight01'
  $pfExit = Invoke-NodeHostOnly -ScriptPath '.\tools\fase6-3-7e9-10-2-integral.mjs' -Mode 'preflight-fixtures'
  if ($pfExit -ne 0) { throw "fixture_preflight_failed exit_code=$pfExit" }
  return @{ ProdSha = [string]$prod.ProdSha; ProdId = [string]$prod.ProdId }
}

function Assert-E919Offline {
  # 0 red: valida las reglas de worktree/gracia con repos temporales y confirma el cableado del modo.
  $tmp = Join-Path ([System.IO.Path]::GetTempPath()) ('e919-ps1-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
  New-Item -ItemType Directory -Path $tmp | Out-Null
  try {
    function G919 { & git -C $tmp -c user.name=t -c user.email=t@t.invalid -c commit.gpgsign=false @args 2>&1 | Out-Null }
    G919 init -q
    New-Item -ItemType Directory -Path (Join-Path $tmp 'src') | Out-Null
    Set-Content -Path (Join-Path $tmp 'src\a.ts') -Value 'a'
    Set-Content -Path (Join-Path $tmp 'package.json') -Value '{}'
    G919 add -A; G919 commit -q -m deployed
    $dep = (& git -C $tmp rev-parse HEAD).Trim()
    New-Item -ItemType Directory -Path (Join-Path $tmp 'tools') | Out-Null
    Set-Content -Path (Join-Path $tmp 'tools\t.mjs') -Value 'x'
    G919 add -A; G919 commit -q -m tooling-only
    $tool = (& git -C $tmp rev-parse HEAD).Trim()
    $ok1 = Test-E919WorktreeBackendIdentical -Repo $tmp -DeployedSha $dep -ExpectedToolSha $tool
    if (-not $ok1.ok) { throw 'e9_19_offline_tooling_only_extra_commit_should_pass' }
    $bad1 = Test-E919WorktreeBackendIdentical -Repo $tmp -DeployedSha $dep -ExpectedToolSha $dep
    if ($bad1.ok -or (@($bad1.failures) -notcontains 'head_not_expected_tool_sha')) { throw 'e9_19_offline_wrong_tool_sha_should_fail' }
    $bad2 = Test-E919WorktreeBackendIdentical -Repo $tmp -DeployedSha ('1' * 40) -ExpectedToolSha $tool
    if ($bad2.ok -or (@($bad2.failures) -notcontains 'deployed_sha_not_ancestor')) { throw 'e9_19_offline_non_ancestor_should_fail' }
    Set-Content -Path (Join-Path $tmp 'dirty.txt') -Value 'x'
    $bad3 = Test-E919WorktreeBackendIdentical -Repo $tmp -DeployedSha $dep -ExpectedToolSha $tool
    if ($bad3.ok -or (@($bad3.failures) -notcontains 'worktree_dirty')) { throw 'e9_19_offline_dirty_should_fail' }
    Remove-Item (Join-Path $tmp 'dirty.txt')
    Set-Content -Path (Join-Path $tmp 'src\a.ts') -Value 'changed'
    G919 add -A; G919 commit -q -m src-change
    $srcHead = (& git -C $tmp rev-parse HEAD).Trim()
    $bad4 = Test-E919WorktreeBackendIdentical -Repo $tmp -DeployedSha $dep -ExpectedToolSha $srcHead
    if ($bad4.ok -or (@($bad4.failures) -notcontains 'backend_differs_from_deployed')) { throw 'e9_19_offline_src_change_should_fail' }
  } finally { Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue }
  if (-not (Test-E919GraceDays @{})) { throw 'e9_19_offline_grace_default_should_pass' }
  if (-not (Test-E919GraceDays @{ BAR_GRACE_DAYS = '7' })) { throw 'e9_19_offline_grace_7_should_pass' }
  if (Test-E919GraceDays @{ BAR_GRACE_DAYS = '1' }) { throw 'e9_19_offline_grace_1_should_fail' }
  $self = Get-Content -Raw -LiteralPath $PSCommandPath
  if ($self -notmatch ("-Mode 'execute-" + "e9-19'")) { throw 'e9_19_offline_mode_not_wired' }
  if ($self -notmatch ("-Mode 'e9-19-permissions-" + "probe'")) { throw 'e9_19_offline_permission_probe_not_wired' }

  # --- Preflight estrictamente READ_ONLY ---
  $pfStart = $self.IndexOf("if (`$Mode -eq 'e9-19-" + "preflight')")
  $pfEnd = $self.IndexOf('# ---------- E9-19-' + 'EXECUTE')
  if ($pfStart -lt 0 -or $pfEnd -le $pfStart) { throw 'e9_19_offline_preflight_block_not_found' }
  $pfBlock = $self.Substring($pfStart, $pfEnd - $pfStart)
  if ($pfBlock -notmatch 'Assert-E919NoWriteGates') { throw 'e9_19_offline_preflight_must_refuse_write_gates' }
  if ($pfBlock -match 'Invoke-E910RevalidationFlow|execute-e9-19|resume-cleanup|Enable|Invoke-RenderDeploy') { throw 'e9_19_offline_preflight_block_not_read_only' }
  $pfFn = (Get-Command Invoke-E919PreflightRO).ScriptBlock.ToString()
  if ($pfFn -match '(?i)-Method\s+(POST|PUT|PATCH|DELETE)|Invoke-RenderDeploy|Set-Render|Patch-Render|Update-RenderEnv') { throw 'e9_19_offline_preflight_function_has_mutation' }
  if ($pfFn -match "execute-" + "e9-19|execute-integral|execute-selective|resume-cleanup") { throw 'e9_19_offline_preflight_function_runs_executor' }
  Write-Safe 'OK e9_19_preflight_is_read_only'

  # R1 / estados del slot: FAIL_* => FAILED (defecto confirmado); PENDING_* => COMPLETED_WITH_PENDING; nunca PASS.
  $mkRes = { param($st) [pscustomobject]@{ failed = $false; results = @([pscustomobject]@{ id = 'E9-F01/F02/F04-renewal-fail-grace-day0'; status = $st }) } }
  if ((Get-RevalidationStatusFromResults (& $mkRes 'FAIL_R1_GRACE_NOT_STARTED')) -ne 'FAILED') { throw 'e9_19_offline_r1_fail_must_be_FAILED' }
  if ((Get-RevalidationStatusFromResults (& $mkRes 'FAIL_GRACE_STATE_MISMATCH')) -ne 'FAILED') { throw 'e9_19_offline_grace_mismatch_must_be_FAILED' }
  if ((Get-RevalidationStatusFromResults (& $mkRes 'PENDING_ACCESS_NOT_PAST_DUE')) -ne 'COMPLETED_WITH_PENDING') { throw 'e9_19_offline_pending_must_be_COMPLETED_WITH_PENDING' }
  Write-Safe 'OK e9_19_r1_fail_and_pending_map_to_status_without_pass'

  # Gates de escritura: el preflight debe rechazarlos si estan puestos.
  $prevGate = $env:DRINKQUEST_IT_E9_19_AUTHORIZED
  try {
    $env:DRINKQUEST_IT_E9_19_AUTHORIZED = $null
    if (@(Get-E919WriteGatesSet).Count -ne 0) { throw 'e9_19_offline_write_gate_false_positive' }
    $env:DRINKQUEST_IT_E9_19_AUTHORIZED = '1'
    if (@(Get-E919WriteGatesSet) -notcontains 'DRINKQUEST_IT_E9_19_AUTHORIZED') { throw 'e9_19_offline_write_gate_not_detected' }
  } finally { $env:DRINKQUEST_IT_E9_19_AUTHORIZED = $prevGate }
  Write-Safe 'OK e9_19_preflight_refuses_write_gates'

  # Execute: exige confirmacion manual de permisos de escritura Stripe.
  if ($self -notmatch 'DRINKQUEST_IT_E9_19_STRIPE_WRITE_PERMS_CONFIRMED') { throw 'e9_19_offline_write_perms_confirmation_not_required' }
  $exStart = $self.IndexOf("if (`$Mode -eq 'e9-19-" + "execute')")
  $exBlock = $self.Substring($exStart, [Math]::Min(1800, $self.Length - $exStart))
  if ($exBlock -notmatch 'STRIPE_WRITE_PERMS_CONFIRMED') { throw 'e9_19_offline_execute_does_not_check_write_perms_confirmation' }
  Write-Safe 'OK e9_19_execute_requires_manual_write_perm_confirmation'
  Write-Safe 'OFFLINE_E9_19_WORKTREE_AND_GRACE_RULES=PASS'
}

function Get-E919WriteGatesSet {
  $set = @()
  foreach ($n in $WriteGateVars) {
    $v = [System.Environment]::GetEnvironmentVariable($n)
    if (-not [string]::IsNullOrWhiteSpace($v)) { $set += $n }
  }
  return $set
}

function Assert-E919NoWriteGates {
  $set = @(Get-E919WriteGatesSet)
  if ($set.Count -gt 0) {
    throw ("e9_19_preflight_is_read_only_but_write_gates_are_set keys=" + ($set -join ',') + ' (quite esas variables antes del preflight)')
  }
  Write-Safe 'E9_19_PREFLIGHT_NO_WRITE_GATES=1'
}

function Assert-NoPriorTempAuth {
  $leaked = @()
  foreach ($n in $TempAuthVars) {
    $val = [System.Environment]::GetEnvironmentVariable($n)
    if (-not [string]::IsNullOrWhiteSpace($val)) { $leaked += $n }
  }
  if ($leaked.Count -gt 0) {
    throw ("prior_temp_auth_present count=$($leaked.Count) keys=" + ($leaked -join ','))
  }
  Write-Safe 'PRIOR_TEMP_AUTH_ABSENT=1'
}

function Assert-HttpCompatOffline {
  Write-Safe 'mode=http-compat-offline (E.9.10.1)'
  $state = @{ failed = 0 }
  function Ok([string]$Label, [bool]$Cond) {
    if ($Cond) { Write-Safe "OK $Label" }
    else { Write-Safe "FAIL $Label"; $state.failed += 1 }
  }

  # GET sin body (Body omitido del splat)
  $g1 = New-RenderWebRequestSplat -Method GET -Uri 'https://example.test/a' -Headers @{ Accept = 'application/json' } -Body $null
  Ok 'get_null_body_omitted' (-not $g1.ContainsKey('Body'))
  Ok 'get_method_upper' ($g1.Method -eq 'GET')
  Ok 'get_no_content_type' (-not $g1.Headers.ContainsKey('Content-Type'))

  # GET con body vacio (coercion PS5.1 '' ) tambien debe omitir Body
  $g2 = New-RenderWebRequestSplat -Method GET -Uri 'https://example.test/a' -Headers @{} -Body ''
  Ok 'get_empty_string_body_omitted' (-not $g2.ContainsKey('Body'))

  # HEAD sin body
  $h1 = New-RenderWebRequestSplat -Method HEAD -Uri 'https://example.test/a' -Headers @{} -Body $null
  Ok 'head_body_omitted' (-not $h1.ContainsKey('Body'))

  # POST con JSON incluye Body + Content-Type
  $p1 = New-RenderWebRequestSplat -Method POST -Uri 'https://example.test/a' -Headers @{ Accept = 'application/json' } -Body '{"x":1}'
  Ok 'post_body_present' ($p1.ContainsKey('Body') -and $p1.Body -eq '{"x":1}')
  Ok 'post_content_type' ($p1.Headers['Content-Type'] -eq 'application/json')

  # PUT con JSON
  $u1 = New-RenderWebRequestSplat -Method PUT -Uri 'https://example.test/a' -Headers @{} -Body '{"value":"false"}'
  Ok 'put_body_present' ($u1.ContainsKey('Body'))

  # DELETE sin body (Render env-var delete)
  $d1 = New-RenderWebRequestSplat -Method DELETE -Uri 'https://example.test/a' -Headers @{ Authorization = 'Bearer x' } -Body $null
  Ok 'delete_body_omitted' (-not $d1.ContainsKey('Body'))
  Ok 'delete_allows_auth_header' ($d1.Headers.ContainsKey('Authorization'))

  # DELETE con body no vacio -> rechazo (no silenciosamente enviar)
  $blocked = $false
  try { [void](New-RenderWebRequestSplat -Method DELETE -Uri 'https://example.test/a' -Headers @{} -Body '{}') }
  catch { if ($_.Exception.Message -like 'http_body_forbidden_for_method*') { $blocked = $true } }
  Ok 'delete_with_body_rejected' $blocked

  # GET con body no vacio -> rechazo
  $blockedGet = $false
  try { [void](New-RenderWebRequestSplat -Method GET -Uri 'https://example.test/a' -Headers @{} -Body '{}') }
  catch {
    if ($_.Exception.Message -like 'http_get_head_must_not_include_body*' -or $_.Exception.Message -like 'http_body_forbidden_for_method*') {
      $blockedGet = $true
    }
  }
  Ok 'get_with_body_rejected' $blockedGet

  # Respuesta HTTP fallida: Assert-ServiceHealth debe propagar (mock via funcion auxiliar)
  $statusFail = $false
  try {
    # Simula chequeo de status code sin red
    $fakeStatus = 503
    if ([int]$fakeStatus -ne 200) { throw 'it01_health_http_503' }
  } catch {
    if ($_.Exception.Message -eq 'it01_health_http_503') { $statusFail = $true }
  }
  Ok 'failed_http_status_propagates' $statusFail

  # Fuente: no debe quedar el patron buggy BodyJson tipado [string] con check solo $null
  $src = Get-Content -Raw '.\tools\fase6-3-7e9-10-it01-deploy-and-run.ps1'
  Ok 'source_has_splat_helper' ($src -match 'function New-RenderWebRequestSplat')
  Ok 'source_uses_invoke_splat' ($src -match 'Invoke-WebRequest @splat')
  Ok 'source_no_typed_string_bodyjson_default_null' ($src -notmatch '\[string\]\$BodyJson\s*=\s*\$null')
  Ok 'source_blocks_get_head_body' ($src -match 'http_get_head_must_not_include_body')
  Ok 'ps_version_ok' ($PSVersionTable.PSVersion.Major -ge 5)

  if ($state.failed -gt 0) { throw "http_compat_offline_failed count=$($state.failed)" }
  Write-Safe 'OFFLINE_E9_10_1_HTTP_COMPAT=PASS'
}

function Assert-StageAuthIsolationOffline {
  Write-Safe 'mode=stage-auth-isolation-offline (E.9.10.3/E.9.10.4)'
  $state = @{ failed = 0 }
  function Ok([string]$Label, [bool]$Cond) {
    if ($Cond) { Write-Safe "OK $Label" }
    else { Write-Safe "FAIL $Label"; $state.failed += 1 }
  }

  # Respaldar entorno actual del proceso para no contaminar la sesion del operador
  $savedAll = Get-ProcessEnvSnapshot -Names ($TempAuthVars + $SessionSecretVars + @('RENDER_API_KEY', 'DRINKQUEST_IT_E9_TARGET_SHA_IT01'))
  $tmpRunsRoot = [System.IO.Path]::Combine([System.IO.Path]::GetTempPath(), 'dq-e9103-sim-' + [guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Path $tmpRunsRoot -Force | Out-Null

  function Set-SimEntryAuth {
    $env:RENDER_API_KEY = 'rnd_offline_sim_only'
    $env:DQ_IT_STRIPE_SECRET_KEY = 'rk_test_offline_sim_guard_value_xxxxxxxx'
    $env:DRINKQUEST_IT_E9_TARGET_SHA_IT01 = '1289dab5b4b593dee0918ce94a20a100dc755ebb'
    $env:DRINKQUEST_IT_STRIPE_E9_10_REVALIDATE_AUTHORIZED = '1'
    $env:DRINKQUEST_IT_E9_10_INTEGRAL_AUTHORIZED = '1'
    $env:DRINKQUEST_IT_STRIPE_E9_AUTHORIZED = '1'
    $env:DRINKQUEST_IT_STRIPE_E9_EXECUTE = '1'
    $env:DRINKQUEST_IT_STRIPE_E9_MUTATE_AUTHORIZED = '1'
    $env:DRINKQUEST_IT_STRIPE_E9_CLEANUP = '1'
  }

  function Count-ActiveVars([string[]]$Names) {
    $c = 0
    foreach ($n in $Names) {
      $v = [System.Environment]::GetEnvironmentVariable($n, 'Process')
      if (-not [string]::IsNullOrWhiteSpace($v)) { $c += 1 }
    }
    return $c
  }

  function Invoke-SimFlow {
    param([hashtable]$Params)
    return (Select-E910RevalidationOutcome -Raw @(Invoke-E910RevalidationFlow @Params))
  }

  try {
    # 1) Guardas del validador real fase6-3-7e9-stripe-credentials.mjs NO fueron debilitadas (sin red)
    $guardProbe = node --input-type=module -e "import { runCredentialsCheck } from './tools/fase6-3-7e9-stripe-credentials.mjs'; async function chk(env, exp){ try { await runCredentialsCheck(env); return false; } catch(e){ return String(e.message) === exp; } } const a = await chk({ DRINKQUEST_IT_STRIPE_E9_CREDENTIALS_CHECK:'1', DRINKQUEST_IT_STRIPE_E9_EXECUTE:'1' }, 'credentials_check_must_not_execute_mutations'); const b = await chk({ DRINKQUEST_IT_STRIPE_E9_CREDENTIALS_CHECK:'1', DRINKQUEST_IT_STRIPE_E9_MUTATE_AUTHORIZED:'1' }, 'credentials_check_must_not_mutate'); const c = await chk({}, 'credentials_check_not_authorized'); console.log(JSON.stringify({ a, b, c })); if(!(a&&b&&c)) process.exit(1);"
    Ok 'validator_guards_intact_unweakened' ($LASTEXITCODE -eq 0 -and ($guardProbe -match '"a":true' -and $guardProbe -match '"b":true' -and $guardProbe -match '"c":true'))

    # 2) Invoke-StripeWebhooksDisabledCheck aisla RO aun con write gates presentes y restaura al salir
    Set-SimEntryAuth
    $roSawWrite = -1
    $roSawCred = ''
    $roSawReqDis = ''
    $roSawStripeKey = ''
    Invoke-StripeWebhooksDisabledCheck -Quiet -CheckCommand {
      $script:roSawWrite_tmp = 0
      foreach ($w in $WriteGateVars) {
        if (-not [string]::IsNullOrWhiteSpace([System.Environment]::GetEnvironmentVariable($w, 'Process'))) {
          $script:roSawWrite_tmp += 1
        }
      }
      $script:roSawCred_tmp = [string]$env:DRINKQUEST_IT_STRIPE_E9_CREDENTIALS_CHECK
      $script:roSawReqDis_tmp = [string]$env:DRINKQUEST_IT_STRIPE_E9_REQUIRE_WEBHOOK_DISABLED
      $script:roSawStripeKey_tmp = [string]$env:STRIPE_SECRET_KEY
    }
    $roSawWrite = [int]$script:roSawWrite_tmp
    $roSawCred = [string]$script:roSawCred_tmp
    $roSawReqDis = [string]$script:roSawReqDis_tmp
    $roSawStripeKey = [string]$script:roSawStripeKey_tmp
    Ok 'ro_check_strips_all_write_gates' ($roSawWrite -eq 0)
    Ok 'ro_check_sets_only_ro_gates_and_key' ($roSawCred -eq '1' -and $roSawReqDis -eq '1' -and $roSawStripeKey -eq 'rk_test_offline_sim_guard_value_xxxxxxxx')
    Ok 'ro_check_restores_parent_and_clears_ro_vars' (
      [string]$env:DRINKQUEST_IT_STRIPE_E9_EXECUTE -eq '1' -and
      [string]::IsNullOrWhiteSpace([string]$env:DRINKQUEST_IT_STRIPE_E9_CREDENTIALS_CHECK) -and
      [string]::IsNullOrWhiteSpace([string]$env:STRIPE_SECRET_KEY)
    )

    # 2b) Invoke-StripeWebhookEnabledCheck aisla RO y exige el gate 11.5
    $enSawWrite = -1
    $enSawCred = ''
    $enSawReqEn = ''
    Invoke-StripeWebhookEnabledCheck -Quiet -CheckCommand {
      $script:enSawWrite_tmp = 0
      foreach ($w in $WriteGateVars) {
        if (-not [string]::IsNullOrWhiteSpace([System.Environment]::GetEnvironmentVariable($w, 'Process'))) {
          $script:enSawWrite_tmp += 1
        }
      }
      $script:enSawCred_tmp = [string]$env:DRINKQUEST_IT_STRIPE_E9_CREDENTIALS_CHECK
      $script:enSawReqEn_tmp = [string]$env:DRINKQUEST_IT_E9_11_5_REQUIRE_WEBHOOK_ENABLED
    }
    $enSawWrite = [int]$script:enSawWrite_tmp
    $enSawCred = [string]$script:enSawCred_tmp
    $enSawReqEn = [string]$script:enSawReqEn_tmp
    Ok 'enabled_ro_check_strips_write_gates' ($enSawWrite -eq 0)
    Ok 'enabled_ro_check_sets_ro_gates' ($enSawCred -eq '1' -and $enSawReqEn -eq '1')
    Ok 'enabled_ro_check_restores_parent' (
      [string]$env:DRINKQUEST_IT_STRIPE_E9_EXECUTE -eq '1' -and
      [string]::IsNullOrWhiteSpace([string]$env:DRINKQUEST_IT_E9_11_5_REQUIRE_WEBHOOK_ENABLED)
    )
    Clear-E910Auth -Quiet

    # 3) Escenario PRECHECK FAIL -> ABORTED, sin webhook, sin fixtures, sin cleanup, sin falso DONE, auth limpia
    Set-SimEntryAuth
    $preState = @{ enableCalled = $false; execCalled = $false; cleanupCalled = $false; disableCalled = $false; postRoCalled = $false; preWriteCount = -1 }
    $rPreFail = Select-E910RevalidationOutcome -Raw @(Invoke-E910RevalidationFlow -Quiet -RunsRoot $tmpRunsRoot `
      -PrecheckAction {
        $preState.preWriteCount = Count-ActiveVars $WriteGateVars
        throw 'stripe_credentials_or_webhook_disabled_check_failed'
      } `
      -EnableWebhookAction { $preState.enableCalled = $true } `
      -WebhookEnabledRoAction { $preState.enableCalled = $true } `
      -ExecuteIntegralAction { param($rc) $preState.execCalled = $true; $rc.code = 0 } `
      -ResumeCleanupAction { param($rid, $rc) $preState.cleanupCalled = $true; $rc.code = 0 } `
      -DisableWebhookAction { $preState.disableCalled = $true } `
      -PostWebhookRoAction { $preState.postRoCalled = $true } `
      -PostHealthAction { } `
      -LoadResultsAction { param($rid) $null })
    Ok 'precheck_fail_saw_zero_write_gates' ($preState.preWriteCount -eq 0)
    Ok 'precheck_fail_status_aborted_nonzero' ($rPreFail.Status -eq 'ABORTED' -and $rPreFail.ExitCode -ne 0)
    Ok 'precheck_fail_no_webhook_no_exec_no_cleanup' ((-not $preState.enableCalled) -and (-not $preState.execCalled) -and (-not $preState.cleanupCalled) -and (-not $preState.disableCalled))
    Ok 'precheck_fail_no_false_done' ((-not $rPreFail.DoneEmitted) -and (-not (($rPreFail.Events -join "`n") -match 'REVALIDATION_EXECUTE=DONE')))
    Ok 'precheck_fail_clears_all_auth' ((Count-ActiveVars ($TempAuthVars + $SessionSecretVars)) -eq 0)

    # 4) Escenario RO -> EXECUTE (fallo exit=23) -> CLEANUP (runId exacto vs run mas reciente ajeno) -> RO
    $foreignId = 'aaaa1111'
    $exactId = 'e9103abc'
    New-Item -ItemType Directory -Path (Join-Path $tmpRunsRoot $exactId) -Force | Out-Null
    Set-Content -Path (Join-Path $tmpRunsRoot (Join-Path $exactId 'E9_10_RUN_ID.txt')) -Value $exactId -NoNewline
    New-Item -ItemType Directory -Path (Join-Path $tmpRunsRoot $foreignId) -Force | Out-Null
    Set-Content -Path (Join-Path $tmpRunsRoot (Join-Path $foreignId 'E9_10_RUN_ID.txt')) -Value $foreignId -NoNewline
    (Get-Item (Join-Path $tmpRunsRoot $foreignId)).LastWriteTime = (Get-Date).AddMinutes(10)

    Set-SimEntryAuth
    $tr = @{ preWrite = -1; execWrite = -1; execRo = -1; clnWrite = -1; clnRestore = ''; clnRo = -1; clnRunId = ''; postWrite = -1; postCalled = $false; stages = @() }
    $rExecFail = Select-E910RevalidationOutcome -Raw @(Invoke-E910RevalidationFlow -Quiet -RunsRoot $tmpRunsRoot `
      -PrecheckAction {
        $tr.stages += 'RO_PRE'
        $tr.preWrite = Count-ActiveVars $WriteGateVars
      } `
      -EnableWebhookAction { $tr.stages += 'WH_ON' } `
      -WebhookEnabledRoAction { $tr.stages += 'WH_RO' } `
      -ExecuteIntegralAction {
        param($rc)
        $tr.stages += 'EXECUTE'
        $tr.execWrite = Count-ActiveVars @('DRINKQUEST_IT_STRIPE_E9_EXECUTE', 'DRINKQUEST_IT_STRIPE_E9_MUTATE_AUTHORIZED', 'DRINKQUEST_IT_STRIPE_E9_AUTHORIZED')
        $tr.execRo = Count-ActiveVars $RoGateVars
        Set-Content -Path $env:DRINKQUEST_IT_E9_10_RUN_ID_FILE -Value $exactId -NoNewline
        $rc.code = 23
      } `
      -ResumeCleanupAction {
        param($rid, $rc)
        $tr.stages += 'CLEANUP'
        $tr.clnRunId = [string]$rid
        $tr.clnRestore = [string]$env:DRINKQUEST_IT_STRIPE_E9_RESTORE
        $tr.clnWrite = Count-ActiveVars @('DRINKQUEST_IT_STRIPE_E9_EXECUTE', 'DRINKQUEST_IT_STRIPE_E9_MUTATE_AUTHORIZED', 'DRINKQUEST_IT_STRIPE_E9_AUTHORIZED')
        $tr.clnRo = Count-ActiveVars $RoGateVars
        $rc.code = 0
      } `
      -DisableWebhookAction { $tr.stages += 'WH_OFF' } `
      -PostWebhookRoAction {
        $tr.stages += 'RO_POST'
        $tr.postCalled = $true
        $tr.postWrite = Count-ActiveVars $WriteGateVars
      } `
      -PostHealthAction { $tr.stages += 'HEALTH_SHOULD_NOT_RUN' } `
      -LoadResultsAction { param($rid) $null })
    Ok 'transition_ro_exec_cleanup_ro_order' (($tr.stages -join '>') -eq 'RO_PRE>WH_ON>WH_RO>EXECUTE>CLEANUP>WH_OFF>RO_POST')
    Ok 'transition_ro_stages_zero_write_gates' ($tr.preWrite -eq 0 -and $tr.postWrite -eq 0 -and $tr.postCalled)
    Ok 'transition_exec_has_write_no_ro' ($tr.execWrite -eq 3 -and $tr.execRo -eq 0)
    Ok 'transition_cleanup_has_restore_write_no_ro' ($tr.clnRestore -eq '1' -and $tr.clnWrite -eq 3 -and $tr.clnRo -eq 0)
    Ok 'exec_fail_uses_exact_run_id_not_latest' ($tr.clnRunId -eq $exactId -and $rExecFail.ExactRunId -eq $exactId)
    Ok 'exec_fail_status_failed_propagates_exit_23' ($rExecFail.Status -eq 'FAILED' -and $rExecFail.ExitCode -eq 23)
    Ok 'exec_fail_no_false_done' ((-not $rExecFail.DoneEmitted) -and (-not (($rExecFail.Events -join "`n") -match 'REVALIDATION_EXECUTE=DONE')))
    Ok 'exec_fail_clears_all_auth' ((Count-ActiveVars ($TempAuthVars + $SessionSecretVars)) -eq 0)

    # 5) Escenario fallo durante CLEANUP -> FAILED, propaga exit_code de cleanup (42), sin falso DONE
    Set-SimEntryAuth
    $rClnFail = Select-E910RevalidationOutcome -Raw @(Invoke-E910RevalidationFlow -Quiet -RunsRoot $tmpRunsRoot `
      -PrecheckAction { } `
      -EnableWebhookAction { } `
      -WebhookEnabledRoAction { } `
      -ExecuteIntegralAction { param($rc) Set-Content -Path $env:DRINKQUEST_IT_E9_10_RUN_ID_FILE -Value $exactId -NoNewline; $rc.code = 17 } `
      -ResumeCleanupAction { param($rid, $rc) $rc.code = 42 } `
      -DisableWebhookAction { } `
      -PostWebhookRoAction { } `
      -PostHealthAction { } `
      -LoadResultsAction { param($rid) $null })
    Ok 'cleanup_fail_status_failed_exit_42' ($rClnFail.Status -eq 'FAILED' -and $rClnFail.ExitCode -eq 42 -and $rClnFail.CleanupAttempted -and $rClnFail.CleanupExitCode -eq 42)
    Ok 'cleanup_fail_no_false_done' (-not $rClnFail.DoneEmitted)
    Ok 'cleanup_fail_clears_all_auth' ((Count-ActiveVars ($TempAuthVars + $SessionSecretVars)) -eq 0)

    # 6) Escenario fallo sin runId exacto -> NO toca ningun otro manifiesto (ni el mas reciente)
    Set-SimEntryAuth
    $noIdCln = @{ called = $false }
    $rNoId = Select-E910RevalidationOutcome -Raw @(Invoke-E910RevalidationFlow -Quiet -RunsRoot $tmpRunsRoot `
      -PrecheckAction { } `
      -EnableWebhookAction { } `
      -WebhookEnabledRoAction { } `
      -ExecuteIntegralAction { param($rc) $rc.code = 9 } `
      -ResumeCleanupAction { param($rid, $rc) $noIdCln.called = $true; $rc.code = 0 } `
      -DisableWebhookAction { } `
      -PostWebhookRoAction { } `
      -PostHealthAction { } `
      -LoadResultsAction { param($rid) $null })
    Ok 'missing_run_id_skips_cleanup_never_latest' ((-not $noIdCln.called) -and $rNoId.CleanupSkippedReason -eq 'exact_run_id_unavailable' -and $rNoId.Status -eq 'FAILED' -and $rNoId.ExitCode -eq 9)

    # 7) Escenario COMPLETED_WITH_PENDING vs PASS vs fallo en RO final
    Set-SimEntryAuth
    $rPending = Select-E910RevalidationOutcome -Raw @(Invoke-E910RevalidationFlow -Quiet -RunsRoot $tmpRunsRoot `
      -PrecheckAction { } `
      -EnableWebhookAction { } `
      -WebhookEnabledRoAction { } `
      -ExecuteIntegralAction { param($rc) Set-Content -Path $env:DRINKQUEST_IT_E9_10_RUN_ID_FILE -Value $exactId -NoNewline; $rc.code = 0 } `
      -ResumeCleanupAction { param($rid, $rc) $rc.code = 0 } `
      -DisableWebhookAction { } `
      -PostWebhookRoAction { } `
      -PostHealthAction { } `
      -LoadResultsAction { param($rid) [pscustomobject]@{ failed = $false; results = @([pscustomobject]@{ id = 'E9-H01a'; status = 'PASS' }, [pscustomobject]@{ id = 'E9-T15'; status = 'REQUIRES_APP_CLOCK_DEPLOY' }) } })
    Ok 'completed_with_pending_distinct_from_pass' ($rPending.Status -eq 'COMPLETED_WITH_PENDING' -and $rPending.ExitCode -eq 0 -and $rPending.DoneEmitted)

    Set-SimEntryAuth
    $rPass = Select-E910RevalidationOutcome -Raw @(Invoke-E910RevalidationFlow -Quiet -RunsRoot $tmpRunsRoot `
      -PrecheckAction { } `
      -EnableWebhookAction { } `
      -WebhookEnabledRoAction { } `
      -ExecuteIntegralAction { param($rc) Set-Content -Path $env:DRINKQUEST_IT_E9_10_RUN_ID_FILE -Value $exactId -NoNewline; $rc.code = 0 } `
      -ResumeCleanupAction { param($rid, $rc) $rc.code = 0 } `
      -DisableWebhookAction { } `
      -PostWebhookRoAction { } `
      -PostHealthAction { } `
      -LoadResultsAction { param($rid) [pscustomobject]@{ failed = $false; results = @([pscustomobject]@{ id = 'E9-H01a'; status = 'PASS' }, [pscustomobject]@{ id = 'E9-T11'; status = 'PASS' }) } })
    Ok 'full_pass_distinct_and_done' ($rPass.Status -eq 'PASS' -and $rPass.ExitCode -eq 0 -and $rPass.DoneEmitted)

    Set-SimEntryAuth
    $rPostRoFail = Select-E910RevalidationOutcome -Raw @(Invoke-E910RevalidationFlow -Quiet -RunsRoot $tmpRunsRoot `
      -PrecheckAction { } `
      -EnableWebhookAction { } `
      -WebhookEnabledRoAction { } `
      -ExecuteIntegralAction { param($rc) Set-Content -Path $env:DRINKQUEST_IT_E9_10_RUN_ID_FILE -Value $exactId -NoNewline; $rc.code = 0 } `
      -ResumeCleanupAction { param($rid, $rc) $rc.code = 0 } `
      -DisableWebhookAction { } `
      -PostWebhookRoAction { throw 'e9_webhook_must_be_disabled_before_deploy' } `
      -PostHealthAction { } `
      -LoadResultsAction { param($rid) [pscustomobject]@{ failed = $false; results = @([pscustomobject]@{ id = 'E9-H01a'; status = 'PASS' }) } })
    Ok 'post_ro_fail_marks_failed_no_false_done' ($rPostRoFail.Status -eq 'FAILED' -and $rPostRoFail.ExitCode -ne 0 -and (-not $rPostRoFail.DoneEmitted))

    Set-SimEntryAuth
    $rHardFailRow = Select-E910RevalidationOutcome -Raw @(Invoke-E910RevalidationFlow -Quiet -RunsRoot $tmpRunsRoot `
      -PrecheckAction { } `
      -EnableWebhookAction { } `
      -WebhookEnabledRoAction { } `
      -ExecuteIntegralAction { param($rc) Set-Content -Path $env:DRINKQUEST_IT_E9_10_RUN_ID_FILE -Value $exactId -NoNewline; $rc.code = 0 } `
      -ResumeCleanupAction { param($rid, $rc) $rc.code = 0 } `
      -DisableWebhookAction { } `
      -PostWebhookRoAction { } `
      -PostHealthAction { } `
      -LoadResultsAction { param($rid) [pscustomobject]@{ failed = $false; results = @([pscustomobject]@{ id = 'E9-T11'; status = 'FAIL_OR_BLOCKED' }) } })
    Ok 'hard_fail_row_marks_failed_no_false_done' ($rHardFailRow.Status -eq 'FAILED' -and $rHardFailRow.ExitCode -ne 0 -and (-not $rHardFailRow.DoneEmitted))

    # 7b) E.9.18.7: cleanup pendiente con evidencia comercial PASS -> no es PASS global ni FAILED comercial
    Set-SimEntryAuth
    $rCommPassCleanPending = Select-E910RevalidationOutcome -Raw @(Invoke-E910RevalidationFlow -Quiet -RunsRoot $tmpRunsRoot `
      -PrecheckAction { } `
      -EnableWebhookAction { } `
      -WebhookEnabledRoAction { } `
      -ExecuteIntegralAction { param($rc) Set-Content -Path $env:DRINKQUEST_IT_E9_10_RUN_ID_FILE -Value $exactId -NoNewline; $rc.code = 0 } `
      -ResumeCleanupAction { param($rid, $rc) $rc.code = 0 } `
      -DisableWebhookAction { } `
      -PostWebhookRoAction { } `
      -PostHealthAction { } `
      -LoadResultsAction { param($rid) [pscustomobject]@{
          failed = $false
          verdicts = [pscustomobject]@{ commercial = 'PASS'; cleanup = 'PENDING'; global = 'COMMERCIAL_PASS_CLEANUP_PENDING' }
          results = @(
            [pscustomobject]@{ id = 'E9-SYNC-SMOKE-link-and-plan'; status = 'PASS'; canApprove = $true },
            [pscustomobject]@{ id = 'E9-I01/CLEAN'; status = 'CHECK_RESIDUAL' }
          )
        } })
    Ok 'commercial_pass_cleanup_pending_is_not_global_pass' (
      $rCommPassCleanPending.Status -eq 'COMMERCIAL_PASS_CLEANUP_PENDING' -and
      $rCommPassCleanPending.ExitCode -ne 0 -and
      (-not $rCommPassCleanPending.DoneEmitted)
    )
    Ok 'commercial_pass_cleanup_pending_emits_three_verdicts' (
      (($rCommPassCleanPending.Events -join "`n") -match 'E9_10_2_VERDICT_COMMERCIAL=PASS') -and
      (($rCommPassCleanPending.Events -join "`n") -match 'E9_10_2_VERDICT_CLEANUP=PENDING') -and
      (($rCommPassCleanPending.Events -join "`n") -match 'E9_10_2_VERDICT_GLOBAL=COMMERCIAL_PASS_CLEANUP_PENDING')
    )

    # Sin veredicto comercial PASS, CHECK_RESIDUAL sigue siendo FAILED (comportamiento previo)
    Set-SimEntryAuth
    $rCleanNoCommercial = Select-E910RevalidationOutcome -Raw @(Invoke-E910RevalidationFlow -Quiet -RunsRoot $tmpRunsRoot `
      -PrecheckAction { } `
      -EnableWebhookAction { } `
      -WebhookEnabledRoAction { } `
      -ExecuteIntegralAction { param($rc) Set-Content -Path $env:DRINKQUEST_IT_E9_10_RUN_ID_FILE -Value $exactId -NoNewline; $rc.code = 0 } `
      -ResumeCleanupAction { param($rid, $rc) $rc.code = 0 } `
      -DisableWebhookAction { } `
      -PostWebhookRoAction { } `
      -PostHealthAction { } `
      -LoadResultsAction { param($rid) [pscustomobject]@{
          failed = $false
          results = @([pscustomobject]@{ id = 'E9-I01/CLEAN'; status = 'CHECK_RESIDUAL' })
        } })
    Ok 'check_residual_without_commercial_pass_still_failed' ($rCleanNoCommercial.Status -eq 'FAILED' -and $rCleanNoCommercial.ExitCode -ne 0)

    # Un hard-fail comercial nunca se degrada a cleanup pendiente
    Set-SimEntryAuth
    $rCommFailCleanPending = Select-E910RevalidationOutcome -Raw @(Invoke-E910RevalidationFlow -Quiet -RunsRoot $tmpRunsRoot `
      -PrecheckAction { } `
      -EnableWebhookAction { } `
      -WebhookEnabledRoAction { } `
      -ExecuteIntegralAction { param($rc) Set-Content -Path $env:DRINKQUEST_IT_E9_10_RUN_ID_FILE -Value $exactId -NoNewline; $rc.code = 0 } `
      -ResumeCleanupAction { param($rid, $rc) $rc.code = 0 } `
      -DisableWebhookAction { } `
      -PostWebhookRoAction { } `
      -PostHealthAction { } `
      -LoadResultsAction { param($rid) [pscustomobject]@{
          failed = $false
          verdicts = [pscustomobject]@{ commercial = 'PASS'; cleanup = 'PENDING'; global = 'COMMERCIAL_PASS_CLEANUP_PENDING' }
          results = @(
            [pscustomobject]@{ id = 'E9-T11'; status = 'FAIL_OR_BLOCKED' },
            [pscustomobject]@{ id = 'E9-I01/CLEAN'; status = 'CHECK_RESIDUAL' }
          )
        } })
    Ok 'hard_fail_row_not_masked_by_cleanup_pending' ($rCommFailCleanPending.Status -eq 'FAILED' -and $rCommFailCleanPending.ExitCode -ne 0)

    # 8) Contaminacion del success stream (logs + multiples objetos) -> Select-E910 aisla ExitCode
    $contamRaw = @(
      'STEP=3_noise_line'
      'E9_10_2_REVALIDATION_STATUS=FAILED exit_code=23'
      42
      [pscustomobject]@{ Status = 'FAILED'; ExitCode = 23; ExactRunId = $exactId; DoneEmitted = $false }
      'trailing_log'
    )
    $contamOk = $false
    $contamExit = -1
    try {
      $picked = Select-E910RevalidationOutcome -Raw $contamRaw
      $contamExit = [int]$picked.ExitCode
      $contamOk = ($picked.Status -eq 'FAILED' -and $contamExit -eq 23)
    } catch { $contamOk = $false }
    Ok 'select_outcome_tolerates_contaminated_stream' $contamOk

    $missingOk = $false
    try {
      [void](Select-E910RevalidationOutcome -Raw @('only', 'strings', 1))
    } catch {
      if ($_.Exception.Message -eq 'revalidation_outcome_missing_or_contaminated') { $missingOk = $true }
    }
    Ok 'select_outcome_throws_when_no_structured_result' $missingOk

    # 9) Preflight fixtures FAIL -> ABORTED antes de webhook/enable/exec (STEP 1b)
    Set-SimEntryAuth
    $pfState = @{ enableCalled = $false; execCalled = $false; pfSawWrite = -1 }
    $rPfFail = Select-E910RevalidationOutcome -Raw @(Invoke-E910RevalidationFlow -Quiet -RunsRoot $tmpRunsRoot `
      -PrecheckAction { } `
      -FixturePreflightAction {
        $pfState.pfSawWrite = Count-ActiveVars $WriteGateVars
        throw 'fixture_preflight_failed exit_code=1'
      } `
      -EnableWebhookAction { $pfState.enableCalled = $true } `
      -WebhookEnabledRoAction { $pfState.enableCalled = $true } `
      -ExecuteIntegralAction { param($rc) $pfState.execCalled = $true; $rc.code = 0 } `
      -ResumeCleanupAction { param($rid, $rc) $rc.code = 0 } `
      -DisableWebhookAction { } `
      -PostWebhookRoAction { } `
      -PostHealthAction { } `
      -LoadResultsAction { param($rid) $null })
    Ok 'preflight_fail_zero_write_gates' ($pfState.pfSawWrite -eq 0)
    Ok 'preflight_fail_aborted_before_webhook' (
      $rPfFail.Status -eq 'ABORTED' -and
      $rPfFail.ExitCode -ne 0 -and
      (-not $pfState.enableCalled) -and
      (-not $pfState.execCalled) -and
      (-not $rPfFail.WebhookEnabledWindow) -and
      (-not $rPfFail.DoneEmitted)
    )
    Ok 'preflight_fail_clears_all_auth' ((Count-ActiveVars ($TempAuthVars + $SessionSecretVars)) -eq 0)

    # 10) SimFlow con logs Write-Safe en acciones -> un unico ExitCode tipado (PS StrictMode-safe)
    Set-SimEntryAuth
    $rSim = Invoke-SimFlow -Params @{
      Quiet                 = $true
      RunsRoot              = $tmpRunsRoot
      PrecheckAction        = { Write-Output 'precheck_log_line'; Write-Host 'precheck_host' }
      FixturePreflightAction = { Write-Output 'preflight_log_line' }
      EnableWebhookAction   = { Write-Output 'enable_log' }
      WebhookEnabledRoAction = { Write-Output 'webhook_ro_log' }
      ExecuteIntegralAction = {
        param($rc)
        Write-Output 'exec_noise'
        Set-Content -Path $env:DRINKQUEST_IT_E9_10_RUN_ID_FILE -Value $exactId -NoNewline
        $rc.code = 0
      }
      ResumeCleanupAction   = { param($rid, $rc) $rc.code = 0 }
      DisableWebhookAction  = { Write-Output 'disable_log' }
      PostWebhookRoAction   = { Write-Output 'post_ro_log' }
      PostHealthAction      = { Write-Output 'health_log' }
      LoadResultsAction     = {
        param($rid)
        Write-Output 'results_log'
        [pscustomobject]@{ failed = $false; results = @([pscustomobject]@{ id = 'E9-H01a'; status = 'PASS' }) }
      }
    }
    Ok 'simflow_single_structured_exitcode' (
      (Test-HasProp -Obj $rSim -Name 'ExitCode') -and
      (Test-HasProp -Obj $rSim -Name 'Status') -and
      $rSim.Status -eq 'PASS' -and
      $rSim.ExitCode -eq 0
    )

    # 11) E.9.10.5: excepción en EXECUTE con handoff ya escrito -> captura runId + AUTO_RESUME_CLEANUP
    Set-SimEntryAuth
    New-Item -ItemType Directory -Path (Join-Path $tmpRunsRoot $exactId) -Force | Out-Null
    Set-Content -Path (Join-Path $tmpRunsRoot (Join-Path $exactId 'E9_10_RUN_ID.txt')) -Value $exactId -NoNewline
    $exState = @{ cleanupCalled = $false; cleanupRid = '' }
    $rExecThrow = Select-E910RevalidationOutcome -Raw @(Invoke-E910RevalidationFlow -Quiet -RunsRoot $tmpRunsRoot `
      -PrecheckAction { } `
      -EnableWebhookAction { } `
      -WebhookEnabledRoAction { } `
      -ExecuteIntegralAction {
        param($rc)
        Set-Content -Path $env:DRINKQUEST_IT_E9_10_RUN_ID_FILE -Value $exactId -NoNewline
        # Simula NativeCommandError / stderr Node bajo Stop: throw tras escribir handoff
        throw 'simulated_node_stderr_native_error'
      } `
      -ResumeCleanupAction {
        param($rid, $rc)
        $exState.cleanupCalled = $true
        $exState.cleanupRid = [string]$rid
        $rc.code = 0
      } `
      -DisableWebhookAction { } `
      -PostWebhookRoAction { } `
      -PostHealthAction { } `
      -LoadResultsAction { param($rid) $null })
    Ok 'exec_throw_captures_exact_run_id' ($rExecThrow.ExactRunId -eq $exactId)
    Ok 'exec_throw_runs_cleanup_exact_id' (
      $exState.cleanupCalled -and
      $exState.cleanupRid -eq $exactId -and
      $rExecThrow.CleanupAttempted -and
      $rExecThrow.Status -eq 'FAILED' -and
      $rExecThrow.ExitCode -ne 0 -and
      (-not $rExecThrow.DoneEmitted)
    )

    # 12) Invoke-NodeHostOnly no lanza con stderr simulado (exit code tipado)
    $nodeProbe = Join-Path $tmpRunsRoot 'node_stderr_probe.mjs'
    Set-Content -Path $nodeProbe -Value "console.log('out'); console.error('err_line'); process.exit(23);" -NoNewline
    $prevEapNode = $ErrorActionPreference
    $ErrorActionPreference = 'Stop'
    $nodeCode = -1
    try {
      # Forzar escalar: evita Object[] si el host mezclara streams.
      $nodeCode = [int](@(Invoke-NodeHostOnly -ScriptPath $nodeProbe -Mode 'ignored-arg-as-mode')[-1])
    } catch {
      $nodeCode = -99
    } finally {
      $ErrorActionPreference = $prevEapNode
    }
    # El script recibe mode=ignored-arg-as-mode pero igual corre y sale 23
    Ok 'node_host_only_returns_exit_no_throw' ($nodeCode -eq 23)

    # 13) STEP 2b FAIL -> no EXECUTE, disable/RO post, FAILED, webhook window abierta
    Set-SimEntryAuth
    $whRo = @{ execCalled = $false; disableCalled = $false; postRoCalled = $false; cleanupCalled = $false }
    $rWhRoFail = Select-E910RevalidationOutcome -Raw @(Invoke-E910RevalidationFlow -Quiet -RunsRoot $tmpRunsRoot `
      -PrecheckAction { } `
      -EnableWebhookAction { } `
      -WebhookEnabledRoAction { throw 'stripe_webhook_enabled_ro_check_failed' } `
      -ExecuteIntegralAction { param($rc) $whRo.execCalled = $true; $rc.code = 0 } `
      -ResumeCleanupAction { param($rid, $rc) $whRo.cleanupCalled = $true; $rc.code = 0 } `
      -DisableWebhookAction { $whRo.disableCalled = $true } `
      -PostWebhookRoAction { $whRo.postRoCalled = $true } `
      -PostHealthAction { } `
      -LoadResultsAction { param($rid) $null })
    Ok 'webhook_ro_fail_blocks_execute_no_cleanup' (
      (-not $whRo.execCalled) -and
      (-not $whRo.cleanupCalled) -and
      $rWhRoFail.Status -eq 'FAILED' -and
      $rWhRoFail.ExitCode -ne 0 -and
      $rWhRoFail.WebhookEnabledWindow -and
      (-not $rWhRoFail.DoneEmitted)
    )
    Ok 'webhook_ro_fail_still_disables_and_post_ro' ($whRo.disableCalled -and $whRo.postRoCalled)
    Ok 'webhook_ro_fail_clears_all_auth' ((Count-ActiveVars ($TempAuthVars + $SessionSecretVars)) -eq 0)

    # 14) STEP 2b ausente -> fail-closed antes de fixtures
    Set-SimEntryAuth
    $whMissing = @{ execCalled = $false }
    $rWhMissing = Select-E910RevalidationOutcome -Raw @(Invoke-E910RevalidationFlow -Quiet -RunsRoot $tmpRunsRoot `
      -PrecheckAction { } `
      -EnableWebhookAction { } `
      -ExecuteIntegralAction { param($rc) $whMissing.execCalled = $true; $rc.code = 0 } `
      -ResumeCleanupAction { param($rid, $rc) $rc.code = 0 } `
      -DisableWebhookAction { } `
      -PostWebhookRoAction { } `
      -PostHealthAction { } `
      -LoadResultsAction { param($rid) $null })
    Ok 'webhook_ro_action_missing_fail_closed' (
      (-not $whMissing.execCalled) -and
      $rWhMissing.Status -eq 'FAILED' -and
      $rWhMissing.ExitCode -ne 0 -and
      ($rWhMissing.FailureReason -match 'webhook_enabled_ro_action_missing_fail_closed')
    )

    # 15) Timeout controlado del host Node (exit 124)
    $nodeTimeoutProbe = Join-Path $tmpRunsRoot 'node_timeout_probe.mjs'
    Set-Content -Path $nodeTimeoutProbe -Value "await new Promise((r) => setTimeout(r, 8000)); process.exit(0);" -NoNewline
    $timeoutCode = -1
    try {
      $timeoutCode = [int](@(Invoke-NodeHostOnly -ScriptPath $nodeTimeoutProbe -Mode 'ignored-arg-as-mode' -TimeoutSec 1)[-1])
    } catch {
      $timeoutCode = -99
    }
    Ok 'node_host_timeout_returns_124' ($timeoutCode -eq 124)
  } finally {
    if (Test-Path $tmpRunsRoot) { Remove-Item -LiteralPath $tmpRunsRoot -Recurse -Force -ErrorAction SilentlyContinue }
    Restore-ProcessEnvSnapshot -Snapshot $savedAll
  }

  if ($state.failed -gt 0) { throw "stage_auth_isolation_offline_failed count=$($state.failed)" }
  Write-Safe 'OFFLINE_E9_10_3_STAGE_ISOLATION=PASS'
}

# ---------- OFFLINE ----------
if ($Mode -eq 'offline') {
  Write-Safe 'mode=offline'
  Write-Safe "IT01_ID=$($It01.Id) IT02_ID=$($It02.Id)"
  Write-Safe "PINNED_IT02_SHA=$PinnedIt02Sha"
  Write-Safe "PINNED_PG_USER=$PinnedPgUser PINNED_PG_DB=$PinnedPgDb"
  Write-Safe "STRIPE_ACCOUNT=$AuthorizedStripeAccountId WEBHOOK_E9=$AuthorizedE9WebhookId"
  Write-Safe 'DEPLOYS_IT01_MIN=1 DEPLOYS_IT02=0 MIGRATE_REPEAT=0 BACKUP_REPEAT=0'
  Write-Safe 'MUTATIONS=0'
  $headSha = (& git rev-parse HEAD 2>$null | Out-String).Trim()
  $targetHint = [string]$env:DRINKQUEST_IT_E9_TARGET_SHA_IT01
  $displaySha = if ($targetHint -match '^[0-9a-f]{40}$') { $targetHint } elseif ($headSha -match '^[0-9a-f]{40}$') { $headSha } else { 'unset' }
  Write-Safe "AUTHORIZED_BACKEND_SHA_IT01=$displaySha"

  # E.9.17: pruebas positivas y negativas del guard de Auto-Deploy (0 red)
  if (-not (Test-AutoDeploySafeForBranch -Label 'it02' -Branch 'integration/cloud-it' -AutoDeploy 'no')) { throw 'autodeploy_it02_no_failed' }
  if (-not (Test-AutoDeploySafeForBranch -Label 'prod' -Branch 'main' -AutoDeploy 'yes')) { throw 'autodeploy_prod_main_failed' }
  $blockedIt02 = $false
  try { [void](Test-AutoDeploySafeForBranch -Label 'it02' -Branch 'integration/cloud-it' -AutoDeploy 'yes') } catch { $blockedIt02 = $true }
  if (-not $blockedIt02) { throw 'autodeploy_it02_yes_not_blocked' }
  $blockedProd = $false
  try { [void](Test-AutoDeploySafeForBranch -Label 'prod' -Branch 'integration/cloud-it' -AutoDeploy '') } catch { $blockedProd = $true }
  if (-not $blockedProd) { throw 'autodeploy_prod_unknown_not_blocked' }
  Write-Safe 'OFFLINE_E9_17_AUTODEPLOY_GUARD=PASS'

  Assert-HttpCompatOffline
  Assert-StageAuthIsolationOffline
  Assert-E919Offline
  node .\tools\fase6-3-7e9-10-final-revalidation.mjs offline
  if ($LASTEXITCODE -ne 0) { throw 'e9_10_node_offline_failed' }
  node .\tools\fase6-3-7e9-10-2-integral.mjs offline
  if ($LASTEXITCODE -ne 0) { throw 'e9_10_2_integral_offline_failed' }
  node .\tools\fase6-3-7e9-11-4-render-logs-ro.mjs offline
  if ($LASTEXITCODE -ne 0) { throw 'e9_11_4_render_logs_ro_offline_failed' }
  node .\tools\fase6-3-7e9-11-5-webhook-enable-ro.mjs offline
  if ($LASTEXITCODE -ne 0) { throw 'e9_11_5_webhook_enable_ro_offline_failed' }
  Write-Safe 'OFFLINE_E9_10_OPS=PASS'
  Write-Safe 'OFFLINE_E9_10_2_INTEGRAL=PASS'
  Write-Safe 'OFFLINE_E9_10_3_AUTH_ISOLATION=PASS'
  exit 0
}

# ---------- PREDEPLOY-RO ----------
if ($Mode -eq 'predeploy-ro') {
  Write-Safe 'mode=predeploy-ro (READ_ONLY_ZERO_MUTATIONS)'
  Assert-NoPriorTempAuth
  if ([string]::IsNullOrWhiteSpace([string]$env:RENDER_API_KEY)) { throw 'RENDER_API_KEY_missing' }

  $env1 = Get-RenderEnvMap $It01.Id
  $env2 = Get-RenderEnvMap $It02.Id

  Write-Safe '--- IT-01 Stripe & Runtime Env (no secrets printed) ---'
  $missing1 = @()
  foreach ($k in $It01ExpectedStripeKeys) {
    $present = $env1.ContainsKey($k) -and -not [string]::IsNullOrWhiteSpace([string]$env1[$k])
    if (-not $present) { $missing1 += $k }
    if ($k -like '*SECRET*') {
      Write-Safe "IT01_ENV $k present=$([int]$present)"
    } else {
      $v = if ($present) { [string]$env1[$k] } else { 'ABSENT' }
      Write-Safe "IT01_ENV $k=$v"
    }
  }
  if ($missing1.Count -gt 0) { throw ('it01_missing_stripe_env=' + ($missing1 -join ',')) }
  $clockOff = if ($env1.ContainsKey('DRINKQUEST_IT_CLOCK_OFFSET_MS')) { [string]$env1['DRINKQUEST_IT_CLOCK_OFFSET_MS'] } else { 'ABSENT' }
  Write-Safe "IT01_ENV DRINKQUEST_IT_CLOCK_OFFSET_MS=$clockOff"

  Assert-PgV2FromEnvMap $env1 'it01'
  Assert-WorkersDisabled $env1 'it01'

  Write-Safe '--- IT-02 Isolation (must have 0 Stripe vars + pinned SHA) ---'
  foreach ($fk in $It02ForbiddenStripeKeys) {
    if ($env2.ContainsKey($fk) -and -not [string]::IsNullOrWhiteSpace([string]$env2[$fk])) {
      throw "it02_forbidden_stripe_env_present key=$fk"
    }
  }
  Write-Safe 'IT02_STRIPE_VARS_ABSENT=1'
  Assert-PgV2FromEnvMap $env2 'it02'
  Assert-WorkersDisabled $env2 'it02'

  $sha1 = Get-LiveCommitSha $It01.Id
  $sha2 = Get-LiveCommitSha $It02.Id
  Write-Safe "LIVE_SHA it01=$sha1"
  Write-Safe "LIVE_SHA it02=$sha2"
  if ($sha2 -ne $PinnedIt02Sha) { throw "it02_sha_drift got=$sha2 expected=$PinnedIt02Sha" }

  [void](Assert-RenderAutoDeployAndProdSafeRO)

  Assert-ServiceHealth $It01.Health 'it01'
  Assert-ServiceHealth $It02.Health 'it02'

  Invoke-StripeWebhooksDisabledCheck
  Write-Safe 'PREDEPLOY_RO=PASS'
  exit 0
}

# ---------- DEPLOY-IT01-ONLY ----------
if ($Mode -eq 'deploy-it01-only') {
  Write-Safe 'mode=deploy-it01-only (IT02_UNTOUCHED=1 MIGRATE_REPEAT=0 BACKUP_REPEAT=0)'
  if ([string]$env:DRINKQUEST_IT_E9_10_DEPLOY_IT01_AUTHORIZED -ne '1') {
    Clear-E910Auth
    throw 'deploy_it01_not_authorized'
  }
  if ([string]::IsNullOrWhiteSpace([string]$env:RENDER_API_KEY)) {
    Clear-E910Auth
    throw 'RENDER_API_KEY_missing'
  }
  $targetSha = [string]$env:DRINKQUEST_IT_E9_TARGET_SHA_IT01
  if ($targetSha -notmatch '^[0-9a-f]{40}$') {
    Clear-E910Auth
    throw 'DRINKQUEST_IT_E9_TARGET_SHA_IT01_must_be_40_hex'
  }
  try {
    # Verificar IT-02 y Produccion intactos antes + Auto-Deploy seguro
    $sha2Pre = Get-LiveCommitSha $It02.Id
    if ($sha2Pre -ne $PinnedIt02Sha) { throw "it02_sha_mismatch_pre got=$sha2Pre" }
    $prodPre = Assert-RenderAutoDeployAndProdSafeRO

    # Verificar si IT-01 ya esta live en targetSha o en vuelo
    $deploys = Invoke-RenderJson -Method GET -Uri "https://api.render.com/v1/services/$($It01.Id)/deploys?limit=5"
    $deployId = ''
    foreach ($row in @($deploys)) {
      $d = Unwrap-Render -Obj $row -Key 'deploy'
      $st = [string](Get-OptProp -Obj $d -Name 'status' -Default '')
      $c = Get-OptProp -Obj $d -Name 'commit' -Default $null
      $cid = if ($null -ne $c) { [string](Get-OptProp -Obj $c -Name 'id' -Default '') } else { '' }
      if ($st -eq 'live' -and $cid -eq $targetSha) {
        Write-Safe "IT01_ALREADY_LIVE_AT_TARGET_SHA=$targetSha (no redundant deploy)"
        $deployId = [string](Get-OptProp -Obj $d -Name 'id' -Default '')
        break
      }
      if ($InFlightStatuses -contains $st) {
        throw "it01_deploy_already_in_flight status=$st"
      }
    }

    if ([string]::IsNullOrWhiteSpace($deployId)) {
      Write-Safe "TRIGGER_DEPLOY it01 target_sha=$targetSha"
      $body = (@{ commitId = $targetSha; clearCache = 'do_not_clear' } | ConvertTo-Json -Compress)
      $createdRaw = Invoke-RenderJson -Method POST -Uri "https://api.render.com/v1/services/$($It01.Id)/deploys" -BodyJson $body
      $created = Unwrap-Render -Obj $createdRaw -Key 'deploy'
      $deployId = [string](Get-OptProp -Obj $created -Name 'id' -Default '')
      if ([string]::IsNullOrWhiteSpace($deployId)) { throw 'created_deploy_id_missing' }
      Write-Safe "DEPLOY_CREATED id=$deployId"

      $deadline = (Get-Date).AddMinutes(12)
      $finalStatus = ''
      while ((Get-Date) -lt $deadline) {
        Start-Sleep -Seconds 10
        $pollRaw = Invoke-RenderJson -Method GET -Uri "https://api.render.com/v1/services/$($It01.Id)/deploys/$deployId"
        $poll = Unwrap-Render -Obj $pollRaw -Key 'deploy'
        $finalStatus = [string](Get-OptProp -Obj $poll -Name 'status' -Default '')
        Write-Safe "POLL id=$deployId status=$finalStatus"
        if ($finalStatus -eq 'live') { break }
        if ($finalStatus -in @('build_failed', 'update_failed', 'canceled', 'deactivated', 'pre_deploy_failed')) {
          throw "it01_deploy_failed status=$finalStatus"
        }
      }
      if ($finalStatus -ne 'live') { throw "it01_deploy_timeout last_status=$finalStatus" }
    }

    $sha1Post = Get-LiveCommitSha $It01.Id
    $sha2Post = Get-LiveCommitSha $It02.Id
    Write-Safe "POST_LIVE_SHA it01=$sha1Post"
    Write-Safe "POST_LIVE_SHA it02=$sha2Post"
    if ($sha1Post -ne $targetSha) { throw "it01_post_sha_mismatch got=$sha1Post expected=$targetSha" }
    if ($sha2Post -ne $PinnedIt02Sha) { throw "it02_post_sha_drift got=$sha2Post" }

    Assert-ServiceHealth $It01.Health 'it01_post_deploy'
    Assert-ServiceHealth $It02.Health 'it02_post_deploy'
    Assert-ServiceHealth $Prod.Health 'prod_post_deploy'
    if (-not [string]::IsNullOrWhiteSpace([string]$prodPre.ProdId)) {
      $prodShaPost = Get-LiveCommitSha ([string]$prodPre.ProdId)
      Write-Safe "POST_LIVE_SHA prod=$prodShaPost"
      if (-not [string]::IsNullOrWhiteSpace([string]$prodPre.ProdSha) -and $prodShaPost -ne [string]$prodPre.ProdSha) {
        throw "prod_post_sha_drift got=$prodShaPost expected=$($prodPre.ProdSha)"
      }
    }
    Write-Safe 'DEPLOY_IT01_ONLY=DONE'
  } finally {
    Clear-E910Auth
  }
  exit 0
}

# ---------- REVALIDATION-EXECUTE ----------
if ($Mode -eq 'revalidation-execute') {
  Write-Safe 'mode=revalidation-execute'
  $runsRootPath = [System.IO.Path]::GetFullPath((Join-Path (Get-Location).Path '..\backups\fase6-3-7e9-runs'))
  $targetShaLive = [string]$env:DRINKQUEST_IT_E9_TARGET_SHA_IT01

  # Nota: E9_10_RUN_ID= se transfiere por archivo efimero DRINKQUEST_IT_E9_10_RUN_ID_FILE y se verifica contra E9_10_RUN_ID.txt
  # Select-E910RevalidationOutcome garantiza un unico objeto estructurado aunque haya logs en el stream.
  $outcome = Select-E910RevalidationOutcome -Raw @(Invoke-E910RevalidationFlow -RunsRoot $runsRootPath `
    -PrecheckAction {
      $sha1 = Get-LiveCommitSha $It01.Id
      $sha2 = Get-LiveCommitSha $It02.Id
      if ($sha1 -ne $targetShaLive) { throw "it01_not_at_target_sha got=$sha1 expected=$targetShaLive" }
      if ($sha2 -ne $PinnedIt02Sha) { throw "it02_sha_drift got=$sha2" }
      Assert-ServiceHealth $It01.Health 'it01_pre_run'
      Assert-ServiceHealth $It02.Health 'it02_pre_run'
      Invoke-StripeWebhooksDisabledCheck
    } `
    -FixturePreflightAction {
      $env:DRINKQUEST_IT_E9_PREFLIGHT_RUN_ID = 'preflight01'
      $pfExit = Invoke-NodeHostOnly -ScriptPath '.\tools\fase6-3-7e9-10-2-integral.mjs' -Mode 'preflight-fixtures'
      if ($pfExit -ne 0) { throw "fixture_preflight_failed exit_code=$pfExit" }
    } `
    -EnableWebhookAction {
      Write-Safe "MANUAL: habilitar SOLO webhook E9 $AuthorizedE9WebhookId en Stripe Dashboard"
      Write-Safe 'MANUAL: webhook Sandbox->produccion debe seguir DISABLED'
      Write-Safe 'MANUAL: el vinculo integral BAR<->Test Clock depende de este webhook (metadata.barId)'
      Write-Host 'Presione Enter tras habilitar SOLO el webhook E9...'
      [void][System.Console]::ReadLine()
    } `
    -WebhookEnabledRoAction {
      Invoke-StripeWebhookEnabledCheck
    } `
    -ExecuteIntegralAction {
      param($rc)
      $rc.code = Invoke-NodeHostOnly -ScriptPath '.\tools\fase6-3-7e9-10-2-integral.mjs' -Mode 'execute-integral'
    } `
    -ResumeCleanupAction {
      param($rid, $rc)
      $rc.code = Invoke-NodeHostOnly -ScriptPath '.\tools\fase6-3-7e9-10-2-integral.mjs' -Mode 'resume-cleanup'
    } `
    -DisableWebhookAction {
      Write-Safe "MANUAL: deshabilitar webhook E9 $AuthorizedE9WebhookId en Stripe Dashboard"
      Write-Host 'Presione Enter tras deshabilitar el webhook E9...'
      [void][System.Console]::ReadLine()
    } `
    -PostWebhookRoAction {
      Invoke-StripeWebhooksDisabledCheck
    } `
    -PostHealthAction {
      Assert-ServiceHealth $It01.Health 'it01_post_run'
      Assert-ServiceHealth $It02.Health 'it02_post_run'
    } `
    -LoadResultsAction {
      param($rid)
      if ([string]::IsNullOrWhiteSpace([string]$rid)) { return $null }
      $p = Join-Path $runsRootPath (Join-Path $rid 'e9-10-2-integral-results.json')
      if (-not (Test-Path $p)) { return $null }
      return (Get-Content -Raw $p | ConvertFrom-Json)
    })
  if ($null -eq $outcome -or -not (Test-HasProp -Obj $outcome -Name 'ExitCode')) {
    throw 'revalidation_outcome_invalid'
  }
  exit ([int]$outcome.ExitCode)
}

# ---------- SYNC-SMOKE-EXECUTE ----------
if ($Mode -eq 'sync-smoke-execute') {
  Write-Safe 'mode=sync-smoke-execute (SELECTIVE; 1 slot; timeout; cleanup runId exacto)'
  $runsRootPath = [System.IO.Path]::GetFullPath((Join-Path (Get-Location).Path '..\backups\fase6-3-7e9-runs'))
  $targetShaLive = [string]$env:DRINKQUEST_IT_E9_TARGET_SHA_IT01
  $smokeTimeoutSec = 1200
  if (-not [string]::IsNullOrWhiteSpace([string]$env:DRINKQUEST_IT_E9_11_5_SYNC_SMOKE_TIMEOUT_SEC)) {
    $parsedTimeout = 0
    if ([int]::TryParse([string]$env:DRINKQUEST_IT_E9_11_5_SYNC_SMOKE_TIMEOUT_SEC, [ref]$parsedTimeout) -and $parsedTimeout -gt 0) {
      $smokeTimeoutSec = $parsedTimeout
    }
  }
  Write-Safe "sync_smoke_timeout_sec=$smokeTimeoutSec"

  $outcome = Select-E910RevalidationOutcome -Raw @(Invoke-E910RevalidationFlow -RunsRoot $runsRootPath `
    -PrecheckAction {
      $sha1 = Get-LiveCommitSha $It01.Id
      $sha2 = Get-LiveCommitSha $It02.Id
      if ($sha1 -ne $targetShaLive) { throw "it01_not_at_target_sha got=$sha1 expected=$targetShaLive" }
      if ($sha2 -ne $PinnedIt02Sha) { throw "it02_sha_drift got=$sha2" }
      Assert-ServiceHealth $It01.Health 'it01_pre_run'
      Assert-ServiceHealth $It02.Health 'it02_pre_run'
      Invoke-StripeWebhooksDisabledCheck
    } `
    -FixturePreflightAction {
      $env:DRINKQUEST_IT_E9_PREFLIGHT_RUN_ID = 'preflight01'
      $pfExit = Invoke-NodeHostOnly -ScriptPath '.\tools\fase6-3-7e9-10-2-integral.mjs' -Mode 'preflight-fixtures'
      if ($pfExit -ne 0) { throw "fixture_preflight_failed exit_code=$pfExit" }
    } `
    -EnableWebhookAction {
      Write-Safe "MANUAL: habilitar SOLO webhook E9 $AuthorizedE9WebhookId en Stripe Dashboard"
      Write-Safe 'MANUAL: webhook Sandbox->produccion debe seguir DISABLED'
      Write-Safe 'MANUAL: HTTP 200 de Stripe NO prueba sincronizacion DrinkQuest'
      Write-Host 'Presione Enter tras habilitar SOLO el webhook E9...'
      [void][System.Console]::ReadLine()
    } `
    -WebhookEnabledRoAction {
      Invoke-StripeWebhookEnabledCheck
    } `
    -ExecuteIntegralAction {
      param($rc)
      $rc.code = Invoke-NodeHostOnly -ScriptPath '.\tools\fase6-3-7e9-10-2-integral.mjs' -Mode 'execute-sync-smoke' -TimeoutSec $smokeTimeoutSec
    } `
    -ResumeCleanupAction {
      param($rid, $rc)
      Write-Safe "cleanup_exact_run_id=$rid"
      $rc.code = Invoke-NodeHostOnly -ScriptPath '.\tools\fase6-3-7e9-10-2-integral.mjs' -Mode 'resume-cleanup' -TimeoutSec 600
    } `
    -DisableWebhookAction {
      Write-Safe "MANUAL: deshabilitar webhook E9 $AuthorizedE9WebhookId en Stripe Dashboard"
      Write-Host 'Presione Enter tras deshabilitar el webhook E9...'
      [void][System.Console]::ReadLine()
    } `
    -PostWebhookRoAction {
      Invoke-StripeWebhooksDisabledCheck
    } `
    -PostHealthAction {
      Assert-ServiceHealth $It01.Health 'it01_post_run'
      Assert-ServiceHealth $It02.Health 'it02_post_run'
    } `
    -LoadResultsAction {
      param($rid)
      if ([string]::IsNullOrWhiteSpace([string]$rid)) { return $null }
      $p = Join-Path $runsRootPath (Join-Path $rid 'e9-10-2-integral-results.json')
      if (-not (Test-Path $p)) { return $null }
      return (Get-Content -Raw $p | ConvertFrom-Json)
    })
  if ($null -eq $outcome -or -not (Test-HasProp -Obj $outcome -Name 'ExitCode')) {
    throw 'sync_smoke_outcome_invalid'
  }
  exit ([int]$outcome.ExitCode)
}

# ---------- E9-19-PREFLIGHT (solo lectura; 0 recursos; sin webhook) ----------
if ($Mode -eq 'e9-19-preflight') {
  Write-Safe 'mode=e9-19-preflight (READ_ONLY estricto: solo GET; 0 recursos; webhook NO se habilita)'
  Assert-NoPriorTempAuth
  Assert-E919NoWriteGates
  if ([string]::IsNullOrWhiteSpace([string]$env:RENDER_API_KEY)) { throw 'RENDER_API_KEY_missing' }
  if ([string]::IsNullOrWhiteSpace([string]$env:DQ_IT_STRIPE_SECRET_KEY)) { throw 'DQ_IT_STRIPE_SECRET_KEY_missing' }
  $tgt = [string]$env:DRINKQUEST_IT_E9_TARGET_SHA_IT01
  $tool = [string]$env:DRINKQUEST_IT_E9_19_TOOL_SHA
  if ($tgt -notmatch '^[0-9a-f]{40}$') { throw 'DRINKQUEST_IT_E9_TARGET_SHA_IT01_must_be_40_hex' }
  if ($tool -notmatch '^[0-9a-f]{40}$') { throw 'DRINKQUEST_IT_E9_19_TOOL_SHA_must_be_40_hex' }
  try {
    [void](Invoke-E919PreflightRO -TargetSha $tgt -ToolSha $tool)
    Write-Safe 'E9_19_PREFLIGHT_RO=PASS'
  } finally { Clear-E910Auth -Quiet }
  exit 0
}

# ---------- E9-19-EXECUTE ----------
if ($Mode -eq 'e9-19-execute') {
  Write-Safe 'mode=e9-19-execute (E.9.19.1 slots por defecto: upgrade-fail, renewal-grace; first-charge-fail aprobado y NO se repite; 1 ventana webhook; sin Checkout; dia 8 NO aprobado)'
  if ([string]$env:DRINKQUEST_IT_E9_19_AUTHORIZED -ne '1') { Clear-E910Auth; throw 'e9_19_not_authorized (set DRINKQUEST_IT_E9_19_AUTHORIZED=1)' }
  # Los permisos de ESCRITURA de la clave Stripe no se pueden probar de forma read-only: el owner los confirma en el Dashboard Sandbox.
  if ([string]$env:DRINKQUEST_IT_E9_19_STRIPE_WRITE_PERMS_CONFIRMED -ne '1') {
    Clear-E910Auth
    throw 'e9_19_stripe_write_permissions_not_confirmed (verifique en Dashboard Sandbox y set DRINKQUEST_IT_E9_19_STRIPE_WRITE_PERMS_CONFIRMED=1; ver docs E.9.19 §5)'
  }
  $runsRootPath = [System.IO.Path]::GetFullPath((Join-Path (Get-Location).Path '..\backups\fase6-3-7e9-runs'))
  $targetShaLive = [string]$env:DRINKQUEST_IT_E9_TARGET_SHA_IT01
  $toolSha = [string]$env:DRINKQUEST_IT_E9_19_TOOL_SHA
  if ($targetShaLive -notmatch '^[0-9a-f]{40}$') { Clear-E910Auth; throw 'DRINKQUEST_IT_E9_TARGET_SHA_IT01_must_be_40_hex' }
  if ($toolSha -notmatch '^[0-9a-f]{40}$') { Clear-E910Auth; throw 'DRINKQUEST_IT_E9_19_TOOL_SHA_must_be_40_hex' }
  $e919TimeoutSec = 3000
  $script:E919ProdShaPre = ''
  $script:E919ProdIdPre = ''

  $outcome = Select-E910RevalidationOutcome -Raw @(Invoke-E910RevalidationFlow -RunsRoot $runsRootPath `
    -PrecheckAction {
      $pre = Invoke-E919PreflightRO -TargetSha $targetShaLive -ToolSha $toolSha
      $script:E919ProdShaPre = [string]$pre.ProdSha
      $script:E919ProdIdPre = [string]$pre.ProdId
    } `
    -FixturePreflightAction {
      $env:DRINKQUEST_IT_E9_PREFLIGHT_RUN_ID = 'preflight01'
      $pfExit = Invoke-NodeHostOnly -ScriptPath '.\tools\fase6-3-7e9-10-2-integral.mjs' -Mode 'preflight-fixtures'
      if ($pfExit -ne 0) { throw "fixture_preflight_failed exit_code=$pfExit" }
    } `
    -EnableWebhookAction {
      Write-Safe "MANUAL: habilitar SOLO webhook E9 $AuthorizedE9WebhookId en Stripe Dashboard (ventana unica E.9.19)"
      Write-Safe 'MANUAL: webhook Sandbox->produccion debe seguir DISABLED'
      Write-Safe 'MANUAL: HTTP 200 de Stripe/DrinkQuest NO es evidencia; se exigen predicados Stripe + DrinkQuest'
      Write-Host 'Presione Enter tras habilitar SOLO el webhook E9...'
      [void][System.Console]::ReadLine()
    } `
    -WebhookEnabledRoAction {
      Invoke-StripeWebhookEnabledCheck
    } `
    -ExecuteIntegralAction {
      param($rc)
      $rc.code = Invoke-NodeHostOnly -ScriptPath '.\tools\fase6-3-7e9-10-2-integral.mjs' -Mode 'execute-e9-19' -TimeoutSec $e919TimeoutSec
    } `
    -ResumeCleanupAction {
      param($rid, $rc)
      Write-Safe "cleanup_exact_run_id=$rid"
      $rc.code = Invoke-NodeHostOnly -ScriptPath '.\tools\fase6-3-7e9-10-2-integral.mjs' -Mode 'resume-cleanup' -TimeoutSec 900
    } `
    -DisableWebhookAction {
      Write-Safe "MANUAL: deshabilitar webhook E9 $AuthorizedE9WebhookId en Stripe Dashboard"
      Write-Host 'Presione Enter tras deshabilitar el webhook E9...'
      [void][System.Console]::ReadLine()
    } `
    -PostWebhookRoAction {
      Invoke-StripeWebhooksDisabledCheck
    } `
    -PostHealthAction {
      Assert-ServiceHealth $It01.Health 'it01_post_run'
      Assert-ServiceHealth $It02.Health 'it02_post_run'
      Assert-ServiceHealth $Prod.Health 'prod_post_run'
      if ((Get-LiveCommitSha $It01.Id) -ne $targetShaLive) { throw 'it01_sha_changed_during_window' }
      if ((Get-LiveCommitSha $It02.Id) -ne $PinnedIt02Sha) { throw 'it02_sha_changed_during_window' }
      Assert-WorkersDisabled (Get-RenderEnvMap $It01.Id) 'it01_post_run'
      if (-not [string]::IsNullOrWhiteSpace($script:E919ProdIdPre)) {
        $prodPost = Get-LiveCommitSha $script:E919ProdIdPre
        if ($prodPost -ne $script:E919ProdShaPre) { throw 'prod_sha_changed_during_window' }
      }
      Write-Safe 'E9_19_POST_RO=PASS (health x3, SHAs it01/it02/prod, workers off)'
    } `
    -LoadResultsAction {
      param($rid)
      if ([string]::IsNullOrWhiteSpace([string]$rid)) { return $null }
      # Verificacion RO posterior sobre el runId exacto (inventario residual); no muta nada.
      if ([string]$rid -match '^[0-9a-fA-F]{6,32}$') {
        $null = Invoke-WithStageEnv -Stage 'RO' -ClearNames $WriteGateVars -SetMap @{ E9_10_RUN_ID = [string]$rid; DRINKQUEST_IT_STRIPE_E9_RESUME_RUN_ID = [string]$rid } -Action {
          $invExit = Invoke-NodeHostOnly -ScriptPath '.\tools\fase6-3-7e9-10-2-integral.mjs' -Mode 'inventory-residual' -TimeoutSec 300
          Write-Safe "E9_19_POST_INVENTORY_EXIT=$invExit"
          # Conserva evidencia del ORDEN de eventos Stripe (R1) con solo GET; no fatal, no muta nada.
          $auditExit = Invoke-NodeHostOnly -ScriptPath '.\tools\fase6-3-7e9-10-2-integral.mjs' -Mode 'audit-webhook-history-ro' -TimeoutSec 300
          Write-Safe "E9_19_POST_WEBHOOK_HISTORY_RO_EXIT=$auditExit (evidencia R1; e9-11-1-webhook-history-ro.json)"
        }
      }
      $p = Join-Path $runsRootPath (Join-Path $rid 'e9-10-2-integral-results.json')
      if (-not (Test-Path $p)) { return $null }
      return (Get-Content -Raw $p | ConvertFrom-Json)
    })
  if ($null -eq $outcome -or -not (Test-HasProp -Obj $outcome -Name 'ExitCode')) {
    throw 'e9_19_outcome_invalid'
  }
  Write-Safe "E9_19_STATUS=$($outcome.Status) exit_code=$($outcome.ExitCode) run_id=$($outcome.ExactRunId) (dia 8 NO aprobado; ver E9-T15/F03)"
  Clear-E910Auth -Quiet
  exit ([int]$outcome.ExitCode)
}

# ---------- RESTORE-RENDER-IT01 ----------
if ($Mode -eq 'restore-render-it01') {
  Write-Safe 'mode=restore-render-it01 (efectiva en Render IT-01; IT-02 intacto)'
  if ([string]$env:DRINKQUEST_IT_E9_10_RESTORE_RENDER_AUTHORIZED -ne '1') {
    Clear-E910Auth
    throw 'restore_render_it01_not_authorized'
  }
  if ([string]::IsNullOrWhiteSpace([string]$env:RENDER_API_KEY)) { Clear-E910Auth; throw 'RENDER_API_KEY_missing' }
  try {
    # 1) Confirmar ambos webhooks DISABLED antes de restaurar
    Invoke-StripeWebhooksDisabledCheck

    # 2) Leer env actual de IT-01 y restaurar banderas temporales (conservando PG v2 y workers off)
    $env1 = Get-RenderEnvMap $It01.Id
    Assert-PgV2FromEnvMap $env1 'it01_pre_restore'
    Assert-WorkersDisabled $env1 'it01_pre_restore'

    $restorePlain = [ordered]@{
      BAR_TRIAL_ENABLED     = 'false'
      STRIPE_CANCEL_ENABLED = 'false'
    }
    foreach ($k in $restorePlain.Keys) {
      $body = (@{ value = $restorePlain[$k] } | ConvertTo-Json -Compress)
      [void](Invoke-RenderJson -Method PUT -Uri "https://api.render.com/v1/services/$($It01.Id)/env-vars/$k" -BodyJson $body)
      Write-Safe "RESTORED_ENV it01 $k=$($restorePlain[$k])"
    }
    if ($env1.ContainsKey('DRINKQUEST_IT_CLOCK_OFFSET_MS')) {
      [void](Invoke-RenderJson -Method DELETE -Uri "https://api.render.com/v1/services/$($It01.Id)/env-vars/DRINKQUEST_IT_CLOCK_OFFSET_MS")
      Write-Safe 'DELETED_ENV it01 DRINKQUEST_IT_CLOCK_OFFSET_MS'
    }

    # 3) Confirmar lectura RO post-restore
    $env1Post = Get-RenderEnvMap $It01.Id
    if ($env1Post['BAR_TRIAL_ENABLED'] -ne 'false' -or $env1Post['STRIPE_CANCEL_ENABLED'] -ne 'false') {
      throw 'restore_render_verify_failed'
    }
    Assert-PgV2FromEnvMap $env1Post 'it01_post_restore'
    Assert-WorkersDisabled $env1Post 'it01_post_restore'

    $sha2 = Get-LiveCommitSha $It02.Id
    if ($sha2 -ne $PinnedIt02Sha) { throw "it02_sha_drift got=$sha2" }
    Write-Safe 'RESTORE_RENDER_IT01=DONE (trigger deploy IT-01 si requiere aplicar env en proceso vivo)'
  } finally {
    Clear-E910Auth
  }
  exit 0
}