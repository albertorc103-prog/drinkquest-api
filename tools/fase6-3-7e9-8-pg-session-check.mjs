#!/usr/bin/env node
/**
 * E.9.8 — Verificación RO de sesiones PG (drinkquest_test vs drinkquest_test_v2).
 * offline | check (gated). No imprime secretos ni URLs con password.
 * GO_REVOKE solo con evidencia suficiente; falta de visibilidad ≠ cero conexiones.
 */
import { pathToFileURL } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  AUTHORIZED_IT_DATABASE,
  LEGACY_COMPROMISED_IT_USERS,
  PINNED_IT_HOST,
  PINNED_IT_USER,
  isLegacyCompromisedItUser,
  parseDatabaseUrl,
} from './db-url-identity.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const E9_8_LEGACY_USER = 'drinkquest_test';
export const E9_8_ACTIVE_USER = 'drinkquest_test_v2';
export const E9_8_PINNED_POSTGRES_ID_DEFAULT = 'dpg-dc70vra9lscs73br5j0g-a';

function info(msg) {
  console.log(`[e9.8-pg-session] ${msg}`);
}

function redactUrl(raw) {
  return String(raw || '')
    .replace(/postgresql:\/\/[^@\s]+@/gi, 'postgresql://***@')
    .replace(/postgres:\/\/[^@\s]+@/gi, 'postgres://***@');
}

export function parsePgUrlIdentity(rawUrl) {
  const raw = String(rawUrl || '').trim();
  if (!raw) return { ok: false, error: 'url_empty' };
  try {
    const normalized = raw.replace(/^postgresql:/i, 'http:').replace(/^postgres:/i, 'http:');
    const u = new URL(normalized);
    const user = decodeURIComponent(u.username || '');
    const database = decodeURIComponent((u.pathname || '').replace(/^\//, '').split('/')[0] || '');
    const host = (u.hostname || '').toLowerCase();
    return { ok: true, user, database, host, port: u.port || '5432' };
  } catch {
    return { ok: false, error: 'url_invalid' };
  }
}

/**
 * Decide GO_REVOKE a partir de conteos + bandera de visibilidad.
 * Nunca interpreta "no pude ver" como legacy=0.
 */
export function evaluateGoRevoke(evidence) {
  const {
    identityOk,
    visibilitySufficient,
    legacyConnections,
    activeOtherConnections,
    visibilityReason,
  } = evidence;

  if (!identityOk) {
    return {
      goRevoke: false,
      code: 'NO_GO_IDENTITY',
      detail: 'current_user/database/host no coinciden con pins IT',
    };
  }
  if (!visibilitySufficient) {
    return {
      goRevoke: false,
      code: 'NO_GO_INSUFFICIENT_VISIBILITY',
      detail: visibilityReason || 'pg_stat_activity no garantiza visibilidad de otros roles',
    };
  }
  if (typeof legacyConnections !== 'number' || legacyConnections < 0) {
    return {
      goRevoke: false,
      code: 'NO_GO_LEGACY_COUNT_UNKNOWN',
      detail: 'conteo legacy no numérico',
    };
  }
  if (legacyConnections > 0) {
    return {
      goRevoke: false,
      code: 'NO_GO_LEGACY_SESSIONS_PRESENT',
      detail: `legacy_connections=${legacyConnections} (incluye idle)`,
    };
  }
  if (typeof activeOtherConnections !== 'number' || activeOtherConnections < 1) {
    // Con dos servicios healthy esperamos ≥1 sesión v2 ajena al diagnóstico.
    return {
      goRevoke: false,
      code: 'NO_GO_ACTIVE_V2_NOT_OBSERVED',
      detail:
        'no se observan sesiones drinkquest_test_v2 ajenas al diagnóstico; no asumir adopción de procesos',
    };
  }
  return {
    goRevoke: true,
    code: 'GO_REVOKE',
    detail: `legacy=0 active_v2_other=${activeOtherConnections} visibility=ok`,
  };
}

/** Heurística de visibilidad (sin asumir superuser). */
export function assessVisibility(sample) {
  const {
    isSuperuser,
    hasPgReadAllStats,
    totalRows,
    ownUserRows,
    distinctUsernames,
    canSelectStatActivity,
  } = sample;

  if (canSelectStatActivity === false) {
    return {
      sufficient: false,
      reason: 'sin SELECT sobre pg_stat_activity',
    };
  }
  if (isSuperuser || hasPgReadAllStats) {
    return { sufficient: true, reason: 'rol_con_lectura_global_stats' };
  }
  // Si aparecen ≥2 usernames distintos en la DB, hay visibilidad cruzada.
  if ((distinctUsernames || 0) >= 2) {
    return { sufficient: true, reason: 'multi_usename_visible' };
  }
  // Mismo usuario (v2) en varios backends: no prueba ver legacy, pero sí ver peers v2.
  // Para GO_REVOKE sobre legacy necesitamos poder afirmar legacy=0 → insuficiente si solo vemos un usename.
  if ((distinctUsernames || 0) === 1 && (totalRows || 0) >= 1) {
    return {
      sufficient: false,
      reason:
        'solo_un_usename_visible: no se puede afirmar ausencia de drinkquest_test (idle incluidas)',
    };
  }
  if ((ownUserRows || 0) === (totalRows || 0) && (totalRows || 0) <= 1) {
    return {
      sufficient: false,
      reason: 'solo_sesion_diagnostica_visible',
    };
  }
  return {
    sufficient: false,
    reason: 'visibilidad_indeterminada',
  };
}

function offlineMain() {
  let failed = 0;
  const ok = (label, cond) => {
    if (cond) info(`OK ${label}`);
    else {
      failed += 1;
      console.error(`FAIL ${label}`);
    }
  };

  ok('pinned_user_v2', PINNED_IT_USER === E9_8_ACTIVE_USER);
  ok('legacy_listed', LEGACY_COMPROMISED_IT_USERS.includes(E9_8_LEGACY_USER));
  ok('legacy_detector', isLegacyCompromisedItUser(E9_8_LEGACY_USER));
  ok('host_pin', PINNED_IT_HOST.includes('dpg-dc70vra9'));
  ok('db_pin', AUTHORIZED_IT_DATABASE === 'drinkquest_integration_test');

  const id = parsePgUrlIdentity(
    `postgresql://${E9_8_ACTIVE_USER}:x@${PINNED_IT_HOST}:5432/${AUTHORIZED_IT_DATABASE}?sslmode=require`,
  );
  ok('parse_user', id.ok && id.user === E9_8_ACTIVE_USER);
  ok('parse_db', id.ok && id.database === AUTHORIZED_IT_DATABASE);

  const visBad = assessVisibility({
    isSuperuser: false,
    hasPgReadAllStats: false,
    totalRows: 1,
    ownUserRows: 1,
    distinctUsernames: 1,
    canSelectStatActivity: true,
  });
  ok('vis_single_user_insufficient', visBad.sufficient === false);

  const visGood = assessVisibility({
    isSuperuser: false,
    hasPgReadAllStats: true,
    totalRows: 5,
    ownUserRows: 3,
    distinctUsernames: 2,
    canSelectStatActivity: true,
  });
  ok('vis_pg_read_all_stats_ok', visGood.sufficient === true);

  const go = evaluateGoRevoke({
    identityOk: true,
    visibilitySufficient: true,
    legacyConnections: 0,
    activeOtherConnections: 2,
  });
  ok('go_revoke_pass', go.goRevoke === true && go.code === 'GO_REVOKE');

  const noVis = evaluateGoRevoke({
    identityOk: true,
    visibilitySufficient: false,
    legacyConnections: 0,
    activeOtherConnections: 2,
    visibilityReason: 'test',
  });
  ok('no_go_insufficient_vis', noVis.goRevoke === false && noVis.code === 'NO_GO_INSUFFICIENT_VISIBILITY');

  const legacyPresent = evaluateGoRevoke({
    identityOk: true,
    visibilitySufficient: true,
    legacyConnections: 1,
    activeOtherConnections: 2,
  });
  ok('no_go_legacy_present', legacyPresent.code === 'NO_GO_LEGACY_SESSIONS_PRESENT');

  // Falta de permisos no debe mapear a legacy=0 GO
  const fakeZero = evaluateGoRevoke({
    identityOk: true,
    visibilitySufficient: false,
    legacyConnections: 0,
    activeOtherConnections: 0,
    visibilityReason: 'permission_denied_interpreted_elsewhere',
  });
  ok('zero_without_visibility_not_go', fakeZero.goRevoke === false);

  const ps1 = fs.readFileSync(path.join(__dirname, 'fase6-3-7e9-8-pg-revoke.ps1'), 'utf8');
  ok('revoke_ps1_exists', ps1.length > 100);
  ok('revoke_uses_render_api_delete', ps1.includes('/credentials/'));
  ok('revoke_drop_user_forbidden_marker', /SQL_DROP_USER=FORBIDDEN/i.test(ps1));
  ok('revoke_refuses_open_internet', /refuse_0_0_0_0/.test(ps1) && /0\.0\.0\.0\/0/.test(ps1));
  ok('revoke_slash32', ps1.includes('/32'));
  ok('revoke_keeps_strictmode', /Set-StrictMode\s+-Version\s+Latest/.test(ps1));
  ok('revoke_no_execute_drop_sql', !/ExecuteNonQuery.*DROP|\$query.*DROP\s+USER/i.test(ps1));

  const finalPs1 = fs.readFileSync(path.join(__dirname, 'fase6-3-7e9-8-stripe-final.ps1'), 'utf8');
  ok('stripe_final_exists', finalPs1.length > 100);
  ok('stripe_final_webhook_pause', finalPs1.includes('webhook') || finalPs1.includes('WEBHOOK'));

  const autom = fs.readFileSync(path.join(__dirname, 'fase6-3-7e9-stripe-automate.ps1'), 'utf8');
  ok('automate_pg_session_prepare', autom.includes("Mode -eq 'pg-session-prepare'"));
  ok('automate_pg_session_check', autom.includes("Mode -eq 'pg-session-check'"));
  ok('automate_pg_revoke_prepare', autom.includes("Mode -eq 'pg-revoke-prepare'"));
  ok('automate_stripe_final_prepare', autom.includes("Mode -eq 'stripe-final-prepare'"));

  const acta = path.join(__dirname, '..', 'docs', 'FASE6_3_7E9_8_PG_ROTATION_AND_STRIPE_READINESS.md');
  ok('acta_exists', fs.existsSync(acta));

  info(`legacy_user=${E9_8_LEGACY_USER}`);
  info(`active_user=${E9_8_ACTIVE_USER}`);
  info(`postgres_id_default=${E9_8_PINNED_POSTGRES_ID_DEFAULT}`);
  info('prefer_no_external_pg=1');
  info('external_requires_operator_ip_32_explicit_auth=1');
  info('never_restore_compromised_credential=1');
  info('GO_REVOKE_requires_visibility_and_legacy_zero_and_v2_peers=1');

  if (failed) {
    console.error(`[e9.8-pg-session] FAIL count=${failed}`);
    process.exit(1);
  }
  info('OFFLINE_E9_8_PG_SESSION=PASS');
}

async function runLiveCheck(env = process.env) {
  if (String(env.DRINKQUEST_IT_PG_SESSION_CHECK_AUTHORIZED || '') !== '1') {
    throw new Error('pg_session_check_not_authorized');
  }
  if (String(env.DRINKQUEST_IT_WRITE_AUTHORIZED || '') === '1') {
    throw new Error('pg_session_check_must_be_read_only');
  }

  const rawUrl = String(env.DRINKQUEST_TEST_DATABASE_URL || '').trim();
  if (!rawUrl) {
    throw new Error(
      'DRINKQUEST_TEST_DATABASE_URL ausente (External URL con drinkquest_test_v2; no imprimir)',
    );
  }

  delete env.DATABASE_URL;
  const parsed = parsePgUrlIdentity(rawUrl);
  if (!parsed.ok) throw new Error(`url_${parsed.error}`);
  if (parsed.host !== PINNED_IT_HOST.toLowerCase()) throw new Error('host_pin_mismatch');
  if (parsed.database !== AUTHORIZED_IT_DATABASE) throw new Error('database_pin_mismatch');
  if (isLegacyCompromisedItUser(parsed.user)) throw new Error('url_uses_compromised_user');
  if (parsed.user !== E9_8_ACTIVE_USER) throw new Error('url_user_must_be_v2');

  info('mode=check READ_ONLY');
  info(`url_redacted=${redactUrl(rawUrl)}`);
  info(`url_user=${parsed.user}`);
  info(`url_database=${parsed.database}`);
  info(`url_host_suffix=${parsed.host.slice(-28)}`);

  // Prisma solo tras borrar DATABASE_URL
  const { PrismaClient } = await import('@prisma/client');
  const prisma = new PrismaClient({
    datasources: { db: { url: rawUrl } },
    log: ['error'],
  });

  let go = null;
  try {
    await prisma.$connect();
    await prisma.$transaction(
      async (tx) => {
        await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY');
        await tx.$executeRawUnsafe('SET LOCAL statement_timeout = 8000');

        const idRows = await tx.$queryRaw`
          SELECT
            current_database() AS db,
            current_user AS usr,
            session_user AS session_usr,
            pg_backend_pid() AS pid,
            current_setting('is_superuser') AS is_superuser
        `;
        const id = idRows[0];
        info(`current_database=${id.db}`);
        info(`current_user=${id.usr}`);
        info(`session_user=${id.session_usr}`);
        info(`backend_pid=${id.pid}`);
        info(`is_superuser=${id.is_superuser}`);

        const identityOk =
          String(id.db) === AUTHORIZED_IT_DATABASE &&
          String(id.usr) === E9_8_ACTIVE_USER &&
          !isLegacyCompromisedItUser(id.usr);

        if (!identityOk) {
          throw new Error('identity_mismatch_abort');
        }

        let canSelect = true;
        try {
          await tx.$queryRaw`SELECT 1 FROM pg_catalog.pg_stat_activity LIMIT 1`;
        } catch (e) {
          canSelect = false;
          info(`pg_stat_activity_select_error=${e instanceof Error ? e.message : String(e)}`);
        }

        let hasPgReadAllStats = false;
        try {
          const roleRows = await tx.$queryRaw`
            SELECT pg_has_role(current_user, 'pg_read_all_stats', 'MEMBER') AS has_role
          `;
          hasPgReadAllStats = Boolean(roleRows[0]?.has_role);
        } catch {
          hasPgReadAllStats = false;
        }
        info(`has_pg_read_all_stats=${hasPgReadAllStats ? 1 : 0}`);

        let totalRows = 0;
        let ownUserRows = 0;
        let distinctUsernames = 0;
        let legacyConnections = null;
        let activeOtherConnections = null;

        if (canSelect) {
          const agg = await tx.$queryRaw`
            SELECT
              count(*)::int AS total_rows,
              count(*) FILTER (WHERE usename = current_user)::int AS own_user_rows,
              count(DISTINCT usename)::int AS distinct_usernames,
              count(*) FILTER (WHERE usename = ${E9_8_LEGACY_USER})::int AS legacy_all,
              count(*) FILTER (
                WHERE usename = ${E9_8_ACTIVE_USER} AND pid <> pg_backend_pid()
              )::int AS active_v2_other
            FROM pg_catalog.pg_stat_activity
            WHERE datname = current_database()
          `;
          const a = agg[0];
          totalRows = Number(a.total_rows);
          ownUserRows = Number(a.own_user_rows);
          distinctUsernames = Number(a.distinct_usernames);
          legacyConnections = Number(a.legacy_all);
          activeOtherConnections = Number(a.active_v2_other);

          const byUser = await tx.$queryRaw`
            SELECT
              coalesce(usename::text, '(null)') AS usename,
              coalesce(state, '(null)') AS state,
              count(*)::int AS n
            FROM pg_catalog.pg_stat_activity
            WHERE datname = current_database()
            GROUP BY 1, 2
            ORDER BY 1, 2
          `;
          for (const row of byUser) {
            info(`activity usename=${row.usename} state=${row.state} n=${row.n}`);
          }
        } else {
          info('activity_counts=UNAVAILABLE');
        }

        const vis = assessVisibility({
          isSuperuser: String(id.is_superuser).toLowerCase() === 'on',
          hasPgReadAllStats,
          totalRows,
          ownUserRows,
          distinctUsernames,
          canSelectStatActivity: canSelect,
        });
        info(`visibility_sufficient=${vis.sufficient ? 1 : 0}`);
        info(`visibility_reason=${vis.reason}`);
        info(`legacy_connections=${legacyConnections === null ? 'UNKNOWN' : legacyConnections}`);
        info(
          `active_v2_other_excluding_diag=${
            activeOtherConnections === null ? 'UNKNOWN' : activeOtherConnections
          }`,
        );

        go = evaluateGoRevoke({
          identityOk,
          visibilitySufficient: vis.sufficient,
          legacyConnections: legacyConnections === null ? -1 : legacyConnections,
          activeOtherConnections:
            activeOtherConnections === null ? -1 : activeOtherConnections,
          visibilityReason: vis.reason,
        });
        info(`GO_REVOKE=${go.goRevoke ? 1 : 0}`);
        info(`GO_REVOKE_CODE=${go.code}`);
        info(`GO_REVOKE_DETAIL=${go.detail}`);
      },
      { timeout: 15000 },
    );
  } finally {
    await prisma.$disconnect().catch(() => {});
  }

  if (!go?.goRevoke) {
    process.exitCode = 2;
    info('NEXT=abrir ventana IP /32 solo si indispensable, o elevar visibilidad pg_read_all_stats; no revocar');
  } else {
    info('NEXT=pg-revoke-prepare luego DELETE Render credentials drinkquest_test (no DROP USER)');
  }
}

async function main() {
  const mode = (process.argv[2] || 'offline').trim();
  if (mode === 'offline') {
    offlineMain();
    return;
  }
  if (mode === 'check') {
    await runLiveCheck(process.env);
    return;
  }
  throw new Error(`mode_rejected=${mode}`);
}

const isMain = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isMain) {
  main().catch((err) => {
    console.error(`[e9.8-pg-session] FAIL: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
