// Phase 3: teams, invites, permissions, assignment.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { pool } from '../src/db/pool.js';
import { migrate } from '../src/db/migrator.js';
import { createApp } from '../src/app.js';
import { scoreCandidate } from '../src/engine/assign.js';

let server;
let base;
before(async () => {
  await migrate({ quiet: true });
  server = http.createServer(createApp()).listen(0);
  base = `http://127.0.0.1:${server.address().port}/api/v1`;
});
after(async () => {
  server.close();
  await pool.end();
});

let n = 0;
const uniq = (p) => `${p}-${Date.now()}-${(n += 1)}@t.io`;

/** Tiny API client bound to one user. */
function as(token) {
  const call = async (method, path, body) => {
    const r = await fetch(`${base}${path}`, {
      method,
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = r.status === 204 ? null : await r.json().catch(() => null);
    return { status: r.status, data };
  };
  return {
    get: (p) => call('GET', p),
    post: (p, b) => call('POST', p, b ?? {}),
    patch: (p, b) => call('PATCH', p, b),
    put: (p, b) => call('PUT', p, b),
    del: (p) => call('DELETE', p),
  };
}
const anon = as(null);

async function register(body) {
  const r = await anon.post('/auth/register', { password: 'Tester-pass-2026', ...body });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return { ...r.data.user, api: as(r.data.token) };
}

/** A workspace with an admin, plus people joined through invites. */
async function workspace(people = []) {
  const admin = await register({ name: 'Admin', email: uniq('admin'), orgName: 'WS' });
  const team = (await admin.api.post('/teams', { name: `Field ${n}` })).data.team;
  const out = { admin, team };
  for (const [key, role, inTeam] of people) {
    const email = uniq(key);
    const inv = await admin.api.post('/invites', { email, role, teamId: inTeam ? team.id : undefined });
    assert.equal(inv.status, 201, JSON.stringify(inv.data));
    const token = new URL(inv.data.invite.link).searchParams.get('invite');
    out[key] = await register({ name: key, email, inviteToken: token });
  }
  return out;
}

// ------------------------------------------------------------ invites

test('invite link: preview, wrong email, join with role and team, single use, expiry', async () => {
  const admin = await register({ name: 'Asha', email: uniq('asha'), orgName: 'Kilimo team' });
  const team = (await admin.api.post('/teams', { name: 'GPS' })).data.team;
  const email = uniq('juma');
  const inv = (await admin.api.post('/invites', { email, role: 'lead', teamId: team.id })).data.invite;
  assert.match(inv.link, /\/\?invite=/);

  const preview = await anon.get(`/auth/invites/${inv.token}`);
  assert.deepEqual(
    { org: preview.data.orgName, team: preview.data.teamName, role: preview.data.role, by: preview.data.invitedBy },
    { org: 'Kilimo team', team: 'GPS', role: 'lead', by: 'Asha' },
  );

  const wrong = await anon.post('/auth/register', { name: 'X', email: uniq('x'), password: 'Tester-pass-2026', inviteToken: inv.token });
  assert.equal(wrong.status, 422);

  const juma = await register({ name: 'Juma', email, inviteToken: inv.token });
  assert.equal(juma.role, 'lead');
  assert.equal(juma.orgId, admin.orgId);
  const teams = (await juma.api.get('/teams')).data.teams;
  assert.ok(teams[0].members.some((m) => m.name === 'Juma'));

  const reuse = await anon.post('/auth/register', { name: 'Y', email, password: 'Tester-pass-2026', inviteToken: inv.token });
  assert.ok([404, 409].includes(reuse.status));

  const email2 = uniq('late');
  const inv2 = (await admin.api.post('/invites', { email: email2 })).data.invite;
  await pool.query("UPDATE invites SET expires_at = now() - interval '1 minute' WHERE token = $1", [inv2.token]);
  assert.equal((await anon.get(`/auth/invites/${inv2.token}`)).status, 410);
});

test('joining by org id is no longer possible', async () => {
  const admin = await register({ name: 'A', email: uniq('a'), orgName: 'Private' });
  const outsider = await anon.post('/auth/register', { name: 'O', email: uniq('o'), password: 'Tester-pass-2026', orgId: admin.orgId });
  assert.equal(outsider.status, 201);
  assert.notEqual(outsider.data.user.orgId, admin.orgId); // got their own workspace instead
});

test('only admins and leads invite; only admins invite admins', async () => {
  const ws = await workspace([
    ['mem', 'member'],
    ['lead', 'lead'],
  ]);
  assert.equal((await ws.mem.api.post('/invites', { email: uniq('z') })).status, 403);
  assert.equal((await ws.lead.api.post('/invites', { email: uniq('z'), role: 'admin' })).status, 403);
  assert.equal((await ws.lead.api.post('/invites', { email: uniq('z'), role: 'member' })).status, 201);
});

// ------------------------------------------------------------ permissions

test('members work on their own, assigned or unowned dominoes only', async () => {
  const ws = await workspace([['mem', 'member']]);
  const adminTask = (await ws.admin.api.post('/dominoes', { title: 'Admin task' })).data.domino;
  const open = (await ws.admin.api.post('/dominoes', { title: 'Open task', ownerId: null })).data.domino;

  const denied = await ws.mem.api.post(`/dominoes/${adminTask.id}/executions`);
  assert.equal(denied.status, 403);
  assert.match(denied.data.message, /assign/);

  assert.equal((await ws.mem.api.post(`/dominoes/${open.id}/claim`)).status, 200);
  assert.equal((await ws.mem.api.post(`/dominoes/${open.id}/executions`)).status, 200);

  assert.equal((await ws.admin.api.put(`/dominoes/${adminTask.id}/assignees`, { userIds: [ws.mem.id] })).status, 200);
  assert.equal((await ws.mem.api.post(`/dominoes/${adminTask.id}/start`)).status, 200);

  // Assigned is not owner: members still cannot edit or archive it.
  assert.equal((await ws.mem.api.patch(`/dominoes/${adminTask.id}`, { title: 'Renamed' })).status, 403);
  assert.equal((await ws.mem.api.del(`/dominoes/${adminTask.id}`)).status, 403);

  // Their own domino: full control.
  const mine = (await ws.mem.api.post('/dominoes', { title: 'Mine' })).data.domino;
  assert.equal((await ws.mem.api.patch(`/dominoes/${mine.id}`, { title: 'Mine v2' })).status, 200);
  // ...but not chaining someone else's domino behind theirs.
  assert.equal((await ws.mem.api.post('/edges', { fromId: mine.id, toId: adminTask.id })).status, 403);
  assert.equal((await ws.mem.api.post('/edges', { fromId: adminTask.id, toId: mine.id })).status, 201);
});

test('viewers can read but not change anything', async () => {
  const ws = await workspace([['viewer', 'viewer']]);
  await ws.admin.api.post('/dominoes', { title: 'Visible', ownerId: null });
  assert.equal((await ws.viewer.api.get('/dominoes')).data.dominoes.length, 1);
  assert.equal((await ws.viewer.api.post('/dominoes', { title: 'Nope' })).status, 403);
  const d = (await ws.viewer.api.get('/dominoes')).data.dominoes[0];
  assert.equal((await ws.viewer.api.post(`/dominoes/${d.id}/executions`)).status, 403);
  assert.equal((await ws.viewer.api.post('/ai/decompose', { objective: 'Plan it' })).status, 403);
});

test('a team lead can work on and verify the team’s dominoes', async () => {
  const ws = await workspace([
    ['tl', 'member', true],
    ['worker', 'member', true],
  ]);
  assert.equal((await ws.admin.api.put(`/teams/${ws.team.id}/members/${ws.tl.id}`, { role: 'lead' })).status, 200);
  const d = (await ws.worker.api.post('/dominoes', { title: 'Survey farms', teamId: ws.team.id, impact: 5 })).data.domino;
  assert.equal(d.team_id, ws.team.id);
  const child = (await ws.worker.api.post('/dominoes', { title: 'Visit 10 farms', parentId: d.id })).data.domino;
  assert.equal(child.team_id, ws.team.id); // inherited
  assert.equal((await ws.tl.api.post(`/dominoes/${d.id}/block`)).status, 200);
  assert.equal((await ws.tl.api.post(`/dominoes/${d.id}/unblock`)).status, 200);

  const big = (await ws.worker.api.post('/dominoes', { title: 'Big one', teamId: ws.team.id, impact: 5 })).data.domino;
  await ws.worker.api.post(`/dominoes/${big.id}/executions`);
  assert.equal((await ws.worker.api.post(`/dominoes/${big.id}/verify`)).status, 403); // own work
  assert.equal((await ws.tl.api.post(`/dominoes/${big.id}/verify`)).status, 200);
});

test('owners, teams and assignees must belong to the workspace', async () => {
  const a = await workspace([]);
  const b = await workspace([]);
  assert.equal((await a.admin.api.post('/dominoes', { title: 'x', ownerId: b.admin.id })).status, 422);
  assert.equal((await a.admin.api.post('/dominoes', { title: 'x', teamId: b.team.id })).status, 422);
  const d = (await a.admin.api.post('/dominoes', { title: 'x' })).data.domino;
  assert.equal((await a.admin.api.put(`/dominoes/${d.id}/assignees`, { userIds: [b.admin.id] })).status, 422);
  assert.equal((await b.admin.api.post(`/dominoes/${d.id}/executions`)).status, 404);
  assert.equal((await b.admin.api.put(`/teams/${a.team.id}/members/${b.admin.id}`, {})).status, 404);
});

test('roles: only admins change roles, and the last admin stays admin', async () => {
  const ws = await workspace([['mem', 'member']]);
  assert.equal((await ws.mem.api.patch(`/users/${ws.mem.id}`, { role: 'admin' })).status, 403);
  assert.equal((await ws.mem.api.patch(`/users/${ws.admin.id}`, { skills: ['x'] })).status, 403);
  const self = await ws.mem.api.patch(`/users/${ws.mem.id}`, { skills: [' GIS ', 'gis', 'Reporting'], capacityHoursWeek: 20 });
  assert.deepEqual(self.data.user.skills, ['gis', 'reporting']);
  assert.equal((await ws.admin.api.patch(`/users/${ws.admin.id}`, { role: 'member' })).status, 409);
  assert.equal((await ws.admin.api.patch(`/users/${ws.mem.id}`, { role: 'lead' })).status, 200);
  // New role applies immediately, without signing in again.
  assert.equal((await ws.mem.api.post('/teams', { name: 'Leads can create' })).status, 201);
});

test('teams: members cannot create; last team lead cannot leave', async () => {
  const ws = await workspace([['mem', 'member', true]]);
  assert.equal((await ws.mem.api.post('/teams', { name: 'Nope' })).status, 403);
  assert.equal((await ws.admin.api.post('/teams', { name: ws.team.name })).status, 409);
  assert.equal((await ws.admin.api.del(`/teams/${ws.team.id}/members/${ws.admin.id}`)).status, 409);
  assert.equal((await ws.admin.api.del(`/teams/${ws.team.id}/members/${ws.mem.id}`)).status, 204);
});

// ------------------------------------------------------------ assignment

test('scoreCandidate: skills, load and record all count', () => {
  const user = { skills: ['gis'], capacity_hours_week: 30 };
  const match = scoreCandidate({ skillsNeeded: ['gis'], user, load: { openHours: 0 }, record: null });
  const noMatch = scoreCandidate({ skillsNeeded: ['gis'], user: { ...user, skills: [] }, load: { openHours: 0 }, record: null });
  const busy = scoreCandidate({ skillsNeeded: ['gis'], user, load: { openHours: 30 }, record: null });
  const late = scoreCandidate({ skillsNeeded: ['gis'], user, load: { openHours: 0 }, record: { falls: 10, on_time: 2 } });
  assert.ok(match.score > noMatch.score && match.score > busy.score && match.score > late.score);
  assert.match(match.reason, /has gis/);
  assert.match(late.reason, /20% on time/);
});

test('suggestions put skilled, free team members first', async () => {
  const ws = await workspace([
    ['gisPro', 'member', true],
    ['busyPro', 'member', true],
    ['outsider', 'member', false],
  ]);
  await ws.gisPro.api.patch(`/users/${ws.gisPro.id}`, { skills: ['gis'] });
  await ws.busyPro.api.patch(`/users/${ws.busyPro.id}`, { skills: ['gis'], capacityHoursWeek: 10 });
  await ws.outsider.api.patch(`/users/${ws.outsider.id}`, { skills: ['gis'] });
  for (let i = 0; i < 3; i++) await ws.busyPro.api.post('/dominoes', { title: `Load ${i}`, effortEstMin: 240 });

  const d = (await ws.admin.api.post('/dominoes', { title: 'Map the farms', teamId: ws.team.id, skills: ['GIS'] })).data.domino;
  const s = (await ws.admin.api.get(`/dominoes/${d.id}/suggest-assignees`)).data.suggestions;
  assert.equal(s[0].name, 'gisPro');
  const idx = (name) => s.findIndex((x) => x.name === name);
  assert.ok(idx('busyPro') > idx('gisPro'));
  assert.ok(idx('outsider') > idx('busyPro')); // not in the team
  assert.match(s.find((x) => x.name === 'busyPro').reason, /12h open of 10h\/week/);
});

test('next-best follows assignments, not just ownership', async () => {
  const ws = await workspace([['mem', 'member']]);
  const d = (await ws.admin.api.post('/dominoes', { title: 'Handed over' })).data.domino;
  const titles = async (u) => (await u.api.get('/me/next')).data.next.map((x) => x.title);
  assert.ok((await titles(ws.admin)).includes('Handed over'));
  await ws.admin.api.put(`/dominoes/${d.id}/assignees`, { userIds: [ws.mem.id] });
  assert.ok(!(await titles(ws.admin)).includes('Handed over'));
  assert.ok((await titles(ws.mem)).includes('Handed over'));
  const list = (await ws.admin.api.get('/dominoes')).data.dominoes.find((x) => x.id === d.id);
  assert.deepEqual(list.assignees.map((a) => a.name), ['mem']);
});

test('workload insights flag overload and one person holding most of a plan', async () => {
  const ws = await workspace([['juma', 'member']]);
  await ws.juma.api.patch(`/users/${ws.juma.id}`, { capacityHoursWeek: 5 });
  const plan = (await ws.admin.api.post('/dominoes', { title: 'Launch v2' })).data.domino;
  for (let i = 0; i < 4; i++) {
    const t = (await ws.admin.api.post('/dominoes', { title: `J${i}`, parentId: plan.id, effortEstMin: 120 })).data.domino;
    await ws.admin.api.put(`/dominoes/${t.id}/assignees`, { userIds: [ws.juma.id] });
  }
  await ws.admin.api.post('/dominoes', { title: 'A0', parentId: plan.id, effortEstMin: 60 });
  const w = (await ws.admin.api.get('/insights/workload')).data.warnings;
  const kinds = w.map((x) => `${x.kind}:${x.name}`).sort();
  assert.deepEqual(kinds, ['concentration:juma', 'overload:juma']);
  assert.match(w.find((x) => x.kind === 'concentration').message, /juma holds 89% of the open work in “Launch v2”/);
});

test('team leaderboard only lists that team', async () => {
  const ws = await workspace([
    ['inTeam', 'member', true],
    ['notInTeam', 'member', false],
  ]);
  const names = (await ws.admin.api.get(`/rewards/leaderboard?teamId=${ws.team.id}`)).data.leaderboard.map((x) => x.name);
  assert.deepEqual(names.sort(), ['Admin', 'inTeam']);
});
