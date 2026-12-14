export type SweepSocketRef = {
  socketId: string;
  userId: string;
  familyId?: string;
  securityVersion: number;
  revoked?: boolean;
};

export type SweepGroups = {
  familyIds: string[];
  userIds: string[];
  byFamily: Map<string, SweepSocketRef[]>;
  byUser: Map<string, SweepSocketRef[]>;
};

/** Agrupa sockets activos por familia y por usuario para consultar cada clave una sola vez. */
export function groupSocketsForStaleSweep(entries: SweepSocketRef[]): SweepGroups {
  const byFamily = new Map<string, SweepSocketRef[]>();
  const byUser = new Map<string, SweepSocketRef[]>();
  for (const entry of entries) {
    if (!entry || entry.revoked || !entry.userId) continue;
    const familyId = typeof entry.familyId === 'string' ? entry.familyId.trim().toLowerCase() : '';
    if (familyId) {
      const list = byFamily.get(familyId) ?? [];
      list.push(entry);
      byFamily.set(familyId, list);
    }
    const userId = entry.userId;
    const users = byUser.get(userId) ?? [];
    users.push(entry);
    byUser.set(userId, users);
  }
  return {
    familyIds: [...byFamily.keys()],
    userIds: [...byUser.keys()],
    byFamily,
    byUser,
  };
}

export function shouldEvictForSecurityVersion(
  socketSecurityVersion: number,
  currentSecurityVersion: number | null,
): boolean {
  if (currentSecurityVersion == null) return true;
  return socketSecurityVersion !== currentSecurityVersion;
}
