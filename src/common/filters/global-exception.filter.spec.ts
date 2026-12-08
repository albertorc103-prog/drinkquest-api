import {
  BadRequestException,
  ForbiddenException,
  HttpStatus,
} from '@nestjs/common';
import { WsException } from '@nestjs/websockets';
import { AppException } from '../errors/app-exception';
import { GlobalExceptionFilter } from './global-exception.filter';

function mockHttpHost(exceptionPath = '/api/v1/auth/login') {
  const json = jest.fn();
  const status = jest.fn(() => ({ json }));
  const response = { status };
  const request = {
    path: exceptionPath,
    method: 'POST',
    requestId: 'req-test-1',
    user: { sub: 'user-1', role: 'USER' },
  };
  const host = {
    getType: () => 'http',
    switchToHttp: () => ({
      getRequest: () => request,
      getResponse: () => response,
    }),
    switchToWs: () => {
      throw new TypeError('should not switchToWs on http');
    },
  };
  return { host, request, response, status, json };
}

function mockWsHost() {
  const emit = jest.fn();
  const client = { emit };
  const host = {
    getType: () => 'ws',
    switchToHttp: () => {
      throw new TypeError('Cannot read properties of undefined (reading path)');
    },
    switchToWs: () => ({
      getClient: () => client,
      getPattern: () => 'join_room',
    }),
  };
  return { host, client, emit };
}

describe('GlobalExceptionFilter (SEC-7A-12)', () => {
  const filter = new GlobalExceptionFilter();

  it('HTTP BadRequest conserva código/mensaje de negocio', () => {
    const { host, status, json } = mockHttpHost();
    filter.catch(new BadRequestException('Código inválido o expirado'), host as any);
    expect(status).toHaveBeenCalledWith(HttpStatus.BAD_REQUEST);
    expect(json).toHaveBeenCalledWith(
      expect.objectContaining({
        message: 'Código inválido o expirado',
        requestId: 'req-test-1',
      }),
    );
  });

  it('HTTP AppException preserva code de negocio y sanitiza details sensibles', () => {
    const { host, status, json } = mockHttpHost('/api/v1/qr/sessions');
    filter.catch(
      new AppException('QR_INVALID', 'Sesión QR no válida', HttpStatus.CONFLICT, {
        retry: false,
        password: 'should-not-leak',
      }),
      host as any,
    );
    expect(status).toHaveBeenCalledWith(HttpStatus.CONFLICT);
    const payload = json.mock.calls[0][0];
    expect(payload.code).toBe('QR_INVALID');
    expect(payload.message).toBe('Sesión QR no válida');
    expect(payload.details.retry).toBe(false);
    expect(payload.details.password).toBe('[REDACTED]');
  });

  it('HTTP 4xx correlaciona con userIdHash (no UUID en claro)', () => {
    const { host } = mockHttpHost();
    const warnSpy = jest.spyOn((filter as any).logger, 'warn');
    filter.catch(new BadRequestException('Código inválido o expirado'), host as any);
    const logged = String(warnSpy.mock.calls[0]?.[0] ?? '');
    expect(logged).toContain('userIdHash');
    expect(logged).not.toContain('"userId":"user-1"');
    warnSpy.mockRestore();
  });

  it('HTTP error inesperado (Prisma) → 500 genérico sin stack ni mensaje interno', () => {
    const { host, status, json } = mockHttpHost();
    const prismaErr = Object.assign(new Error('Invalid `prisma.user.findUnique()` invocation'), {
      code: 'P2025',
      name: 'PrismaClientKnownRequestError',
      stack: 'Error: secret stack\n    at Object',
    });
    filter.catch(prismaErr, host as any);
    expect(status).toHaveBeenCalledWith(HttpStatus.INTERNAL_SERVER_ERROR);
    const payload = json.mock.calls[0][0];
    expect(payload.message).toBe('Ha ocurrido un error inesperado.');
    expect(JSON.stringify(payload)).not.toContain('prisma.user');
    expect(JSON.stringify(payload)).not.toContain('secret stack');
    expect(payload.stack).toBeUndefined();
  });

  it('contexto WS no llama switchToHttp (sin TypeError) y emite exception', () => {
    const { host, emit } = mockWsHost();
    expect(() =>
      filter.catch(new ForbiddenException('No eres participante de esta sala'), host as any),
    ).not.toThrow();
    expect(emit).toHaveBeenCalledWith(
      'exception',
      expect.objectContaining({
        status: 'error',
        code: 'HTTP_403',
        message: expect.stringContaining('participante'),
      }),
    );
  });

  it('WS WsException preserva code de negocio', () => {
    const { host, emit } = mockWsHost();
    filter.catch(
      new WsException({ code: 'SESSION_REVOKED', message: 'Sesión revocada' }),
      host as any,
    );
    expect(emit).toHaveBeenCalledWith(
      'exception',
      expect.objectContaining({
        code: 'SESSION_REVOKED',
        message: 'Sesión revocada',
      }),
    );
  });

  it('WS error inesperado → mensaje genérico', () => {
    const { host, emit } = mockWsHost();
    filter.catch(new Error('redis://:secret@host exploded'), host as any);
    expect(emit).toHaveBeenCalledWith(
      'exception',
      expect.objectContaining({
        code: 'WS_INTERNAL_ERROR',
        message: 'Ha ocurrido un error inesperado.',
      }),
    );
  });
});
