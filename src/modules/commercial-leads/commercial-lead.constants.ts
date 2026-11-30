/** Límites alineados con el formulario web (`Pagina DrinkQuest` validations). */
export const COMMERCIAL_LEAD_LIMITS = {
  establishmentName: 120,
  contactName: 100,
  email: 160,
  phone: 30,
  cityState: 120,
  comments: 1000,
  establishmentType: 80,
  socialLinks: 300,
  privacyPolicyVersion: 64,
  idempotencyKey: 128,
} as const;

/** Valores de plan aceptados desde la web (minúsculas). */
export const COMMERCIAL_LEAD_PLAN_INPUT = [
  'explorer',
  'mixologist',
  'legend',
  'asesoria',
] as const;

export type CommercialLeadPlanInput = (typeof COMMERCIAL_LEAD_PLAN_INPUT)[number];

export const DEFAULT_PRIVACY_POLICY_VERSION = '2026-11-web';

/** Destino comercial de referencia (configurable vía env). */
export const DEFAULT_COMMERCIAL_NOTIFY_TO = 'drinkquestapp@gmail.com';
