/**
 * Fallo fatal de arranque Nest — evita unhandledRejection en `bootstrap()`.
 * Sin PII/secretos: solo mensaje truncado.
 */
export function handleBootstrapRejection(err: unknown): void {
  const message =
    err instanceof Error ? err.message.slice(0, 500) : 'unknown_bootstrap_error';
  // console.* sanitizado en main vía installConsoleLogSanitizer (SEC-7A-12).
  console.error(JSON.stringify({ event: 'bootstrap_failed', error: message }));
  process.exit(1);
}
