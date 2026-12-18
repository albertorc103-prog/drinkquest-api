import { Body, Controller, Get, Patch, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Role } from '@prisma/client';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { RequireVerifiedEmail } from '../auth/decorators/require-verified-email.decorator';
import { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { resolveAppNow } from '../../common/time/app-clock.util';
import { PrismaService } from '../../database/prisma.service';
import { BarStripeCheckoutService } from '../payments/bar-stripe-checkout.service';
import { CreateBarCheckoutDto } from '../payments/dto/create-bar-checkout.dto';
import { SyncBarSubscriptionDto } from '../payments/dto/sync-bar-subscription.dto';
import {
  evaluateSubscriptionActive,
  SUBSCRIPTION_ACCESS_SELECT,
} from '../subscriptions/bar-access.rules';
import { BarAccessStateService } from '../subscriptions/bar-access-state.service';
import { BarAccessDeniedException } from '../subscriptions/exceptions/bar-access-denied.exception';
import { isExplorerPlan, normalizeSubscriptionPlan } from '../subscriptions/subscription-plan.util';
import { SetBarMenuDto } from './dto/set-bar-menu.dto';
import { UpdateBarProfileDto } from './dto/update-bar-profile.dto';
import { BarsService } from './bars.service';

@ApiTags('bars')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.BAR, Role.ADMIN, Role.SUPER_ADMIN)
@Controller('bars')
export class BarsController {
  constructor(
    private readonly bars: BarsService,
    private readonly prisma: PrismaService,
    private readonly accessStateService: BarAccessStateService,
    private readonly stripeCheckout: BarStripeCheckoutService,
  ) {}

  @Get('me')
  me(@CurrentUser() user: JwtPayload) {
    return this.bars.getByOwner(user.sub);
  }

  @Get('me/access')
  @ApiOperation({
    summary: 'Estado SaaS autoritativo del local (suscripción + flags de acceso)',
  })
  accessState(@CurrentUser() user: JwtPayload) {
    return this.accessStateService.getStateForOwner(user.sub);
  }

  @Post('subscription/checkout')
  @RequireVerifiedEmail()
  @ApiOperation({ summary: 'Crea sesión Stripe Checkout para contratar o cambiar plan' })
  createSubscriptionCheckout(
    @CurrentUser() user: JwtPayload,
    @Body() body: CreateBarCheckoutDto,
  ) {
    return this.stripeCheckout.createCheckoutSession(user.sub, body.plan);
  }

  @Post('subscription/sync')
  @RequireVerifiedEmail()
  @ApiOperation({
    summary:
      'Sincroniza el plan local con Stripe tras el checkout (fallback si el webhook tarda o falla)',
  })
  syncSubscription(
    @CurrentUser() user: JwtPayload,
    @Body() body: SyncBarSubscriptionDto,
  ) {
    return this.stripeCheckout.syncSubscriptionFromStripe(user.sub, body?.sessionId);
  }

  @Post('subscription/cancel-at-period-end')
  @RequireVerifiedEmail()
  @ApiOperation({
    summary:
      'Cancelación voluntaria al final del periodo pagado (DEC-04). Sin reembolso automático.',
  })
  cancelSubscriptionAtPeriodEnd(@CurrentUser() user: JwtPayload) {
    return this.stripeCheckout.cancelAtPeriodEnd(user.sub);
  }

  @Get('dashboard')
  dashboard(@CurrentUser() user: JwtPayload) {
    return this.bars.dashboard(user.sub);
  }

  @Patch('me')
  @RequireVerifiedEmail()
  update(@CurrentUser() user: JwtPayload, @Body() body: UpdateBarProfileDto) {
    return this.bars.updateProfile(user.sub, body as Record<string, unknown>);
  }

  @Post('menu')
  @RequireVerifiedEmail()
  setMenu(@CurrentUser() user: JwtPayload, @Body() body: SetBarMenuDto) {
    return this.bars.setMenuItem(user.sub, body.drinkId, body.active, body.featured);
  }

  @Post('menu/seed-default')
  @RequireVerifiedEmail()
  async seedMenu(@CurrentUser() user: JwtPayload) {
    const bar = await this.bars.getByOwner(user.sub);
    if (!bar) return { seeded: false };
    const subscription = await this.prisma.barSubscription.findUnique({
      where: { barId: bar.id },
      select: SUBSCRIPTION_ACCESS_SELECT,
    });
    const activeDecision = evaluateSubscriptionActive(subscription, resolveAppNow());
    if (!activeDecision.allowed && activeDecision.reason && activeDecision.message) {
      throw new BarAccessDeniedException(activeDecision.reason, activeDecision.message);
    }
    const plan = normalizeSubscriptionPlan(subscription?.plan);
    if (isExplorerPlan(plan)) {
      const assigned = await this.prisma.barMenuItem.count({
        where: { barId: bar.id, deletedAt: null, active: true },
      });
      if (assigned === 0) {
        return {
          seeded: false,
          reason: 'EXPLORER_REQUIRES_ADMIN_MENU',
          message: 'El administrador debe asignar las bebidas del catálogo para tu plan Explorer.',
        };
      }
      return { seeded: false, reason: 'EXPLORER_ADMIN_ASSIGNED', assignedCount: assigned };
    }
    const drinks = await this.prisma.drink.findMany({
      where: {
        deletedAt: null,
        legacyId: { gte: 1, lte: 100 },
        sourceSpecialDrinkId: null,
      },
      orderBy: { legacyId: 'asc' },
      take: 100,
      select: { id: true },
    });
    await this.bars.seedDefaultMenu(
      bar.id,
      drinks.map((d) => d.id),
    );
    return { seeded: true, count: drinks.length };
  }
}
