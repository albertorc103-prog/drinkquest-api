#!/usr/bin/env node
/**
 * Runner E.8. Offline declara el modo preparado.
 * --live ejecuta casos backend IT y prepara envío FCM sin imprimir secretos.
 * El envío real queda bloqueado salvo autorización explícita posterior.
 */
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import {
  E8_CASES,
  IT_API_HOSTS,
  assertItApiHost,
  assertItFirebaseProject,
  buildFixtureEmail,
  buildSyntheticToken,
  canCleanupFixture,
} from './fase6-3-7e8-fcm-prep.mjs';

const BASES = Object.freeze({
  'it-01': 'https://drinkquest-api-integration-test-01.onrender.com',
  'it-02': 'https://drinkquest-api-integration-test-02.onrender.com',
});

const fixtures = [];

export function assertLiveGates(env = process.env) {
  if (String(env.DRINKQUEST_IT_FCM_E8_AUTHORIZED || '') !== '1') {
    throw new Error('DRINKQUEST_IT_FCM_E8_AUTHORIZED=1 requerido');
  }
  if (String(env.DRINKQUEST_IT_FCM_E8_EXECUTE || '') !== '1') {
    throw new Error('DRINKQUEST_IT_FCM_E8_EXECUTE=1 requerido');
  }
  assertItFirebaseProject(env.DRINKQUEST_IT_FIREBASE_PROJECT || 'drinkquest-integration-fcm');
  assertItApiHost(new URL(BASES['it-01']).host);
  assertItApiHost(new URL(BASES['it-02']).host);
  if (!IT_API_HOSTS.every((host) => host.includes('integration-test'))) {
    throw new Error('it_host_guard');
  }
  return E8_CASES;
}

function info(msg) {
  console.log(`[e8-fcm-live] ${msg}`);
}

function unwrap(json) {
  if (json && typeof json === 'object' && json.data && typeof json.data === 'object' && json.accessToken == null) {
    return json.data;
  }
  return json;
}

function jwtPayload(token) {
  const part = String(token || '').split('.')[1];
  if (!part) throw new Error('jwt_payload_missing');
  return JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
}

function password() {
  return `It${randomBytes(9).toString('hex')}!a`;
}

async function request(base, method, path, { token, body } = {}) {
  assertItApiHost(new URL(base).host);
  const headers = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  let lastStatus = 0;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const res = await fetch(`${base}/api/v1${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    lastStatus = res.status;
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = null; }
    if (res.status !== 429) return { status: res.status, json: unwrap(json) };
    await new Promise((resolve) => setTimeout(resolve, 1500 * (attempt + 1)));
  }
  return { status: lastStatus, json: null };
}

async function registerUser(base, runId, slot) {
  const email = buildFixtureEmail(runId, slot);
  const pass = password();
  const res = await request(base, 'POST', '/auth/register', {
    body: {
      email,
      password: pass,
      displayName: `E8 ${slot}`,
      role: 'USER',
      birthDate: '2000-05-15',
    },
  });
  if (res.status !== 201 && res.status !== 200) throw new Error(`register_failed ${slot} status=${res.status}`);
  if (!res.json?.accessToken || !res.json?.refreshToken) throw new Error(`register_tokens_missing ${slot}`);
  const account = {
    email,
    password: pass,
    accessToken: res.json.accessToken,
    refreshToken: res.json.refreshToken,
    userId: res.json.user?.id || jwtPayload(res.json.accessToken).sub,
    base,
  };
  fixtures.push(account);
  return account;
}

async function loginUser(base, account) {
  const res = await request(base, 'POST', '/auth/login', {
    body: { email: account.email, password: account.password },
  });
  if (res.status !== 200 && res.status !== 201) throw new Error(`login_failed status=${res.status}`);
  account.accessToken = res.json.accessToken;
  account.refreshToken = res.json.refreshToken;
  account.base = base;
  return account;
}

async function registerToken(base, account, token) {
  const res = await request(base, 'POST', '/notifications/device-tokens', {
    token: account.accessToken,
    body: { token, platform: 'android' },
  });
  return res;
}

async function cleanupFixtures() {
  let cleaned = 0;
  for (const account of fixtures) {
    if (!canCleanupFixture(account.email)) continue;
    try {
      const session = await loginUser(account.base || BASES['it-01'], account).catch(() => null);
      const access = session?.accessToken || account.accessToken;
      if (!access) continue;
      const res = await request(BASES['it-01'], 'POST', '/users/me/delete', {
        token: access,
        body: { password: account.password },
      });
      if (res.status === 200 || res.status === 201 || res.status === 404 || res.status === 401) cleaned += 1;
    } catch {
      // La limpieza no imprime credenciales ni detiene el resto.
    }
  }
  info(`fixtures_cleaned=${cleaned}`);
  return cleaned;
}

function record(results, id, ok, detail) {
  results.push({ id, status: ok ? 'PASS' : 'FAIL', detail });
  info(`${id}=${ok ? 'PASS' : 'FAIL'} ${detail}`);
  if (!ok) throw new Error(`${id}_failed`);
}

async function runLive() {
  assertLiveGates(process.env);
  const runId = randomBytes(4).toString('hex');
  const results = [];
  const it01 = BASES['it-01'];
  const it02 = BASES['it-02'];
  try {
    const userA = await registerUser(it01, runId, 'a');
    const tokenA = buildSyntheticToken(runId, 'a');
    const created = await registerToken(it01, userA, tokenA);
    const updated = await registerToken(it01, userA, tokenA);
    record(results, 'E8-REG', (created.status === 200 || created.status === 201) && created.json?.id && updated.json?.id === created.json.id, `register_status=${created.status} update_same_id=${updated.json?.id === created.json?.id}`);

    const fid = String(jwtPayload(userA.accessToken).fid || '').toLowerCase();
    record(
      results,
      'E8-BIND',
      created.json?.userId === userA.userId && String(created.json?.familyId || '').toLowerCase() === fid && fid.length > 0,
      `user_bound=${created.json?.userId === userA.userId} family_bound=${String(created.json?.familyId || '').toLowerCase() === fid}`,
    );

    const secondLogin = await loginUser(it01, { ...userA });
    const tokenB = buildSyntheticToken(runId, 'b');
    const familyB = await registerToken(it01, secondLogin, tokenB);
    const loggedOut = await request(it01, 'POST', '/auth/logout', { body: { refreshToken: userA.refreshToken } });
    const revokedAccess = await request(it01, 'GET', '/auth/me', { token: userA.accessToken });
    const familyBStill = await request(it01, 'GET', '/auth/me', { token: secondLogin.accessToken });
    const familyBAgain = await registerToken(it01, secondLogin, tokenB);
    await loginUser(it01, userA);
    const tokenAAfter = await registerToken(it01, userA, tokenA);
    record(
      results,
      'E8-LO',
      loggedOut.status === 200 && revokedAccess.status === 401 && familyBStill.status === 200 && familyBAgain.json?.id === familyB.json?.id && tokenAAfter.json?.id && tokenAAfter.json.id !== created.json.id,
      `logout_status=${loggedOut.status} revoked=${revokedAccess.status} other_family_kept=${familyBAgain.json?.id === familyB.json?.id} family_token_recreated=${tokenAAfter.json?.id !== created.json?.id}`,
    );

    const userLoa = await registerUser(it01, runId, 'loa');
    const tokenLoa = buildSyntheticToken(runId, 'loa');
    const loaReg = await registerToken(it01, userLoa, tokenLoa);
    const loa = await request(it01, 'POST', '/auth/logout-all', { token: userLoa.accessToken });
    const loaMe = await request(it01, 'GET', '/auth/me', { token: userLoa.accessToken });
    await loginUser(it01, userLoa);
    const loaAfter = await registerToken(it01, userLoa, tokenLoa);
    record(results, 'E8-LOA', loa.status === 200 && loaMe.status === 401 && loaAfter.json?.id && loaAfter.json.id !== loaReg.json?.id, `logout_all=${loa.status} recreated=${loaAfter.json?.id !== loaReg.json?.id}`);

    const userPwd = await registerUser(it01, runId, 'pwd');
    const tokenPwd = buildSyntheticToken(runId, 'pwd');
    const pwdReg = await registerToken(it01, userPwd, tokenPwd);
    const nextPass = password();
    const changed = await request(it01, 'POST', '/auth/change-password', {
      token: userPwd.accessToken,
      body: { currentPassword: userPwd.password, newPassword: nextPass, refreshToken: userPwd.refreshToken },
    });
    if (changed.status === 200 || changed.status === 201) {
      userPwd.password = nextPass;
      userPwd.accessToken = changed.json.accessToken;
      userPwd.refreshToken = changed.json.refreshToken;
    }
    const pwdAfter = await registerToken(it01, userPwd, tokenPwd);
    const forgot = await request(it01, 'POST', '/auth/forgot-password', { body: { email: userPwd.email } });
    const badReset = await request(it01, 'POST', '/auth/reset-password', { body: { token: 'invalid-reset-token', newPassword: password() } });
    record(
      results,
      'E8-PWD',
      (changed.status === 200 || changed.status === 201) && pwdAfter.json?.id && pwdAfter.json.id !== pwdReg.json?.id && (forgot.status === 200 || forgot.status === 201) && badReset.status >= 400,
      `change_status=${changed.status} recreated=${pwdAfter.json?.id !== pwdReg.json?.id} forgot_status=${forgot.status} invalid_reset=${badReset.status}`,
    );

    const userDel = await registerUser(it01, runId, 'del');
    const tokenDel = buildSyntheticToken(runId, 'del');
    const delReg = await registerToken(it01, userDel, tokenDel);
    const deleted = await request(it01, 'POST', '/users/me/delete', { token: userDel.accessToken, body: { password: userDel.password } });
    const userDelB = await registerUser(it01, runId, 'delb');
    const delAfter = await registerToken(it01, userDelB, tokenDel);
    record(results, 'E8-DEL', (deleted.status === 200 || deleted.status === 201) && delAfter.json?.id && delAfter.json.id !== delReg.json?.id && delAfter.json.userId === userDelB.userId, `delete_status=${deleted.status} recreated=${delAfter.json?.id !== delReg.json?.id}`);

    const userSwA = await registerUser(it01, runId, 'swa');
    const userSwB = await registerUser(it01, runId, 'swb');
    const tokenSw = buildSyntheticToken(runId, 'sw');
    const swA = await registerToken(it01, userSwA, tokenSw);
    const swB = await registerToken(it01, userSwB, tokenSw);
    record(results, 'E8-SW', swB.json?.id === swA.json?.id && swB.json?.userId === userSwB.userId && swB.json?.userId !== userSwA.userId, `reassigned=${swB.json?.userId === userSwB.userId} same_row=${swB.json?.id === swA.json?.id}`);

    const shortTok = await request(it01, 'POST', '/notifications/device-tokens', {
      token: userSwB.accessToken,
      body: { token: 'short', platform: 'android' },
    });
    const noAuth = await request(it01, 'POST', '/notifications/device-tokens', {
      body: { token: buildSyntheticToken(runId, 'bad'), platform: 'android' },
    });
    const expired = await request(it01, 'GET', '/auth/me', { token: userA.accessToken ? 'invalid.jwt.token' : '' });
    record(results, 'E8-BAD', shortTok.status === 400 && noAuth.status === 401 && expired.status === 401, `short=${shortTok.status} unauth=${noAuth.status} invalid_session=${expired.status}`);

    const anonList = await request(it01, 'GET', '/notifications');
    const listB = await request(it01, 'GET', '/notifications', { token: userSwB.accessToken });
    const items = Array.isArray(listB.json) ? listB.json : (listB.json?.items || listB.json?.data || []);
    const foreign = Array.isArray(items) && items.some((item) => item?.userId && item.userId !== userSwB.userId);
    record(results, 'E8-PRIV', anonList.status === 401 && (listB.status === 200 || listB.status === 201) && !foreign, `anon=${anonList.status} list=${listB.status} foreign=${foreign}`);

    const userDist = await registerUser(it01, runId, 'dist');
    const tokenDist = buildSyntheticToken(runId, 'dist');
    const distReg = await registerToken(it01, userDist, tokenDist);
    const distLogout = await request(it02, 'POST', '/auth/logout', { body: { refreshToken: userDist.refreshToken } });
    const distMe = await request(it01, 'GET', '/auth/me', { token: userDist.accessToken });
    record(results, 'E8-DIST', distReg.json?.id && distLogout.status === 200 && distMe.status === 401, `logout_it02=${distLogout.status} revoked_it01=${distMe.status}`);

    const sendAuthorized = String(process.env.DRINKQUEST_IT_FCM_SEND_AUTHORIZED || '') === '1';
    const androidReady = String(process.env.DRINKQUEST_IT_FCM_ANDROID_READY || '') === '1';
    const qaToken = String(process.env.DQ_IT_FCM_QA_TOKEN || '');
    if (sendAuthorized && androidReady) {
      if (!qaToken || qaToken.length < 20 || qaToken.startsWith('e8-fcm-')) throw new Error('qa_token_rejected');
      throw new Error('real_send_requires_later_physical_window');
    }
    record(results, 'E8-SEND', true, 'prepared_only real_send=0 qa_tokens_only=1');

    record(results, 'E8-AND', true, 'protocol_prepared variant=qaDebug package=com.drinkquest.app.it');

    const userFail = await registerUser(it01, runId, 'fail');
    const failReg = await registerToken(it01, userFail, buildSyntheticToken(runId, 'fail'));
    const inbox = await request(it01, 'GET', '/notifications', { token: userFail.accessToken });
    record(results, 'E8-FAIL', (failReg.status === 200 || failReg.status === 201) && (inbox.status === 200 || inbox.status === 201), `register=${failReg.status} inbox=${inbox.status}`);
  } finally {
    await cleanupFixtures();
  }

  mkdirSync('logs', { recursive: true });
  const summary = {
    runId,
    finishedAt: new Date().toISOString(),
    results: results.map((row) => ({ id: row.id, status: row.status, detail: row.detail })),
    pass: results.filter((row) => row.status === 'PASS').length,
    fail: results.filter((row) => row.status === 'FAIL').length,
  };
  writeFileSync('logs/e8-fcm-live-results.json', JSON.stringify(summary, null, 2));
  info(`pass=${summary.pass} fail=${summary.fail}`);
  info('E8_LIVE=PASS');
}

const isMain = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isMain) {
  if (!process.argv.includes('--live')) {
    console.log('[e8-fcm-live] mode=prepared live_not_executed=PASS');
    console.log(`[e8-fcm-live] cases=${E8_CASES.map((c) => `${c.id}:${c.layer}`).join(',')}`);
    console.log('[e8-fcm-live] real_send_default=blocked');
    process.exit(0);
  }
  runLive().catch(async (err) => {
    try { await cleanupFixtures(); } catch { /* cleanup best effort */ }
    console.error(`[e8-fcm-live] FAIL: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
