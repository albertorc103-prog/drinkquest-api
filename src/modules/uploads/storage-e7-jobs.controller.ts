import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Headers,
  NotFoundException,
  Post,
} from '@nestjs/common';
import { createHash, timingSafeEqual } from 'crypto';
import { StorageDeletionService } from './storage-deletion.service';
import { assertE7ProcessGate } from './storage-e7-job-select.util';

function tokenMatches(provided: string, expected: string): boolean {
  const a = createHash('sha256').update(String(provided || '')).digest();
  const b = createHash('sha256').update(String(expected || '')).digest();
  return timingSafeEqual(a, b);
}

@Controller('internal/e7/storage-jobs')
export class StorageE7JobsController {
  constructor(private readonly deletion: StorageDeletionService) {}

  private assertAccess(token: string | undefined): void {
    if (String(process.env.DRINKQUEST_IT_ENV || '') !== '1') {
      throw new NotFoundException();
    }
    try {
      assertE7ProcessGate(process.env);
    } catch {
      throw new ForbiddenException('e7_process_disabled');
    }
    const expected = String(process.env.DRINKQUEST_IT_E7_PROCESS_TOKEN || '');
    if (!token || !tokenMatches(token, expected)) {
      throw new ForbiddenException('e7_process_denied');
    }
  }

  @Post('verify-fixture')
  async verifyFixture(
    @Headers('x-drinkquest-e7-process') token: string | undefined,
    @Body() body: { userId?: string },
  ) {
    this.assertAccess(token);
    if (!body?.userId) throw new BadRequestException('fixture_owner_id_invalid');
    return this.deletion.verifyE7FixtureEmail(body.userId);
  }

  @Post('attest')
  async attest(
    @Headers('x-drinkquest-e7-process') token: string | undefined,
    @Body() body: { fixtureOwnerIds?: string[] },
  ) {
    this.assertAccess(token);
    return this.deletion.attestE7FixtureOwners(body?.fixtureOwnerIds || []);
  }

  @Post('cleanup-markers')
  async cleanupMarkers(
    @Headers('x-drinkquest-e7-process') token: string | undefined,
    @Body() body: { fixtureOwnerIds?: string[] },
  ) {
    this.assertAccess(token);
    return this.deletion.deleteE7FixtureMarkers(body?.fixtureOwnerIds || []);
  }

  @Post('preservation')
  async preservation(
    @Headers('x-drinkquest-e7-process') token: string | undefined,
    @Body() body: { fixtureOwnerIds?: string[] },
  ) {
    this.assertAccess(token);
    return this.deletion.snapshotJobPreservationForE7(body?.fixtureOwnerIds || []);
  }

  @Post('resolve-owners')
  async resolveOwners(
    @Headers('x-drinkquest-e7-process') token: string | undefined,
    @Body() body: { fixtureOwnerIds?: string[] },
  ) {
    this.assertAccess(token);
    const jobIds = await this.deletion.findAuthorizedJobIdsForFixtureOwnersForE7(
      body?.fixtureOwnerIds || [],
    );
    return { jobIds };
  }

  @Post('resolve')
  async resolve(
    @Headers('x-drinkquest-e7-process') token: string | undefined,
    @Body() body: { objectKeys?: string[]; fixtureOwnerIds?: string[] },
  ) {
    this.assertAccess(token);
    const jobIds = await this.deletion.findAuthorizedJobIdsForE7(
      body?.objectKeys || [],
      body?.fixtureOwnerIds || [],
    );
    return { jobIds };
  }

  @Post('status')
  async status(
    @Headers('x-drinkquest-e7-process') token: string | undefined,
    @Body() body: { objectKey?: string; fixtureOwnerIds?: string[] },
  ) {
    this.assertAccess(token);
    if (!body?.objectKey) throw new BadRequestException('object_key_required');
    return this.deletion.readAuthorizedJobStateForE7(body.objectKey, body.fixtureOwnerIds || []);
  }

  @Post('process')
  async process(
    @Headers('x-drinkquest-e7-process') token: string | undefined,
    @Body() body: { jobIds?: string[]; fixtureOwnerIds?: string[] },
  ) {
    this.assertAccess(token);
    return this.deletion.processAuthorizedJobIds(body?.jobIds || [], body?.fixtureOwnerIds || []);
  }

  @Post('requeue')
  async requeue(
    @Headers('x-drinkquest-e7-process') token: string | undefined,
    @Body() body: { jobId?: string; fixtureOwnerIds?: string[] },
  ) {
    this.assertAccess(token);
    if (!body?.jobId) throw new BadRequestException('job_id_required');
    const id = await this.deletion.requeueAuthorizedJobId(body.jobId, body.fixtureOwnerIds || []);
    return { id, status: 'PENDING' };
  }
}
