/**
 * Reloj de aplicación DrinkQuest.
 * Offset IT solo con DRINKQUEST_IT_CLOCK_ENABLED=1 y nunca en producción
 * salvo flag explícito de emergencia (no usar en prod real).
 */
export function isItAppClockEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (String(env.DRINKQUEST_IT_CLOCK_ENABLED || '').trim() !== '1') return false;
  const nodeEnv = String(env.NODE_ENV || '').toLowerCase();
  if (nodeEnv === 'production') {
    return String(env.DRINKQUEST_IT_ALLOW_PROD_CLOCK || '').trim() === '1';
  }
  return true;
}

export function resolveAppNow(
  env: NodeJS.ProcessEnv = process.env,
  wallNow: Date = new Date(),
): Date {
  if (!isItAppClockEnabled(env)) return wallNow;
  const raw = String(env.DRINKQUEST_IT_CLOCK_OFFSET_MS || '0').trim();
  const offset = Number.parseInt(raw, 10);
  if (!Number.isFinite(offset) || offset === 0) return wallNow;
  // Límite de seguridad: ±400 días
  const max = 400 * 24 * 60 * 60 * 1000;
  const clamped = Math.max(-max, Math.min(max, offset));
  return new Date(wallNow.getTime() + clamped);
}
