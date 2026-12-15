import {
  assertAuthorizedFixtureUserId,
  assertE8PrivacyMessageId,
  assertE8PrivacyProcessGate,
  isE8FixtureEmail,
  isE8FixtureIdentity,
  parseAuthorizedFixtureUserIds,
} from './fcm-e8-privacy.util';

const PHY_A = '4e1be353-f6c4-4646-b4a5-93be78a2fb71';
const PHY_B = '74240a4f-4a4d-4ecd-bcac-b264d0016ae9';
const FOREIGN = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

describe('fcm-e8-privacy.util', () => {
  it('acepta solo emails fixture e8', () => {
    expect(isE8FixtureEmail('e8.bf62938a.phya@it.drinkquest.invalid')).toBe(true);
    expect(isE8FixtureEmail('user@example.com')).toBe(false);
  });

  it('valida identidad fixture', () => {
    expect(
      isE8FixtureIdentity({
        email: 'e8.run.phyb@it.drinkquest.invalid',
        displayName: 'E8 phyb',
        role: 'USER',
      }),
    ).toBe(true);
    expect(
      isE8FixtureIdentity({
        email: 'e8.run.phyb@it.drinkquest.invalid',
        displayName: 'Other',
        role: 'USER',
      }),
    ).toBe(false);
  });

  it('exige allowlist exacta de UUID de la ejecución', () => {
    const env = {
      DRINKQUEST_IT_E8_PRIVACY_FIXTURE_USER_IDS: `${PHY_A},${PHY_B}`,
    } as NodeJS.ProcessEnv;
    const allow = parseAuthorizedFixtureUserIds(env);
    expect(allow.has(PHY_A)).toBe(true);
    expect(allow.has(PHY_B)).toBe(true);
    expect(assertAuthorizedFixtureUserId(PHY_A, allow)).toBe(PHY_A);
    expect(() => assertAuthorizedFixtureUserId(FOREIGN, allow)).toThrow(
      'fixture_user_id_not_allowlisted',
    );
    expect(() =>
      parseAuthorizedFixtureUserIds({} as NodeJS.ProcessEnv),
    ).toThrow('e8_privacy_fixture_allowlist_absent');
  });

  it('exige messageId único de la matriz', () => {
    expect(assertE8PrivacyMessageId('E8-P1-aabbccdd')).toBe('E8-P1-aabbccdd');
    expect(() => assertE8PrivacyMessageId('LEGACY')).toThrow('e8_privacy_message_id_invalid');
  });

  it('gate de proceso IT requiere token y allowlist', () => {
    expect(() => assertE8PrivacyProcessGate({} as NodeJS.ProcessEnv)).toThrow('e8_privacy_not_it');
    expect(() =>
      assertE8PrivacyProcessGate({
        DRINKQUEST_IT_ENV: '1',
        DRINKQUEST_IT_E8_PRIVACY_PROCESS_TOKEN: 'short',
      } as NodeJS.ProcessEnv),
    ).toThrow('e8_privacy_token_weak');
    expect(() =>
      assertE8PrivacyProcessGate({
        DRINKQUEST_IT_ENV: '1',
        DRINKQUEST_IT_E8_PRIVACY_PROCESS_TOKEN: 'x'.repeat(32),
      } as NodeJS.ProcessEnv),
    ).toThrow('e8_privacy_fixture_allowlist_absent');
    expect(() =>
      assertE8PrivacyProcessGate({
        DRINKQUEST_IT_ENV: '1',
        DRINKQUEST_IT_E8_PRIVACY_PROCESS_TOKEN: 'x'.repeat(32),
        DRINKQUEST_IT_E8_PRIVACY_FIXTURE_USER_IDS: `${PHY_A},${PHY_B}`,
      } as NodeJS.ProcessEnv),
    ).not.toThrow();
  });
});
