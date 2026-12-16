import { registerAs } from '@nestjs/config';
import {
  DEFAULT_GRACE_DAYS,
  isStripeCheckoutTrialEnabled,
  resolveGraceDays,
  resolveTrialDays,
} from '../modules/payments/stripe-commercial-policy.util';

export default registerAs('subscription', () => ({
  /**
   * Días de prueba (registro local BAR y trial Stripe cuando flag on).
   * TRIAL-01: valor aprobado 30 días naturales. Env: BAR_TRIAL_DAYS
   */
  barTrialDays: resolveTrialDays(process.env.BAR_TRIAL_DAYS, 30),
  /**
   * Trial comercial vía Stripe Checkout/subscription_data.trial_period_days.
   * Default false — no habilitar en producción sin autorización expresa.
   * Env: BAR_TRIAL_ENABLED=true
   */
  barTrialEnabled: isStripeCheckoutTrialEnabled(process.env.BAR_TRIAL_ENABLED),
  /** Días de gracia tras fallo de renovación pagada (DEC-06). Env: BAR_GRACE_DAYS */
  barGraceDays: resolveGraceDays(process.env.BAR_GRACE_DAYS, DEFAULT_GRACE_DAYS),
}));
