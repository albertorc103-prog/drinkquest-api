/**
 * E.9.16 — Limpieza selectiva por runId exacto y reconciliación RO.
 * No borra recursos históricos ni de otro runId.
 */

export function assertExactRunId(runId) {
  const value = String(runId || '').trim();
  if (!/^[a-z0-9-]{6,64}$/i.test(value)) {
    throw new Error('run_id_invalid');
  }
  return value;
}

export function resourceOwnedByRun(resource, runId) {
  const expected = assertExactRunId(runId);
  const owned = String(resource?.runId || resource?.metadata?.dq_e9_run_id || '').trim();
  return owned === expected;
}

export function planSelectiveCleanup({ runId, resources = [] }) {
  const expected = assertExactRunId(runId);
  const selected = [];
  const protectedResources = [];
  for (const resource of resources) {
    if (resourceOwnedByRun(resource, expected)) selected.push(resource);
    else protectedResources.push(resource);
  }
  return {
    runId: expected,
    selected,
    protectedResources,
    refusedHistorical: protectedResources.length,
  };
}

export function reconcileRunRo({ runId, manifestResources = [], observedResources = [] }) {
  const expected = assertExactRunId(runId);
  const manifestIds = new Set(
    manifestResources.filter((r) => resourceOwnedByRun(r, expected)).map((r) => String(r.id)),
  );
  const leftovers = observedResources.filter(
    (r) => resourceOwnedByRun(r, expected) && !r.deleted,
  );
  const foreign = observedResources.filter((r) => !resourceOwnedByRun(r, expected));
  const missingFromObservation = [...manifestIds].filter(
    (id) => !observedResources.some((r) => String(r.id) === id),
  );
  return {
    runId: expected,
    leftovers,
    foreignUntouched: foreign.length,
    missingFromObservation,
    clean: leftovers.length === 0,
  };
}

export function assertCleanupAuthorized(env = process.env) {
  if (String(env.DRINKQUEST_IT_E9_16_CLEANUP || '').trim() !== '1') {
    return { ok: false, status: 'BLOCKED', reason: 'CLEANUP_NOT_AUTHORIZED' };
  }
  if (String(env.BAR_HARD_DELETE_ALLOW_STRIPE_LINKED || '').trim() === '1') {
    return { ok: false, status: 'BLOCKED', reason: 'HARD_DELETE_OVERRIDE_FORBIDDEN' };
  }
  return { ok: true };
}
