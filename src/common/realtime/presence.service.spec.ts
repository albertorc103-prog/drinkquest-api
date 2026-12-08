import { PresenceService } from './presence.service';

describe('PresenceService (SEC-7A-15)', () => {
  it('ante fallo Redis reporta offline (fail-closed, sin presencia inventada)', async () => {
    const redis = {
      client: {
        pipeline: () => {
          throw new Error('redis down');
        },
        smembers: jest.fn(async () => {
          throw new Error('redis down');
        }),
        exists: jest.fn(),
        srem: jest.fn(),
      },
    };
    const prisma = {
      user: {
        findMany: jest.fn(async () => [{ id: 'u1', isOnline: true }]),
        updateMany: jest.fn(),
      },
    };
    const service = new PresenceService(redis as any, prisma as any);
    const map = await service.areOnline(['u1', 'u2']);
    expect(map.get('u1')).toBe(false);
    expect(map.get('u2')).toBe(false);
    expect(prisma.user.findMany).not.toHaveBeenCalled();
  });
});
