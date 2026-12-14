#Requires -Version 5.1
# Recupera el inventario residual E.4 desde logs ya emitidos. Solo lectura. No imprime secretos.
$ErrorActionPreference = 'Stop'
if (-not $env:RENDER_API_KEY) { throw 'RENDER_API_KEY ausente' }
$headers = @{ Authorization = "Bearer $($env:RENDER_API_KEY)"; Accept = 'application/json' }
$id = 'srv-dccos7brjlhs739od40g'

function Get-Json($uri) {
  return (Invoke-WebRequest -Uri $uri -Headers $headers -UseBasicParsing).Content | ConvertFrom-Json
}

$svc = Get-Json "https://api.render.com/v1/services/$id"
if ([string]$svc.name -ne 'drinkquest-api-integration-test-01') { throw 'servicio_no_es_it01' }
$ownerId = [string]$svc.ownerId
$startIso = '2026-12-14T16:39:00.000Z'
$endIso = '2026-12-14T16:42:00.000Z'

foreach ($text in @('e4-residual', 'scan pattern=', 'live_patterns=', 'LIVE_RESIDUAL_AUDIT', 'residual_audit')) {
  $uri = "https://api.render.com/v1/logs?ownerId=$([uri]::EscapeDataString($ownerId))&resource=$([uri]::EscapeDataString($id))&limit=100&direction=forward&startTime=$([uri]::EscapeDataString($startIso))&endTime=$([uri]::EscapeDataString($endIso))&text=$([uri]::EscapeDataString($text))"
  try {
    $obj = Get-Json $uri
    $logs = @($obj.logs)
    Write-Host "LOGCOUNT $text $($logs.Count) hasMore=$($obj.hasMore)"
    foreach ($lg in $logs) {
      $m = [string]$lg.message
      $m = [regex]::Replace($m, '(?i)(redis|postgres)(ql)?://\S+', '$1://[REDACTED]')
      $m = [regex]::Replace($m, '(?i)(secret|password|token|authorization)=?\S+', '$1=[REDACTED]')
      if ($m.Length -gt 500) { $m = $m.Substring(0, 500) }
      Write-Host "LOG $($lg.timestamp) $m"
    }
  } catch {
    Write-Host "LOGERR $text $($_.Exception.Message)"
  }
}
Write-Host 'RESIDUAL_LOGS_RO=DONE'
