/* Who may use the instance's AI Coach: admins from the start, anyone else once an admin switches
   it on for them. Hidden from GET /api/config and refused on the Coach routes. Real server.js in a
   child, same harness as server-admin-delete.test.js. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { boundPort } from './helpers.mjs';

const API = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SECRET = crypto.randomBytes(32).toString('hex');
const ADMIN = 'u_adm_1', USER = 'u_usr_1';
const as = uid => {
  const payload = `${uid}:${Date.now() + 86400000}:0`;
  const sid = payload + '.' + crypto.createHmac('sha256', SECRET).update(payload).digest('base64url');
  return { Cookie: `gymsid=${sid}`, 'Content-Type': 'application/json', Origin: 'http://localhost:8080' };
};

async function startServer(t, env = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gym-coach-access-'));
  fs.writeFileSync(path.join(dataDir, 'secret'), SECRET, { mode: 0o600 });
  fs.writeFileSync(path.join(dataDir, 'db.json'), JSON.stringify({
    users: [{ id: ADMIN, name: 'Adminna', admin: true }, { id: USER, name: 'Uma' }], creds: [], subs: [], invites: []
  }));
  fs.writeFileSync(path.join(dataDir, 'coach.json'), JSON.stringify({ enabled: true, provider: 'fixture' }));
  const child = spawn(process.execPath, ['server.js'], {
    cwd: API, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, PORT: '0', DATA_DIR: dataDir, ORIGIN: 'http://localhost:8080', RP_ID: 'localhost', COACH_DISABLED: '', ...env }
  });
  t.after(() => { child.kill('SIGKILL'); fs.rmSync(dataDir, { recursive: true, force: true }); });
  let log = '';
  child.stdout.on('data', d => { log += d; });
  child.stderr.on('data', d => { log += d; });
  const base = `http://127.0.0.1:${await boundPort(child, () => log)}`;
  const call = async (route, uid, body) => {
    const r = await fetch(base + route, { headers: as(uid), ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}) });
    return { status: r.status, body: await r.json() };
  };
  return {
    call,
    set: (id, coach, uid = ADMIN) => call('/api/admin/user/coach', uid, { id, coach }),
    sees: async uid => !!(await call('/api/config', uid)).body.coach,
    db: () => JSON.parse(fs.readFileSync(path.join(dataDir, 'db.json'), 'utf8'))
  };
}

test('admins have the Coach, everyone else only once it is switched on for them', async t => {
  const h = await startServer(t);
  assert.equal(await h.sees(ADMIN), true);
  assert.equal((await h.call('/api/coach/status', ADMIN)).status, 200);

  assert.equal(await h.sees(USER), false);
  for (const [route, body] of [['/api/coach/status'], ['/api/coach/plan', {}], ['/api/coach/ask', { text: 'hi' }]]) {
    const r = await h.call(route, USER, body);
    assert.deepEqual([r.status, r.body.code], [503, 'off'], route);
  }
  assert.equal((await h.call('/api/admin/user?id=' + USER, ADMIN)).body.user.coach, false);

  assert.deepEqual((await h.set(USER, true)).body, { ok: true, id: USER, coach: true });
  assert.equal(await h.sees(USER), true);
  assert.equal((await h.call('/api/coach/status', USER)).status, 200);
  assert.equal(h.db().users.find(u => u.id === USER).coach, true, 'kept across a restart');

  await h.set(USER, false);
  assert.equal(await h.sees(USER), false);
  assert.equal((await h.call('/api/coach/status', USER)).status, 503);
});

test('an admin can be switched off too', async t => {
  const h = await startServer(t);
  await h.set(ADMIN, false);
  assert.equal(await h.sees(ADMIN), false);
  assert.equal((await h.call('/api/coach/status', ADMIN)).status, 503);
});

test('only an admin decides, and only with a boolean for a real profile', async t => {
  const h = await startServer(t);
  assert.equal((await h.set(USER, true, USER)).status, 403);
  assert.equal(await h.sees(USER), false);
  assert.equal((await h.set(USER, 'yes')).status, 400);
  assert.equal((await h.set('u_nobody', true)).status, 404);
});

test('no Coach on the instance: the admin sees no switch', async t => {
  const h = await startServer(t, { COACH_DISABLED: '1' });
  assert.equal('coach' in (await h.call('/api/admin/user?id=' + USER, ADMIN)).body.user, false);
});
