import {
  assertE7ProcessGate,
  assertJobSelectableForE7,
  isE7FixtureIdentity,
  isHistoricalStorageJob,
  normalizeAuthorizedJobIds,
  normalizeFixtureOwnerIds,
} from './storage-e7-job-select.util';

describe('selección explícita de jobs E.7', () => {
  const owner = '11111111-1111-4111-8111-111111111111';
  const jobId = '22222222-2222-4222-8222-222222222222';

  it('acepta solo UUID explícitos', () => {
    expect(normalizeAuthorizedJobIds([jobId])).toEqual([jobId]);
    expect(() => normalizeAuthorizedJobIds([])).toThrow(/required/);
    expect(() => normalizeAuthorizedJobIds(['no-es-uuid'])).toThrow(/invalid/);
  });

  it('rechaza jobs históricos, ajenos y estados no reclamables', () => {
    expect(isHistoricalStorageJob('avatars/it-1/avatar.png')).toBe(true);
    expect(() =>
      assertJobSelectableForE7(
        {
          id: jobId,
          objectKey: 'avatars/it-1/avatar.png',
          formerUserId: owner,
          status: 'PENDING',
        },
        new Set([owner]),
      ),
    ).toThrow(/historical/);
    expect(() =>
      assertJobSelectableForE7(
        {
          id: jobId,
          objectKey: `avatars/${owner}/file.png`,
          formerUserId: '33333333-3333-4333-8333-333333333333',
          status: 'PENDING',
        },
        new Set([owner]),
      ),
    ).toThrow(/foreign/);
    expect(() =>
      assertJobSelectableForE7(
        {
          id: jobId,
          objectKey: `avatars/${owner}/file.png`,
          formerUserId: owner,
          status: 'COMPLETED',
        },
        new Set([owner]),
      ),
    ).toThrow(/status/);
  });

  it('acepta un job E.7 del owner fixture', () => {
    expect(() =>
      assertJobSelectableForE7(
        {
          id: jobId,
          objectKey: `avatars/${owner}/file.png`,
          formerUserId: owner,
          status: 'PENDING',
        },
        new Set([owner]),
      ),
    ).not.toThrow();
  });

  it('exige entorno IT, worker global apagado y token de proceso', () => {
    const token = 't'.repeat(32);
    expect(() =>
      assertE7ProcessGate({
        DRINKQUEST_IT_ENV: '1',
        DRINKQUEST_IT_DISABLE_STORAGE_DELETION_WORKER: '1',
        DRINKQUEST_IT_E7_PROCESS_TOKEN: token,
        MINIO_BUCKET: 'drinkquest-integration-test',
      }),
    ).not.toThrow();
    expect(() =>
      assertE7ProcessGate({
        DRINKQUEST_IT_ENV: '1',
        DRINKQUEST_IT_DISABLE_STORAGE_DELETION_WORKER: '0',
        DRINKQUEST_IT_E7_PROCESS_TOKEN: token,
        MINIO_BUCKET: 'drinkquest-integration-test',
      }),
    ).toThrow(/worker_disabled/);
    expect(() =>
      assertE7ProcessGate({
        DRINKQUEST_IT_ENV: '0',
        DRINKQUEST_IT_DISABLE_STORAGE_DELETION_WORKER: '1',
        DRINKQUEST_IT_E7_PROCESS_TOKEN: token,
        MINIO_BUCKET: 'drinkquest-integration-test',
      }),
    ).toThrow(/not_it/);
    expect(() =>
      assertE7ProcessGate({
        DRINKQUEST_IT_ENV: '1',
        DRINKQUEST_IT_DISABLE_STORAGE_DELETION_WORKER: '1',
        DRINKQUEST_IT_E7_PROCESS_TOKEN: token,
        MINIO_BUCKET: 'drinkquest',
      }),
    ).toThrow(/bucket/);
  });

  it('acepta solo identidad real de fixture E.7', () => {
    expect(
      isE7FixtureIdentity({
        email: 'e7.run1.a@it.drinkquest.invalid',
        displayName: 'E7 Fixture',
        role: 'USER',
      }),
    ).toBe(true);
    expect(
      isE7FixtureIdentity({
        email: 'user@example.com',
        displayName: 'E7 Fixture',
        role: 'USER',
      }),
    ).toBe(false);
    expect(() => normalizeFixtureOwnerIds(['no-es-uuid'])).toThrow(/invalid/);
    expect(normalizeFixtureOwnerIds([owner])).toEqual([owner]);
  });
});
