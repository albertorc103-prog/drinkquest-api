import { registerAs } from '@nestjs/config';
import {
  DEFAULT_COMMERCIAL_NOTIFY_TO,
  DEFAULT_PRIVACY_POLICY_VERSION,
} from '../modules/commercial-leads/commercial-lead.constants';

export default registerAs('commercialLeads', () => ({
  notifyTo:
    process.env.COMMERCIAL_LEADS_NOTIFY_TO?.trim() || DEFAULT_COMMERCIAL_NOTIFY_TO,
  privacyPolicyVersion:
    process.env.COMMERCIAL_LEADS_PRIVACY_VERSION?.trim() || DEFAULT_PRIVACY_POLICY_VERSION,
}));
