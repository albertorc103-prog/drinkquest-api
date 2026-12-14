#Requires -Version 5.1
# Consulta de solo lectura de logs IT alrededor de E6-W4. No imprime secretos.
$ErrorActionPreference = 'Stop'
if (-not $env:RENDER_API_KEY) { throw 'RENDER_API_KEY ausente' }
$headers = @{ Authorization = "Bearer $($env:RENDER_API_KEY)"; Accept = 'application/json' }
$services = @(
  @{ Name = 'IT01'; Id = 'srv-dccos7brjlhs739od40g' },
  @{ Name = 'IT02'; Id = 'srv-dcg06dks728c73eou7ug' }
)
$startIso = '2026-12-14T15:45:00Z'
$endIso = '2026-12-14T15:47:30Z'
$filters = @(
  'password_change',
  'password_reset',
  'logout_all',
  'ws_socket_evicted',
  'force_disconnect',
  'security_version',
  'change-password',
  'auth_logout'
)
foreach ($svcRef in $services) {
  $svc = (Invoke-WebRequest -Uri "https://api.render.com/v1/services/$($svcRef.Id)" -Headers $headers -UseBasicParsing).Content | ConvertFrom-Json
  $ownerId = [string]$svc.ownerId
  foreach ($text in $filters) {
    $uri = "https://api.render.com/v1/logs?ownerId=$([uri]::EscapeDataString($ownerId))&resource=$([uri]::EscapeDataString($svcRef.Id))&limit=50&direction=forward&startTime=$([uri]::EscapeDataString($startIso))&endTime=$([uri]::EscapeDataString($endIso))&text=$([uri]::EscapeDataString($text))"
    try {
      $obj = ((Invoke-WebRequest -Uri $uri -Headers $headers -UseBasicParsing).Content | ConvertFrom-Json)
      Write-Host "FILTER $($svcRef.Name) $text count=$(@($obj.logs).Count)"
      foreach ($lg in @($obj.logs)) {
        $m = [string]$lg.message
        $m = [regex]::Replace($m, '(?i)(redis|postgres)(ql)?://\S+', '$1://[REDACTED]')
        $m = [regex]::Replace($m, '(?i)bearer\s+\S+', 'Bearer [REDACTED]')
        if ($m.Length -gt 320) { $m = $m.Substring(0, 320) }
        Write-Host "LOG $($svcRef.Name) $($lg.timestamp) $m"
      }
    } catch {
      Write-Host "FILTER_ERR $($svcRef.Name) $text $($_.Exception.Message)"
    }
  }
}
Write-Host 'W4_LOGS_RO=DONE'
