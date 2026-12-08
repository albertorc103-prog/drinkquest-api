import type { CorsOptions } from '@nestjs/common/interfaces/external/cors-options.interface';

/** Orígenes típicos de desarrollo (localhost + emulador Android). Nunca en production. */
export const DEFAULT_DEV_CORS_ORIGINS = [
  'http://localhost:3000',
  'http://127.0.0.1:3000',
  'http://localhost:3001',
  'http://127.0.0.1:3001',
  'http://10.0.2.2:3000',
] as const;

/** Producción Render (Swagger UI y requests desde el mismo host de la API). */
export const DEFAULT_RENDER_API_ORIGIN = 'https://drinkquest-api.onrender.com';

/** Orígenes oficiales de la página web (Fase 6.1). También deben figurar en CORS_ORIGINS. */
export const DEFAULT_WEB_PROD_ORIGINS = [
  'https://drinkquest.app',
  'https://www.drinkquest.app',
] as const;

/** API custom domain (Swagger / same-site tools). */
export const DEFAULT_API_CUSTOM_ORIGIN = 'https://api.drinkquest.app';

/** Headers que el frontend estático puede enviar en preflight. */
export const CORS_ALLOWED_HEADERS = [
  'Authorization',
  'Content-Type',
  'Accept',
  'Idempotency-Key',
  'X-Request-Id',
] as const;

function stripTrailingSlash(value: string): string {
  return value.replace(/\/+$/, '');
}

/** Primer Origin válido de cabecera HTTP / handshake (string o array). */
export function normalizeRequestOriginHeader(
  origin: string | string[] | undefined | null,
): string | undefined {
  if (origin == null) return undefined;
  const first = Array.isArray(origin) ? origin[0] : origin;
  if (typeof first !== 'string') return undefined;
  const trimmed = stripTrailingSlash(first.trim());
  return trimmed || undefined;
}

/** Parsea lista separada por comas de orígenes CORS. */
export function parseCorsOrigins(raw: string): string[] {
  return raw
    .split(',')
    .map((s) => stripTrailingSlash(s.trim()))
    .filter(Boolean);
}

/**
 * True si el origen es de desarrollo / loopback / emulador.
 * Se usa para excluirlos de production aunque figuren en CORS_ORIGINS por error.
 */
export function isDevelopmentOrigin(origin: string): boolean {
  const raw = stripTrailingSlash(origin.trim());
  if (!raw || raw === '*') return true;
  try {
    const url = new URL(raw);
    const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '0.0.0.0' ||
      host === '::1' ||
      host === '10.0.2.2'
    ) {
      return true;
    }
    if (host.endsWith('.localhost') || host.endsWith('.local')) return true;
    return false;
  } catch {
    return true;
  }
}

export type MergeCorsOriginsOptions = {
  /** Si false, no incorpora localhost / 127.0.0.1 / 10.0.2.2 (production). */
  includeDevOrigins?: boolean;
  /**
   * Si true (production), elimina orígenes de desarrollo incluso si vienen
   * en CORS_ORIGINS / appPublicUrl de forma incorrecta.
   */
  stripDevelopmentOrigins?: boolean;
};

/**
 * Combina CORS_ORIGINS con orígenes autorizados (web oficial, API pública).
 * Orígenes de desarrollo solo si `includeDevOrigins` (nunca en production).
 */
export function mergeCorsOrigins(
  corsOriginsRaw: string,
  appPublicUrl?: string,
  options?: MergeCorsOriginsOptions,
): string[] {
  const includeDevOrigins = options?.includeDevOrigins === true;
  const stripDev = options?.stripDevelopmentOrigins === true;
  const merged = new Set<string>([
    ...(includeDevOrigins ? DEFAULT_DEV_CORS_ORIGINS : []),
    DEFAULT_RENDER_API_ORIGIN,
    DEFAULT_API_CUSTOM_ORIGIN,
    ...DEFAULT_WEB_PROD_ORIGINS,
    ...parseCorsOrigins(corsOriginsRaw),
  ]);
  if (appPublicUrl?.trim()) {
    merged.add(stripTrailingSlash(appPublicUrl.trim()));
  }
  merged.delete('*');

  if (stripDev) {
    for (const origin of [...merged]) {
      if (isDevelopmentOrigin(origin)) merged.delete(origin);
    }
  }

  return [...merged];
}

/**
 * Valida un Origin de petición (REST preflight, Socket.IO handshake) con el mismo
 * criterio que `buildCorsOptions`, sin lanzar en configuración inválida de producción.
 */
export function isAllowedRequestOrigin(
  origin: string | string[] | undefined | null,
  nodeEnv: string,
  corsOriginsRaw: string,
  appPublicUrl?: string,
): boolean {
  const trimmed = normalizeRequestOriginHeader(origin) ?? '';
  if (!trimmed) {
    return true;
  }

  const envOrigins = parseCorsOrigins(corsOriginsRaw);
  const isProduction = nodeEnv === 'production';
  const allowAll = envOrigins.length === 0 && !corsOriginsRaw.trim();

  if (!isProduction && (allowAll || envOrigins.includes('*'))) {
    return true;
  }

  if (isProduction && isDevelopmentOrigin(trimmed)) {
    return false;
  }

  const allowed = new Set(
    mergeCorsOrigins(corsOriginsRaw, appPublicUrl, {
      includeDevOrigins: !isProduction,
      stripDevelopmentOrigins: isProduction,
    }),
  );

  return allowed.has(trimmed);
}

/**
 * CORS para REST y Socket.IO.
 *
 * - Producción: allowlist exacta; sin localhost/loopback aunque estén en CORS_ORIGINS;
 *   sin comodín `*` con credentials. Sin Origin (Android) → permitido.
 * - Desarrollo: `*` o vacío → `origin: true`; con lista → merge + localhost.
 */
export function buildCorsOptions(
  nodeEnv: string,
  corsOriginsRaw: string,
  appPublicUrl?: string,
): CorsOptions {
  const envOrigins = parseCorsOrigins(corsOriginsRaw);
  const isProduction = nodeEnv === 'production';
  const allowAll = envOrigins.length === 0 && !corsOriginsRaw.trim();

  if (isProduction && envOrigins.includes('*')) {
    throw new Error(
      'CORS_ORIGINS wildcard * is not allowed in production when credentials are enabled.',
    );
  }
  if (isProduction && allowAll && !appPublicUrl?.trim()) {
    throw new Error(
      'CORS_ORIGINS must list explicit origins in production (e.g. https://drinkquest.app). Wildcard * is not allowed.',
    );
  }

  if (!isProduction && (allowAll || envOrigins.includes('*'))) {
    return {
      origin: true,
      credentials: true,
      methods: ['GET', 'HEAD', 'PUT', 'PATCH', 'POST', 'DELETE', 'OPTIONS'],
    };
  }

  const allowed = new Set(
    mergeCorsOrigins(corsOriginsRaw, appPublicUrl, {
      includeDevOrigins: !isProduction,
      stripDevelopmentOrigins: isProduction,
    }),
  );

  return {
    origin: (origin, callback) => {
      const normalized = normalizeRequestOriginHeader(origin);
      // Apps nativas y herramientas sin Origin no usan CORS del navegador.
      if (!normalized) {
        callback(null, true);
        return;
      }
      // Coincidencia exacta; en production también barrera contra loopback colado.
      if (isProduction && isDevelopmentOrigin(normalized)) {
        callback(null, false);
        return;
      }
      if (allowed.has(normalized)) {
        callback(null, true);
        return;
      }
      // Rechazo sin Error → no otorga cabeceras CORS (mitiga SEC-7A-14 parcial).
      callback(null, false);
    },
    credentials: true,
    methods: ['GET', 'HEAD', 'PUT', 'PATCH', 'POST', 'DELETE', 'OPTIONS'],
    allowedHeaders: [...CORS_ALLOWED_HEADERS],
  };
}

/** Opciones CORS para Socket.IO (mismo criterio que HTTP). */
export function buildSocketIoCorsOptions(
  nodeEnv: string,
  corsOriginsRaw: string,
  appPublicUrl?: string,
): { origin: CorsOptions['origin']; credentials: boolean } {
  const http = buildCorsOptions(nodeEnv, corsOriginsRaw, appPublicUrl);
  return {
    origin: http.origin,
    credentials: http.credentials ?? true,
  };
}
