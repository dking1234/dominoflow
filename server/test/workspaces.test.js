// Workspaces: personal + team workspaces, switching, invites for existing accounts, leaving, moving plans.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { pool } from '../src/db/pool.js';
import { migrate } from '../src/db/migrator.js';
import { createApp } from '../src/app.js';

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

/** A signed-in person; `.use(out)` swaps to the token of a workspace response. */
async function person(name, extra = {}) {
  const email = uniq(name);
  const r = await anon.post('/auth/register', { name, email, password: 'Tester-pass-2026', ...extra });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const p = { email, user: r.data.user, workspaces: r.data.workspaces, api: as(r.data.token) };
  p.use = (out) => {
    p.api = as(out.token);
    p.user = out.user;
    p.workspaces = out.workspaces;
    return p;
  };
  return p;
}

test('sign-up creates a personal workspace; team features are refused there', async () => {
  const ana = await person('ana');
  assert.equal(ana.user.workspace.kind, 'personal');
  assert.equal(ana.user.role, 'admin');
  assert.equal(ana.workspaces.length, 1);

  const inv = await ana.api.post('/invites', { email: uniq('x') });
  assert.equal(inv.status, 409);
  assert.equal(inv.data.code, 'personal_workspace');
  const team = await ana.api.post('/teams', { name: 'Ops' });
  assert.equal(team.status, 409);

  // Dominoes work as usual.
  const d = await ana.api.post('/dominoes', { title: 'Run 5k' });
  assert.equal(d.status, 201);
});

test('signing up with a workspace name also creates a team workspace and opens it', async () => {
  const bo = await person('bo', { orgName: 'Kilimo' });
  assert.equal(bo.user.workspace.kind, 'team');
  assert.equal(bo.user.workspace.name, 'Kilimo');
  assert.deepEqual(bo.workspaces.map((w) => w.kind), ['personal', 'team']);
});

test('create a team workspace, switch between workspaces, data stays separate', async () => {
  const ana = await person('ana');
  await ana.api.post('/dominoes', { title: 'Personal goal' });

  const created = await ana.api.post('/workspaces', { name: 'Acme' });
  assert.equal(created.status, 201);
  ana.use(created.data);
  assert.equal(ana.user.workspace.kind, 'team');
  assert.equal(ana.user.role, 'admin');
  assert.equal(ana.workspaces.length, 2);
  assert.equal((await ana.api.get('/dominoes')).data.dominoes.length, 0);
  await ana.api.post('/dominoes', { title: 'Team goal' });

  const personal = ana.workspaces.find((w) => w.kind === 'personal');
  ana.use((await ana.api.post(`/workspaces/${personal.id}/switch`)).data);
  assert.deepEqual((await ana.api.get('/dominoes')).data.dominoes.map((d) => d.title), ['Personal goal']);

  // The last workspace used is where the next sign-in lands.
  const login = await anon.post('/auth/login', { email: ana.email, password: 'Tester-pass-2026' });
  assert.equal(login.data.user.workspace.id, personal.id);

  // Someone else's workspace can't be opened.
  const other = await person('eve');
  const nope = await other.api.post(`/workspaces/${created.data.user.workspace.id}/switch`);
  assert.equal(nope.status, 404);

  // Rename: admins only for team workspaces.
  const ren = await ana.api.patch(`/workspaces/${created.data.user.workspace.id}`, { name: 'Acme Ltd' });
  assert.equal(ren.data.workspace.name, 'Acme Ltd');
});

test('existing accounts join by invite while signed in; roles are per workspace', async () => {
  const ana = await person('ana', { orgName: 'Acme' });
  const juma = await person('juma');
  const inv = await ana.api.post('/invites', { email: juma.email, role: 'viewer' });
  assert.equal(inv.status, 201, JSON.stringify(inv.data));

  // Wrong account can't use it.
  const eve = await person('eve');
  const wrong = await eve.api.post(`/auth/invites/${inv.data.invite.token}/accept`);
  assert.equal(wrong.status, 422);

  const ok = await juma.api.post(`/auth/invites/${inv.data.invite.token}/accept`);
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  juma.use(ok.data);
  assert.equal(juma.user.workspace.name, 'Acme');
  assert.equal(juma.user.role, 'viewer');
  assert.equal(juma.workspaces.length, 2);

  // Viewer here, admin in their own personal workspace.
  const denied = await juma.api.post('/dominoes', { title: 'x' });
  assert.equal(denied.status, 403);
  const personal = juma.workspaces.find((w) => w.kind === 'personal');
  assert.equal(personal.role, 'admin');

  const people = (await ana.api.get('/users')).data.users;
  assert.deepEqual(
    people.map((p) => [p.name, p.role]).sort(),
    [
      ['ana', 'admin'],
      ['juma', 'viewer'],
    ],
  );

  // Already a member: a second invite is refused.
  const again = await ana.api.post('/invites', { email: juma.email });
  assert.equal(again.status, 409);
  assert.equal(again.data.code, 'already_member');

  // Role change lands in this workspace only.
  await ana.api.patch(`/users/${juma.user.id}`, { role: 'member' });
  assert.equal((await juma.api.post('/dominoes', { title: 'now allowed' })).status, 201);
});

test('removing someone ends their access at once; they land in their personal workspace', async () => {
  const ana = await person('ana', { orgName: 'Acme' });
  const juma = await person('juma');
  const inv = (await ana.api.post('/invites', { email: juma.email })).data.invite;
  juma.use((await juma.api.post(`/auth/invites/${inv.token}/accept`)).data);
  const task = (await ana.api.post('/dominoes', { title: 'Shared task' })).data.domino;
  await ana.api.put(`/dominoes/${task.id}/assignees`, { userIds: [juma.user.id] });

  assert.equal((await ana.api.del(`/users/${juma.user.id}`)).status, 204);
  const stale = await juma.api.get('/dominoes');
  assert.equal(stale.status, 401);
  assert.equal(stale.data.code, 'not_a_member');
  const login = await anon.post('/auth/login', { email: juma.email, password: 'Tester-pass-2026' });
  assert.equal(login.data.user.workspace.kind, 'personal');
  const d = (await ana.api.get('/dominoes')).data.dominoes.find((x) => x.id === task.id);
  assert.deepEqual(d.assignees, []);

  // The last admin can't be removed or leave while others remain.
  const self = await ana.api.del(`/users/${ana.user.id}`);
  assert.equal(self.status, 409);
});

test('leaving a workspace', async () => {
  const ana = await person('ana', { orgName: 'Acme' });
  const juma = await person('juma');
  const inv = (await ana.api.post('/invites', { email: juma.email })).data.invite;
  juma.use((await juma.api.post(`/auth/invites/${inv.token}/accept`)).data);
  const acme = juma.user.workspace.id;

  const blocked = await ana.api.post(`/workspaces/${acme}/leave`);
  assert.equal(blocked.status, 409);
  assert.equal(blocked.data.code, 'last_admin');

  const left = await juma.api.post(`/workspaces/${acme}/leave`);
  assert.equal(left.status, 200);
  juma.use(left.data);
  assert.equal(juma.user.workspace.kind, 'personal');
  assert.equal(juma.workspaces.length, 1);

  const personal = await juma.api.post(`/workspaces/${juma.user.workspace.id}/leave`);
  assert.equal(personal.status, 409);
});

test('move a plan between workspaces: subtree moves, cross-plan links are cut, outsiders unassigned', async () => {
  const ana = await person('ana');
  const personalId = ana.user.workspace.id;
  const goal = (await ana.api.post('/dominoes', { title: 'Side project', dueAt: new Date(Date.now() + 864e5 * 9).toISOString() })).data.domino;
  const step = (await ana.api.post('/dominoes', { title: 'Build it', parentId: goal.id })).data.domino;
  const other = (await ana.api.post('/dominoes', { title: 'Other plan' })).data.domino;
  // "Other plan" waits on "Build it".
  await ana.api.post('/edges', { fromId: step.id, toId: other.id });
  assert.equal((await ana.api.get('/dominoes')).data.dominoes.find((d) => d.id === other.id).state, 'locked');

  // Create a team workspace with juma in it, switch back to personal.
  const acme = (await ana.api.post('/workspaces', { name: 'Acme' })).data;
  const acmeId = acme.user.workspace.id;
  ana.use((await ana.api.post(`/workspaces/${personalId}/switch`)).data);

  // Sub-dominoes can't be moved on their own.
  const sub = await ana.api.post(`/dominoes/${step.id}/move`, { workspaceId: acmeId });
  assert.equal(sub.status, 422);

  const moved = await ana.api.post(`/dominoes/${goal.id}/move`, { workspaceId: acmeId });
  assert.equal(moved.status, 200, JSON.stringify(moved.data));
  assert.deepEqual(moved.data, { moved: 2, dependenciesRemoved: 1, assignmentsRemoved: 0 });

  const left = (await ana.api.get('/dominoes')).data.dominoes;
  assert.deepEqual(left.map((d) => d.title), ['Other plan']);
  assert.equal(left[0].state, 'standing'); // no longer waiting on a domino in another workspace

  ana.use((await ana.api.post(`/workspaces/${acmeId}/switch`)).data);
  const there = (await ana.api.get('/dominoes')).data.dominoes;
  assert.deepEqual(there.map((d) => d.title).sort(), ['Build it', 'Side project']);
  assert.ok(there.every((d) => d.owner_id === ana.user.id));
  assert.equal((await ana.api.get('/edges')).data.edges.length, 0);

  // Back to personal: an assignee who isn't in the personal workspace is dropped.
  const juma = await person('juma');
  const inv = (await ana.api.post('/invites', { email: juma.email })).data.invite;
  await juma.api.post(`/auth/invites/${inv.token}/accept`);
  await ana.api.put(`/dominoes/${step.id}/assignees`, { userIds: [juma.user.id] });
  const back = await ana.api.post(`/dominoes/${goal.id}/move`, { workspaceId: personalId });
  assert.equal(back.data.assignmentsRemoved, 1);

  // Can't move into a workspace you don't belong to, or where you're a viewer.
  const eve = await person('eve');
  ana.use((await ana.api.post(`/workspaces/${personalId}/switch`)).data);
  const foreign = await ana.api.post(`/dominoes/${goal.id}/move`, { workspaceId: eve.user.workspace.id });
  assert.equal(foreign.status, 404);
});
