# Diagnóstico OFFLINE REDIS_URL — Fase 6.3.3D
# No imprime secretos. No conecta a Redis. No lee archivos .env del repo.
#
# Uso:
#   powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\redis-url-offline-diagnose.ps1
#   (pedirá pegar el valor; la entrada no se ecoea completa en el script)
#
# O bien:
#   $env:DRINKQUEST_REDIS_URL_DIAG = '...'   # pegar desde Render
#   powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\redis-url-offline-diagnose.ps1 -UseEnv
#   Remove-Item Env:DRINKQUEST_REDIS_URL_DIAG

param(
  [switch]$UseEnv
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
if (-not (Test-Path (Join-Path $root 'tools\redis-url-offline-diagnose.mjs'))) {
  $root = $PSScriptRoot + '\..'
}

Set-Location $root

if (-not $UseEnv) {
  Write-Host 'Pegue REDIS_URL de Render y pulse Enter (no se mostrará en el informe):'
  $secure = Read-Host -AsSecureString
  $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
  try {
    $env:DRINKQUEST_REDIS_URL_DIAG = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)
  } finally {
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) | Out-Null
  }
}

if (-not $env:DRINKQUEST_REDIS_URL_DIAG) {
  Write-Error 'DRINKQUEST_REDIS_URL_DIAG vacío. Use -UseEnv tras exportar la variable, o pegue el valor cuando se solicite.'
}

try {
  node .\tools\redis-url-offline-diagnose.mjs
  $code = $LASTEXITCODE
} finally {
  Remove-Item Env:DRINKQUEST_REDIS_URL_DIAG -ErrorAction SilentlyContinue
}

exit $code
