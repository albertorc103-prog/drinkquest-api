import { VenueEventModerationStatus, VenueEventStatus } from '@prisma/client';
import { VenueEventsFeedService } from './venue-events-feed.service';

describe('VenueEventsFeedService', () => {
  const now = new Date('2026-10-23T16:49:00.000Z');

  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(now);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('listForUsers excluye eventos con endsAt pasado y archiva ACTIVE vencidos', async () => {
    const updateMany = jest.fn().mockResolvedValue({ count: 1 });
    const findMany = jest.fn().mockResolvedValue([]);
    const count = jest.fn().mockResolvedValue(0);

    const prisma: any = {
      barVenueEvent: { updateMany, findMany, count },
    };
    const service = new VenueEventsFeedService(prisma);

    await service.listForUsers(1, 20);

    expect(updateMany).toHaveBeenCalledWith({
      where: {
        deletedAt: null,
        status: VenueEventStatus.ACTIVE,
        endsAt: { lt: now },
      },
      data: { status: VenueEventStatus.ARCHIVED },
    });

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: VenueEventStatus.ACTIVE,
          moderationStatus: VenueEventModerationStatus.VISIBLE,
          endsAt: { gt: now },
        }),
      }),
    );
  });
});
