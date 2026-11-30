import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateCommercialLeadDto } from './create-commercial-lead.dto';
import { COMMERCIAL_LEAD_LIMITS } from '../commercial-lead.constants';

function dto(overrides: Partial<CreateCommercialLeadDto> = {}) {
  return plainToInstance(CreateCommercialLeadDto, {
    establishmentName: 'Bar Prueba',
    contactName: 'Ana López',
    email: 'ana@ejemplo.com',
    phone: '5512345678',
    cityState: 'Ciudad de México, CDMX',
    planInterest: 'explorer',
    privacyAccepted: true,
    ...overrides,
  });
}

describe('CreateCommercialLeadDto', () => {
  it('acepta payload válido', async () => {
    const errors = await validate(dto());
    expect(errors).toHaveLength(0);
  });

  it('rechaza datos inválidos / campos faltantes', async () => {
    const errors = await validate(
      plainToInstance(CreateCommercialLeadDto, {
        establishmentName: '',
        email: 'x',
        privacyAccepted: true,
      }),
    );
    expect(errors.length).toBeGreaterThan(0);
  });

  it('rechaza plan inexistente', async () => {
    const errors = await validate(dto({ planInterest: 'gold' }));
    expect(errors.some((e) => e.property === 'planInterest')).toBe(true);
  });

  it('exige consentimiento', async () => {
    const errors = await validate(dto({ privacyAccepted: false as unknown as true }));
    expect(errors.some((e) => e.property === 'privacyAccepted')).toBe(true);
  });

  it('aplica límites de longitud', async () => {
    const errors = await validate(
      dto({
        establishmentName: 'x'.repeat(COMMERCIAL_LEAD_LIMITS.establishmentName + 1),
        message: 'y'.repeat(COMMERCIAL_LEAD_LIMITS.comments + 1),
      }),
    );
    expect(errors.some((e) => e.property === 'establishmentName')).toBe(true);
    expect(errors.some((e) => e.property === 'message')).toBe(true);
  });
});
