import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { SyncBarSubscriptionDto } from './sync-bar-subscription.dto';

async function errorsFor(body: Record<string, unknown>) {
  const dto = plainToInstance(SyncBarSubscriptionDto, body);
  return validate(dto, { whitelist: true, forbidNonWhitelisted: true });
}

describe('SyncBarSubscriptionDto (contrato Android 2.0.6)', () => {
  it.each([
    ['cuerpo vacío (Gson omite null)', {}],
    ['sessionId null', { sessionId: null }],
    ['sessionId de Stripe', { sessionId: 'cs_test_a1B2c3' }],
    ['placeholder sin sustituir (lo filtra el servicio)', { sessionId: '{CHECKOUT_SESSION_ID}' }],
  ])('acepta %s', async (_label, body) => {
    expect(await errorsFor(body)).toHaveLength(0);
  });

  it('rechaza sessionId no string', async () => {
    expect((await errorsFor({ sessionId: 123 })).length).toBeGreaterThan(0);
  });

  it('rechaza sessionId sobredimensionado', async () => {
    expect((await errorsFor({ sessionId: `cs_test_${'x'.repeat(300)}` })).length).toBeGreaterThan(0);
  });

  it('rechaza propiedades no permitidas (barId del cliente)', async () => {
    expect((await errorsFor({ sessionId: 'cs_test_x', barId: 'otro' })).length).toBeGreaterThan(0);
  });
});
