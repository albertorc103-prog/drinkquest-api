import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import {
  InjectThrottlerOptions,
  InjectThrottlerStorage,
  ThrottlerGuard,
  ThrottlerModuleOptions,
  ThrottlerStorage,
} from '@nestjs/throttler';
import type { ThrottlerRequest } from '@nestjs/throttler/dist/throttler.guard.interface';
import type { Request } from 'express';
import { verify as jwtVerify } from 'jsonwebtoken';
import { resolveThrottleTrackerParts } from '../http/client-ip.util';

type ThrottleReq = Request & {
  user?: { sub?: string };
  body?: { email?: unknown };
};

/**
 * SEC-7A-04: límites independientes por IP y por cuenta/sesión.
 * - Siempre incrementa tracker IP (hops confiables).
 * - Si hay JWT access válido o email de auth en body, incrementa tracker de cuenta aparte.
 * Cambiar email no evade IP; cambiar IP no evade cuenta.
 *
 * Nota de orden: APP_GUARD corre antes que JwtAuthGuard de ruta; por eso se
 * valida el Bearer aquí solo para la clave de throttle (sin alterar auth).
 */
@Injectable()
export class AppThrottlerGuard extends ThrottlerGuard {
  constructor(
    @InjectThrottlerOptions() options: ThrottlerModuleOptions,
    @InjectThrottlerStorage() storageService: ThrottlerStorage,
    reflector: Reflector,
    private readonly config: ConfigService,
  ) {
    super(options, storageService, reflector);
  }

  protected async handleRequest(requestProps: ThrottlerRequest): Promise<boolean> {
    const { context, limit, ttl, throttler, blockDuration, generateKey } = requestProps;
    const { req, res } = this.getRequestResponse(context);
    const ignoreUserAgents =
      throttler.ignoreUserAgents ?? (this as any).commonOptions?.ignoreUserAgents;
    if (Array.isArray(ignoreUserAgents)) {
      for (const pattern of ignoreUserAgents) {
        if (pattern.test(req.headers['user-agent'])) {
          return true;
        }
      }
    }

    const hops = this.config.get<number>('app.trustProxyHops', 0);
    const validatedUserId = this.tryValidatedAccessUserId(req as ThrottleReq);
    const parts = resolveThrottleTrackerParts(req as ThrottleReq, hops, {
      validatedUserId,
    });
    const trackers = [parts.ipTracker];
    if (parts.accountTracker) trackers.push(parts.accountTracker);

    const throttlerName = throttler.name ?? 'default';
    const getThrottlerSuffix = (name: string) => (name === 'default' ? '' : `-${name}`);
    const setHeaders =
      throttler.setHeaders ?? (this as any).commonOptions?.setHeaders ?? true;

    let lastHits = 0;
    let lastExpire = 0;

    for (const tracker of trackers) {
      const key = generateKey(context, tracker, throttlerName);
      const { totalHits, timeToExpire, isBlocked, timeToBlockExpire } =
        await this.storageService.increment(key, ttl, limit, blockDuration, throttlerName);
      lastHits = totalHits;
      lastExpire = timeToExpire;
      if (isBlocked) {
        if (setHeaders) {
          res.header(`Retry-After${getThrottlerSuffix(throttlerName)}`, timeToBlockExpire);
        }
        await this.throwThrottlingException(context, {
          limit,
          ttl,
          key,
          tracker,
          totalHits,
          timeToExpire,
          isBlocked,
          timeToBlockExpire,
        });
      }
    }

    if (setHeaders) {
      res.header(
        `${this.headerPrefix}-Limit${getThrottlerSuffix(throttlerName)}`,
        limit,
      );
      res.header(
        `${this.headerPrefix}-Remaining${getThrottlerSuffix(throttlerName)}`,
        Math.max(0, limit - lastHits),
      );
      res.header(
        `${this.headerPrefix}-Reset${getThrottlerSuffix(throttlerName)}`,
        lastExpire,
      );
    }
    return true;
  }

  /** JWT access verificado (HS256); ignore refresh / inválidos. */
  private tryValidatedAccessUserId(req: ThrottleReq): string | null {
    if (typeof req.user?.sub === 'string' && req.user.sub.trim()) {
      return req.user.sub.trim();
    }
    const auth = req.headers?.authorization;
    if (typeof auth !== 'string') return null;
    const match = /^Bearer\s+(\S+)$/i.exec(auth.trim());
    if (!match) return null;
    try {
      const secret = this.config.get<string>('auth.accessSecret');
      if (!secret) return null;
      const payload = jwtVerify(match[1], secret, { algorithms: ['HS256'] }) as {
        sub?: unknown;
        type?: unknown;
      };
      if (payload.type === 'refresh') return null;
      if (typeof payload.sub === 'string' && payload.sub.trim()) return payload.sub.trim();
    } catch {
      return null;
    }
    return null;
  }
}
