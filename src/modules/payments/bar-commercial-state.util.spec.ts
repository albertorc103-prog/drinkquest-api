import { isBarCommerciallyClosed } from './bar-commercial-state.util';

describe('bar-commercial-state.util (SEC-7A-22)', () => {
  it('abierto: owner válido y sin deletedAt (isActive true)', () => {
    expect(
      isBarCommerciallyClosed({
        deletedAt: null,
        isActive: true,
        ownerUserId: 'owner-1',
      }),
    ).toBe(false);
  });

  it('abierto temporalmente suspendido: isActive false pero con titular y sin deletedAt', () => {
    expect(
      isBarCommerciallyClosed({
        deletedAt: null,
        isActive: false,
        ownerUserId: 'owner-1',
      }),
    ).toBe(false);
  });

  it('cerrado definitivo: deletedAt', () => {
    expect(
      isBarCommerciallyClosed({
        deletedAt: new Date(),
        isActive: false,
        ownerUserId: 'owner-1',
      }),
    ).toBe(true);
  });

  it('cerrado definitivo: titular eliminado (owner null) aunque isActive true', () => {
    expect(
      isBarCommerciallyClosed({
        deletedAt: null,
        isActive: true,
        ownerUserId: null,
      }),
    ).toBe(true);
  });

  it('cerrado: bar ausente', () => {
    expect(isBarCommerciallyClosed(null)).toBe(true);
  });

  it('cerrado: owner vacío', () => {
    expect(
      isBarCommerciallyClosed({
        deletedAt: null,
        isActive: true,
        ownerUserId: '   ',
      }),
    ).toBe(true);
  });
});
