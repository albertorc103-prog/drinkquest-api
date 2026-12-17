#Requires -Version 5.1
<#
.SYNOPSIS
  E.9.8 — Preparación / ejecución controlada de revocación drinkquest_test vía API Render.

.DESCRIPTION
  -Prepare: plan offline (sin mutar).
  -OpenIp32: ventana temporal CIDR operador /32 (requiere auth; reemplaza allowlist — documentar cierre).
  -CloseIpAllowList: limpia allowlist externa (bloquea externo).
  -RevokeCredential: DELETE /postgres/{id}/credentials/drinkquest_test (no DROP USER SQL).

  Nunca 0.0.0.0/0. Nunca restaura drinkquest_test. StrictMode ON.
#>
param(
  [switch]$Prepare,
  [switch]$OpenIp32,
  [switch]$CloseIpAllowList,
  [switch]$RevokeCredential,
  [string]$OperatorCidr = '',
  [string]$PostgresId = ''
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
Set-Location 'C:\Users\Beto\Documents\vesper\backend'

$LegacyUser = 'drinkquest_test'
$ActiveUser = 'drinkquest_test_v2'
$DefaultPostgresId = 'dpg-dc70vra9lscs73br5j0g-a'

function Write-Safe([string]$Message) { Write-Host "[e9.8-pg-revoke] $Message" }

function Test-HasProp {
  param([Parameter(Mandatory = $true)]$Object, [Parameter(Mandatory = $true)][string]$Name)
  if ($null -eq $Object) { return $false }
  return [bool]($Object.PSObject.Properties.Name -contains $Name)
}

function Get-OptionalProp {
  param([Parameter(Mandatory = $true)]$Object, [Parameter(Mandatory = $true)][string]$Name, $Default = $null)
  if (-not (Test-HasProp -Object $Object -Name $Name)) { return $Default }
  return $Object.$Name
}

$modeCount = @($Prepare, $OpenIp32, $CloseIpAllowList, $RevokeCredential) | Where-Object { $_ } | Measure-Object | Select-Object -ExpandProperty Count
if ($modeCount -ne 1) {
  throw 'Indique exactamente uno: -Prepare | -OpenIp32 | -CloseIpAllowList | -RevokeCredential'
}

$pgId = if (-not [string]::IsNullOrWhiteSpace($PostgresId)) {
  $PostgresId.Trim()
} elseif (-not [string]::IsNullOrWhiteSpace($env:DRINKQUEST_IT_POSTGRES_ID)) {
  [string]$env:DRINKQUEST_IT_POSTGRES_ID
} else {
  $DefaultPostgresId
}

if ($Prepare) {
  Write-Safe 'mode=pg-revoke-prepare'
  Write-Safe "POSTGRES_ID=$pgId"
  Write-Safe "LEGACY_USER=$LegacyUser"
  Write-Safe "ACTIVE_USER=$ActiveUser"
  Write-Safe 'MECHANISM=DELETE https://api.render.com/v1/postgres/{postgresId}/credentials/drinkquest_test'
  Write-Safe 'SQL_DROP_USER=FORBIDDEN'
  Write-Safe 'OBJECTS_UNTOUCHED=1'
  Write-Safe 'IP_ALLOW_0_0_0_0=FORBIDDEN'
  Write-Safe 'IP_WINDOW=operator_public_ip/32 explicit auth then mandatory close'
  Write-Safe 'PREFER=session_check_without_external_if_possible'
  Write-Safe 'GO_REVOKE_GATE=fase6-3-7e9-8-pg-session-check.mjs check → GO_REVOKE=1'
  Write-Safe 'NEVER_RESTORE_LEGACY=1'
  node .\tools\fase6-3-7e9-8-pg-session-check.mjs offline
  if ($LASTEXITCODE -ne 0) { throw 'pg_session_offline_failed' }
  Write-Safe 'GO_PREPARE=PASS'
  Write-Safe 'NEXT=pg-session-check (RO) → si GO_REVOKE=1 → -RevokeCredential con DRINKQUEST_IT_PG_REVOKE_AUTHORIZED=1'
  exit 0
}

if ([string]::IsNullOrWhiteSpace($env:RENDER_API_KEY)) { throw 'RENDER_API_KEY ausente' }

$headers = @{
  Authorization  = "Bearer $($env:RENDER_API_KEY)"
  Accept         = 'application/json'
  'Content-Type' = 'application/json'
}

function Get-Json($method, $uri, $body) {
  if ($null -eq $body) {
    return (Invoke-WebRequest -Method $method -Uri $uri -Headers $headers -UseBasicParsing).Content | ConvertFrom-Json
  }
  return (Invoke-WebRequest -Method $method -Uri $uri -Headers $headers -Body $body -UseBasicParsing).Content | ConvertFrom-Json
}

function Assert-PostgresIdentity([string]$Id) {
  $pg = Get-Json GET "https://api.render.com/v1/postgres/$Id" $null
  $name = [string](Get-OptionalProp -Object $pg -Name 'name' -Default '')
  $status = [string](Get-OptionalProp -Object $pg -Name 'status' -Default '')
  Write-Safe "POSTGRES_OK id=$Id name=$name status=$status"
  if ($name -match '(?i)prod' -and $name -notmatch '(?i)integration|test') {
    throw 'postgres_name_looks_like_prod'
  }
  return $pg
}

function Get-IpAllowList([string]$Id) {
  $pg = Assert-PostgresIdentity $Id
  $list = Get-OptionalProp -Object $pg -Name 'ipAllowList' -Default @()
  $out = @()
  foreach ($row in @($list)) {
    $cidr = [string](Get-OptionalProp -Object $row -Name 'cidrBlock' -Default '')
    $desc = [string](Get-OptionalProp -Object $row -Name 'description' -Default '')
    if ($cidr -eq '0.0.0.0/0') { throw 'existing_allowlist_contains_0_0_0_0_abort' }
    if ($cidr) {
      Write-Safe "ALLOWLIST_ENTRY cidr=$cidr desc=$desc"
      $out += @{ cidrBlock = $cidr; description = $desc }
    }
  }
  return ,$out
}

function Set-IpAllowList([string]$Id, $Entries) {
  foreach ($e in @($Entries)) {
    if ([string]$e.cidrBlock -eq '0.0.0.0/0') { throw 'refuse_0_0_0_0' }
  }
  $body = @{ ipAllowList = @($Entries) } | ConvertTo-Json -Depth 5 -Compress
  $null = Get-Json PATCH "https://api.render.com/v1/postgres/$Id" $body
  Write-Safe "ALLOWLIST_UPDATED count=$(@($Entries).Count)"
}

if ($OpenIp32) {
  Write-Safe 'mode=open-ip-32'
  if ([string]$env:DRINKQUEST_IT_PG_FIREWALL_AUTHORIZED -ne '1') {
    throw 'pg_firewall_not_authorized'
  }
  $cidr = if ($OperatorCidr) { $OperatorCidr.Trim() } else { [string]$env:DRINKQUEST_IT_OPERATOR_CIDR }
  if ($cidr -notmatch '^\d{1,3}(\.\d{1,3}){3}/32$') {
    throw 'operator_cidr_must_be_exact_ipv4_slash32'
  }
  if ($cidr -eq '0.0.0.0/0') { throw 'refuse_0_0_0_0' }
  try {
    $null = Assert-PostgresIdentity $pgId
    # Reemplazo completo: solo /32 del operador (acceso externo mínimo).
    Set-IpAllowList $pgId @(
      @{ cidrBlock = $cidr; description = 'e9.8-operator-temp-32' }
    )
    Write-Safe 'OPEN_IP32=DONE'
    Write-Safe 'MANDATORY_NEXT=CloseIpAllowList tras session-check'
  } finally {
    Remove-Item Env:DRINKQUEST_IT_PG_FIREWALL_AUTHORIZED -ErrorAction SilentlyContinue
  }
  exit 0
}

if ($CloseIpAllowList) {
  Write-Safe 'mode=close-ip-allowlist'
  if ([string]$env:DRINKQUEST_IT_PG_FIREWALL_AUTHORIZED -ne '1') {
    throw 'pg_firewall_close_not_authorized'
  }
  try {
    $null = Assert-PostgresIdentity $pgId
    # Lista vacía = sin acceso externo (docs Render).
    Set-IpAllowList $pgId @()
    Write-Safe 'CLOSE_IP_ALLOWLIST=DONE external_blocked=1'
  } finally {
    Remove-Item Env:DRINKQUEST_IT_PG_FIREWALL_AUTHORIZED -ErrorAction SilentlyContinue
  }
  exit 0
}

if ($RevokeCredential) {
  Write-Safe 'mode=revoke-credential'
  if ([string]$env:DRINKQUEST_IT_PG_REVOKE_AUTHORIZED -ne '1') {
    throw 'pg_revoke_not_authorized'
  }
  if ([string]$env:DRINKQUEST_IT_PG_GO_REVOKE -ne '1') {
    throw 'GO_REVOKE_flag_required (exportar solo tras session-check PASS)'
  }
  try {
    $null = Assert-PostgresIdentity $pgId
    # Listar credenciales (sin secretos)
    try {
      $creds = Get-Json GET "https://api.render.com/v1/postgres/$pgId/credentials" $null
      foreach ($row in @($creds)) {
        $c = if (Test-HasProp -Object $row -Name 'postgresUser') { $row.postgresUser } else { $row }
        $uname = [string](Get-OptionalProp -Object $c -Name 'username' -Default (Get-OptionalProp -Object $c -Name 'name' -Default ''))
        if ($uname) { Write-Safe "CREDENTIAL_PRESENT username=$uname" }
      }
    } catch {
      Write-Safe "CREDENTIAL_LIST_WARN $($_.Exception.Message)"
    }
    $uri = "https://api.render.com/v1/postgres/$pgId/credentials/$([uri]::EscapeDataString($LegacyUser))"
    Write-Safe "REVOKE_REQUEST method=DELETE user=$LegacyUser value_printed=0"
    $resp = Invoke-WebRequest -Method DELETE -Uri $uri -Headers $headers -UseBasicParsing
    Write-Safe "REVOKE_HTTP=$([int]$resp.StatusCode)"
    if ([int]$resp.StatusCode -notin @(200, 204)) {
      throw "revoke_unexpected_status $($resp.StatusCode)"
    }
    Write-Safe 'REVOKE_LEGACY_CREDENTIAL=DONE'
    Write-Safe 'ACTIVE_USER_KEPT=drinkquest_test_v2'
    Write-Safe 'SQL_DROP_USER=not_used'
  } finally {
    Remove-Item Env:DRINKQUEST_IT_PG_REVOKE_AUTHORIZED -ErrorAction SilentlyContinue
    Remove-Item Env:DRINKQUEST_IT_PG_GO_REVOKE -ErrorAction SilentlyContinue
  }
  exit 0
}
