import { groupSocketsForStaleSweep, shouldEvictForSecurityVersion } from './stale-session-sweep.util';

describe('barrido de sesiones obsoletas', () => {
  it('agrupa consultas por usuario y por familia', () => {
    const groups = groupSocketsForStaleSweep([
      { socketId: 'a1', userId: 'user-a', familyId: 'Fam-1', securityVersion: 0 },
      { socketId: 'a2', userId: 'user-a', familyId: 'fam-1', securityVersion: 0 },
      { socketId: 'a3', userId: 'user-a', familyId: 'fam-2', securityVersion: 1 },
      { socketId: 'b1', userId: 'user-b', familyId: 'fam-3', securityVersion: 0 },
      { socketId: 'rev', userId: 'user-a', familyId: 'fam-9', securityVersion: 0, revoked: true },
    ]);
    expect(groups.userIds.sort()).toEqual(['user-a', 'user-b']);
    expect(groups.familyIds.sort()).toEqual(['fam-1', 'fam-2', 'fam-3']);
    expect(groups.byUser.get('user-a')).toHaveLength(3);
    expect(groups.byFamily.get('fam-1')).toHaveLength(2);
  });

  it('conserva la sesión cuya securityVersion sigue vigente', () => {
    expect(shouldEvictForSecurityVersion(2, 2)).toBe(false);
    expect(shouldEvictForSecurityVersion(1, 2)).toBe(true);
    expect(shouldEvictForSecurityVersion(1, null)).toBe(true);
  });
});
