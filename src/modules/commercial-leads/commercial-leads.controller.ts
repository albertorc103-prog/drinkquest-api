import { Body, Controller, Headers, Post } from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { CommercialLeadsService } from './commercial-leads.service';
import { CreateCommercialLeadDto } from './dto/create-commercial-lead.dto';

@ApiTags('commercial-leads')
@Controller('commercial-leads')
export class CommercialLeadsController {
  constructor(private readonly leads: CommercialLeadsService) {}

  @Post()
  @Throttle({ default: { limit: 5, ttl: 600_000 } })
  @ApiOperation({
    summary: 'Registrar solicitud comercial desde la web (público)',
    description:
      'No crea usuarios BAR ni suscripciones. Respuesta mínima `{ received: true }`. ' +
      'Honeypot `website`: si viene relleno, responde éxito sin persistir. ' +
      'CAPTCHA/Turnstile: pendiente de decisión; no configurado en esta fase.',
  })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description: 'Clave de idempotencia del cliente (máx. 128). Si se omite, se deriva del contenido del día UTC.',
  })
  submit(
    @Body() body: CreateCommercialLeadDto,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.leads.submitPublic(body, idempotencyKey);
  }
}
