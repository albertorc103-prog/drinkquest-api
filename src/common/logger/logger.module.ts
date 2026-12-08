import { Global, Module } from '@nestjs/common';
import { WinstonModule } from 'nest-winston';
import * as winston from 'winston';
import { redactSensitiveString, sanitizeForLog } from '../logging/log-sanitize.util';

/**
 * Formato Winston SEC-7A-12: sanitiza `message` y metadatos anidados en todos los niveles.
 * Nunca lanza (evita tumbar el pipeline de logs).
 */
export const sanitizeFormat = winston.format((info) => {
  try {
    if (typeof info.message === 'string') {
      info.message = redactSensitiveString(info.message);
    } else if (info.message != null) {
      info.message = sanitizeForLog(info.message) as never;
    }
    for (const key of Object.keys(info)) {
      if (key === 'level' || key === 'message' || key === 'timestamp' || key === 'ms') continue;
      info[key] = sanitizeForLog(info[key]) as never;
    }
  } catch {
    info.message = '[log_sanitize_failed]';
  }
  return info;
});

/** Construye transports; exportado para pruebas de producción vs non-prod. */
export function buildLoggerTransports(
  nodeEnv: string = (process.env.NODE_ENV ?? 'development').trim(),
): winston.transport[] {
  const consoleTransport = new winston.transports.Console({
    format: winston.format.combine(
      sanitizeFormat(),
      winston.format.timestamp(),
      winston.format.json(),
    ),
  });

  // Production (Render): solo stdout JSON — sin archivos locales de crecimiento ilimitado.
  if (nodeEnv === 'production') {
    return [consoleTransport];
  }

  // Desarrollo / test: archivos rotados (tope de tamaño y retención).
  const fileFormat = winston.format.combine(
    sanitizeFormat(),
    winston.format.timestamp(),
    winston.format.json(),
  );
  return [
    consoleTransport,
    new winston.transports.File({
      filename: 'logs/error.log',
      level: 'error',
      format: fileFormat,
      maxsize: 5 * 1024 * 1024,
      maxFiles: 3,
    }),
    new winston.transports.File({
      filename: 'logs/combined.log',
      format: fileFormat,
      maxsize: 10 * 1024 * 1024,
      maxFiles: 5,
    }),
  ];
}

@Global()
@Module({
  imports: [
    WinstonModule.forRoot({
      transports: buildLoggerTransports(),
    }),
  ],
  exports: [WinstonModule],
})
export class LoggerModule {}
