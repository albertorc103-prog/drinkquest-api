import { REQUIRE_VERIFIED_EMAIL_KEY } from '../auth/decorators/require-verified-email.decorator';
import { FeedController } from './feed.controller';

const THROTTLER_LIMIT = 'THROTTLER:LIMIT';
const THROTTLER_TTL = 'THROTTLER:TTL';
const THROTTLER_SKIP_DEFAULT = 'THROTTLER:SKIPdefault';

describe('SEC-7A-14 feed HTTP throttle', () => {
  it('no aplica SkipThrottle a nivel de clase; GETs exentos y writes con Throttle', () => {
    expect(Reflect.getMetadata(THROTTLER_SKIP_DEFAULT, FeedController)).toBeUndefined();

    const getHandlers = ['list', 'trending', 'listLikes', 'listComments'] as const;
    for (const method of getHandlers) {
      expect(
        Reflect.getMetadata(THROTTLER_SKIP_DEFAULT, FeedController.prototype[method]),
      ).toBe(true);
    }

    const writeHandlers = [
      'create',
      'comment',
      'like',
      'likeComment',
      'share',
      'remove',
      'removeViaPost',
    ] as const;
    for (const method of writeHandlers) {
      expect(
        Reflect.getMetadata(THROTTLER_SKIP_DEFAULT, FeedController.prototype[method]),
      ).toBeUndefined();
    }

    expect(Reflect.getMetadata(THROTTLER_LIMIT + 'default', FeedController.prototype.create)).toBe(
      8,
    );
    expect(Reflect.getMetadata(THROTTLER_TTL + 'default', FeedController.prototype.create)).toBe(
      60_000,
    );

    expect(Reflect.getMetadata(THROTTLER_LIMIT + 'default', FeedController.prototype.comment)).toBe(
      25,
    );
    expect(Reflect.getMetadata(THROTTLER_LIMIT + 'default', FeedController.prototype.like)).toBe(60);
    expect(
      Reflect.getMetadata(THROTTLER_LIMIT + 'default', FeedController.prototype.likeComment),
    ).toBe(60);
    expect(Reflect.getMetadata(THROTTLER_LIMIT + 'default', FeedController.prototype.share)).toBe(
      15,
    );
    expect(Reflect.getMetadata(THROTTLER_LIMIT + 'default', FeedController.prototype.remove)).toBe(
      20,
    );
    expect(
      Reflect.getMetadata(THROTTLER_LIMIT + 'default', FeedController.prototype.removeViaPost),
    ).toBe(20);
  });

  it('preserva D.3 RequireVerifiedEmail en escrituras sociales (no en delete propio)', () => {
    expect(
      Reflect.getMetadata(REQUIRE_VERIFIED_EMAIL_KEY, FeedController.prototype.create),
    ).toBe(true);
    expect(
      Reflect.getMetadata(REQUIRE_VERIFIED_EMAIL_KEY, FeedController.prototype.comment),
    ).toBe(true);
    expect(Reflect.getMetadata(REQUIRE_VERIFIED_EMAIL_KEY, FeedController.prototype.like)).toBe(
      true,
    );
    expect(
      Reflect.getMetadata(REQUIRE_VERIFIED_EMAIL_KEY, FeedController.prototype.remove),
    ).toBeUndefined();
  });
});