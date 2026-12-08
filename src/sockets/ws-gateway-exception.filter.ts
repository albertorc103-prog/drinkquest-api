import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  Logger,
} from '@nestjs/common';
import { WsException } from '@nestjs/websockets';
import type { Socket } from 'socket.io';
import { safeLogJson } from '../common/logging/log-sanitize.util';

/**
 * Filtro específico para `ChatGateway` (`contextType === 'ws'`).
 * Convierte `WsException` y `HttpException` en eventos Socket.IO `exception`
 * estructurados y sanitizados sin exponer trazas internas.
 */
@Catch(WsException, HttpException)
export class WsGatewayExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(WsGatewayExceptionFilter.name);

  catch(exception: WsException | HttpException, host: ArgumentsHost): void {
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
      if (typeof err === 'string' && err.trim().length > 0) {
        message = err;
      } else if (err && typeof err === 'object') {
        const typed = err as { code?: unknown; message?: unknown };
        if (typeof typed.code === 'string' && typed.code.trim().length > 0) {
          code = typed.code;
        }
        if (typeof typed.message === 'string' && typed.message.trim().length > 0) {
          message = typed.message;
        }
      }
    } else if (exception instanceof HttpException) {
      code = `HTTP_${exception.getStatus()}`;
      const res = exception.getResponse();
      if (typeof res === 'string' && res.trim().length > 0) {
        message = res;
      } else if (res && typeof res === 'object') {
        const typed = res as { code?: unknown; message?: string | string[] };
        // Preferir código de negocio (p. ej. AUTH_EMAIL_NOT_VERIFIED) sobre HTTP_403 genérico.
        if (typeof typed.code === 'string' && typed.code.trim().length > 0) {
          code = typed.code.trim();
        }
        const raw = typed.message;
        if (Array.isArray(raw) && raw.length > 0) {
          message = raw.join(', ');
        } else if (typeof raw === 'string' && raw.trim().length > 0) {
          message = raw;
        } else if (exception.message) {
          message = exception.message;
        }
      }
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
}
