import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
} from '@nestjs/common';
import { WsException } from '@nestjs/websockets';
import { Request, Response } from 'express';
import type { Socket } from 'socket.io';
import { sessionAuditFingerprint } from '../auth/session-security.util';
import { AppException } from '../errors/app-exception';
import { fallbackCode, inferDomain } from '../errors/error-code.util';
import { RequestContext } from '../http/request-context.interface';
import {
  safeLogJson,
  sanitizeClientDetails,
  sanitizeErrorForLog,
} from '../logging/log-sanitize.util';

/**
 * SEC-7A-12: filtro global HTTP-aware.
 * - Contexto `ws`: no llama `switchToHttp()` (evita TypeError); emite `exception` sanitizado.
 * - Cliente HTTP: sin stack traces ni mensajes Prisma/proveedor en 500.
 * - Logs siempre sanitizados.
 */
@Injectable()
@Catch()
export class GlobalExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(GlobalExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const contextType = host.getType<string>();
    if (contextType === 'ws') {
      this.handleWs(exception, host);
      return;
    }
    if (contextType !== 'http') {
      this.logger.warn(
        safeLogJson({
          event: 'exception_unhandled_context',
          contextType,
          error: sanitizeErrorForLog(exception),
        }),
      );
      return;
    }
    this.handleHttp(exception, host);
  }

  private handleWs(exception: unknown, host: ArgumentsHost): void {
    const ws = host.switchToWs();
    const client = ws.getClient<Socket | undefined>();
    const pattern =
      typeof (ws as { getPattern?: () => string }).getPattern === 'function'
        ? ws.getPattern()
        : 'unknown';

    let message = 'Operación no permitida';
    let code = 'WS_ERROR';

    if (exception instanceof WsException) {
      const err = exception.getError();
      if (typeof err === 'string' && err.trim()) {
        message = err;
      } else if (err && typeof err === 'object') {
        const typed = err as { code?: unknown; message?: unknown };
        if (typeof typed.code === 'string' && typed.code.trim()) code = typed.code;
        if (typeof typed.message === 'string' && typed.message.trim()) {
          message = typed.message;
        }
      }
    } else if (exception instanceof HttpException) {
      code = `HTTP_${exception.getStatus()}`;
      const res = exception.getResponse();
      if (typeof res === 'string' && res.trim()) {
        message = res;
      } else if (res && typeof res === 'object') {
        const raw = (res as { message?: string | string[]; code?: string }).message;
        if (typeof (res as { code?: string }).code === 'string') {
          code = (res as { code: string }).code;
        }
        if (Array.isArray(raw) && raw.length > 0) message = raw.join(', ');
        else if (typeof raw === 'string' && raw.trim()) message = raw;
        else if (exception.message) message = exception.message;
      }
    } else {
      // Errores inesperados (Prisma, etc.): genérico al cliente WS.
      code = 'WS_INTERNAL_ERROR';
      message = 'Ha ocurrido un error inesperado.';
      this.logger.error(
        safeLogJson({
          event: 'ws_unhandled_error',
          pattern,
          error: sanitizeErrorForLog(exception),
        }),
      );
    }

    this.logger.warn(
      safeLogJson({
        event: 'ws_event_rejected',
        pattern,
        code,
      }),
    );

    if (client && typeof client.emit === 'function') {
      client.emit('exception', {
        status: 'error',
        code,
        message,
      });
    }
  }

  private handleHttp(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const request = ctx.getRequest<Request & RequestContext>();
    const response = ctx.getResponse<Response>();

    const requestId = request.requestId ?? 'unknown';
    const timestamp = new Date().toISOString();
    const path = typeof request.path === 'string' ? request.path : '';
    const domain = inferDomain(path);

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let code = fallbackCode(status, domain);
    let message = 'Ha ocurrido un error inesperado.';
    let details: Record<string, unknown> = {};

    if (exception instanceof AppException) {
      status = exception.getStatus();
      code = exception.code;
      message = (exception.getResponse() as { message?: string })?.message ?? exception.message;
      details = sanitizeClientDetails(exception.details ?? {});
    } else if (exception instanceof HttpException) {
      status = exception.getStatus();
      const res = exception.getResponse() as
        | string
        | { code?: string; message?: string | string[]; details?: Record<string, unknown> };
      code = typeof res === 'object' && res?.code ? res.code : fallbackCode(status, domain);
      const rawMessage =
        typeof res === 'object' && res?.message ? res.message : exception.message;
      message = Array.isArray(rawMessage) ? rawMessage.join(', ') : rawMessage || message;
      details =
        typeof res === 'object' && res?.details
          ? sanitizeClientDetails(res.details)
          : {};
    } else {
      // Prisma / proveedor / TypeError: genérico al cliente; detalle solo en log.
      status = HttpStatus.INTERNAL_SERVER_ERROR;
      code = fallbackCode(status, domain);
      message = 'Ha ocurrido un error inesperado.';
      details = {};
    }

    const payload = {
      code,
      message,
      details,
      timestamp,
      requestId,
    };

    const safeError = sanitizeErrorForLog(exception);
    if (status >= 500) {
      this.logger.error(
        safeLogJson({
          event: 'request_error',
          requestId,
          path,
          method: request.method,
          statusCode: status,
          code,
          error: safeError,
        }),
      );
    } else {
      this.logger.warn(
        safeLogJson({
          event: 'request_fail',
          requestId,
          path,
          method: request.method,
          statusCode: status,
          code,
          userIdHash: request.user?.sub
            ? sessionAuditFingerprint(request.user.sub)
            : undefined,
          role: request.user?.role,
        }),
      );
    }

    response.status(status).json(payload);
  }
}
