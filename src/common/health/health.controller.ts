import { Controller, Get, HttpStatus, Res } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { HealthService } from './health.service';

/**
 * Health público (liveness/readiness operativo).
 * - Sin mailDetail / missingEnv / secretos.
 * - Sin Brevo en vivo por petición (solo config local de mail).
 * - Throttle holgado compatible con Render + wake-up Android.
 * Diagnóstico detallado: GET /admin/system/health (autorizado).
 */
@ApiTags('health')
@Controller('health')
export class HealthController {
  constructor(private readonly health: HealthService) {}

  @Get()
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  async check(@Res({ passthrough: true }) res: Response) {
    const body = await this.health.getPublicHealth();
    // Críticos caídos → 503; degradación opcional → 200 (Render no tumba el servicio).
    if (body.status === 'error') {
      res.status(HttpStatus.SERVICE_UNAVAILABLE);
    }
    return body;
  }
}
