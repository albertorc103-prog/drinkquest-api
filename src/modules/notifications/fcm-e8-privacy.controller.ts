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
import { PrismaService } from '../../database/prisma.service';
import { FcmService } from './fcm.service';
import {
  assertAuthorizedFixtureUserId,
  assertE8PrivacyMessageId,
  assertE8PrivacyProcessGate,
  isE8FixtureIdentity,
  parseAuthorizedFixtureUserIds,
} from './fcm-e8-privacy.util';

function tokenMatches(provided: string, expected: string): boolean {
  const a = createHash('sha256').update(String(provided || '')).digest();
  const b = createHash('sha256').update(String(expected || '')).digest();
  return timingSafeEqual(a, b);
}

/**
 * Probe IT E.8: invoca FcmService real solo para UUID allowlisted de la corrida.
 * Ausente fuera de DRINKQUEST_IT_ENV=1. Deshabilitado sin token + allowlist.
 * No expone tokens completos.
 */
@Controller('internal/e8/fcm-privacy')
export class FcmE8PrivacyController {
  constructor(
    private readonly fcm: FcmService,
    private readonly prisma: PrismaService,
  ) {}

  private assertAccess(token: string | undefined): void {
    if (String(process.env.DRINKQUEST_IT_ENV || '') !== '1') {
      throw new NotFoundException();
    }
    try {
      assertE8PrivacyProcessGate(process.env);
    } catch {
      throw new ForbiddenException('e8_privacy_disabled');
    }
    const expected = String(process.env.DRINKQUEST_IT_E8_PRIVACY_PROCESS_TOKEN || '');
    if (!token || !tokenMatches(token, expected)) {
      throw new ForbiddenException('e8_privacy_denied');
    }
  }

  private async assertAuthorizedFixture(userId: string): Promise<{
    userId: string;
    emailFingerprint: string;
    slotHint: string;
  }> {
    let allowlist: Set<string>;
    try {
      allowlist = parseAuthorizedFixtureUserIds(process.env);
    } catch {
      throw new ForbiddenException('e8_privacy_disabled');
    }
    let authorizedId: string;
    try {
      authorizedId = assertAuthorizedFixtureUserId(userId, allowlist);
    } catch (err) {
      const code = err instanceof Error ? err.message : 'fixture_not_authorized';
      if (code === 'fixture_user_id_invalid') throw new BadRequestException(code);
      throw new ForbiddenException('fixture_not_authorized');
    }
    const user = await this.prisma.user.findUnique({
      where: { id: authorizedId },
      select: { id: true, email: true, displayName: true, role: true },
    });
    if (!user || !isE8FixtureIdentity(user)) {
      throw new ForbiddenException('fixture_not_authorized');
    }
    const email = String(user.email || '').toLowerCase();
    const slotHint = email.split('@')[0]?.split('.').pop() || 'unknown';
    return {
      userId: user.id,
      emailFingerprint: createHash('sha256').update(email).digest('hex').slice(0, 12),
      slotHint,
    };
  }

  @Post('verify-fixture')
  async verifyFixture(
    @Headers('x-drinkquest-e8-privacy-process') token: string | undefined,
    @Body() body: { userId?: string },
  ) {
    this.assertAccess(token);
    const fixture = await this.assertAuthorizedFixture(String(body?.userId || ''));
    return {
      authorized: true,
      userId: fixture.userId,
      emailFingerprint: fixture.emailFingerprint,
      slotHint: fixture.slotHint,
    };
  }

  @Post('inspect')
  async inspect(
    @Headers('x-drinkquest-e8-privacy-process') token: string | undefined,
    @Body() body: { userId?: string },
  ) {
    this.assertAccess(token);
    const fixture = await this.assertAuthorizedFixture(String(body?.userId || ''));
    const report = await this.fcm.inspectActiveBoundTokens(fixture.userId);
    return {
      userId: fixture.userId,
      emailFingerprint: fixture.emailFingerprint,
      slotHint: fixture.slotHint,
      ...report,
      path: 'FcmService.inspectActiveBoundTokens',
    };
  }

  @Post('send')
  async send(
    @Headers('x-drinkquest-e8-privacy-process') token: string | undefined,
    @Body() body: { userId?: string; messageId?: string; title?: string; text?: string },
  ) {
    this.assertAccess(token);
    const fixture = await this.assertAuthorizedFixture(String(body?.userId || ''));
    let messageId: string;
    try {
      messageId = assertE8PrivacyMessageId(String(body?.messageId || ''));
    } catch {
      throw new BadRequestException('e8_privacy_message_id_invalid');
    }
    const title = String(body?.title || 'DrinkQuest QA E8').slice(0, 80);
    const text = String(body?.text || messageId).slice(0, 160);
    // Siempre pasa por FcmService (también en exclusión: selectedCount=0, sendInvoked=false).
    const report = await this.fcm.sendToUserReported(fixture.userId, title, text, {
      type: 'E8_PRIVACY',
      messageId,
      title,
      body: text,
    });
    return {
      userId: fixture.userId,
      emailFingerprint: fixture.emailFingerprint,
      slotHint: fixture.slotHint,
      messageId,
      ...report,
      path: 'FcmService.sendToUserReported',
      firebaseAccepted:
        report.sendInvoked && report.successCount > 0
          ? true
          : report.sendInvoked
            ? false
            : null,
      exclusion:
        report.selectedCount === 0 && report.sendInvoked === false
          ? 'token_not_selected'
          : null,
    };
  }
}
