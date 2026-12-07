import { Role, SubscriptionPlan, SubscriptionStatus } from '@prisma/client';
import { AccountType } from '../permissions/account-type.enum';
import { AuthPermission } from '../permissions/auth-permission.enum';

/** Claims SaaS opcionales en JWT (solo cuentas BAR). */
export interface BarJwtClaims {
  barId?: string;
  subscriptionStatus?: SubscriptionStatus;
  subscriptionPlan?: SubscriptionPlan;
  qrEnabled?: boolean;
  promoEnabled?: boolean;
}

export interface JwtPayload extends BarJwtClaims {
  sub: string;
  email: string;
  role: Role;
  /**
   * securityVersion del usuario al emitir el access token.
   * Obligatorio en tokens nuevos (FASE 5.1); JwtStrategy rechaza si falta o no coincide.
   */
  sv?: number;
  /**
   * Familia de sesión (`RefreshToken.familyId`). Presente en access tokens nuevos (SEC-7A-19).
   * Permite revocación individual sin bumpear `securityVersion`.
   */
  fid?: string;
  /** Identificador único del access token (denylist opcional / auditoría). */
  jti?: string;
  /** Opcional en tokens legacy; JwtStrategy los rehidrata desde role. */
  permissions?: AuthPermission[];
  accountType?: AccountType;
  isAdmin?: boolean;
}

export interface TokenPair {
  accessToken: string;
  refreshToken: string;
  expiresIn: string;
}
