import { isItAppClockEnabled, resolveAppNow } from './app-clock.util';

describe('app-clock.util', () => {
  const wall = new Date('2025-06-01T00:00:00.000Z');

  it('producción ignora offset sin ALLOW_PROD_CLOCK', () => {
    expect(
      isItAppClockEnabled({
        DRINKQUEST_IT_CLOCK_ENABLED: '1',
        NODE_ENV: 'production',
      }),
    ).toBe(false);
    expect(
      resolveAppNow(
        {
          DRINKQUEST_IT_CLOCK_ENABLED: '1',
          DRINKQUEST_IT_CLOCK_OFFSET_MS: String(7 * 86400000),
          NODE_ENV: 'production',
        },
        wall,
      ).toISOString(),
    ).toBe(wall.toISOString());
  });

  it('IT aplica offset cuando flag on', () => {
    const next = resolveAppNow(
      {
        DRINKQUEST_IT_CLOCK_ENABLED: '1',
        DRINKQUEST_IT_CLOCK_OFFSET_MS: String(7 * 86400000),
        NODE_ENV: 'test',
      },
      wall,
    );
    expect(next.getTime() - wall.getTime()).toBe(7 * 86400000);
  });

  it('flag off → wall clock', () => {
    expect(
      resolveAppNow({ DRINKQUEST_IT_CLOCK_ENABLED: '0', NODE_ENV: 'test' }, wall).toISOString(),
    ).toBe(wall.toISOString());
  });
});
