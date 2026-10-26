// Phase 3: comments, @mentions, attachments, sign-off, per-domino timeline.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { existsSync } from 'node:fs';
import { pool } from '../src/db/pool.js';
import { migrate } from '../src/db/migrator.js';
import { createApp } from '../src/app.js';
import { storagePath } from '../src/engine/collab.js';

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
  const call = async (method, path, body, headers = {}) => {
    const raw = body instanceof Uint8Array;
    const r = await fetch(`${base}${path}`, {
      method,
      headers: {
        'content-type': raw ? 'application/octet-stream' : 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
    });
    const type = r.headers.get('content-type') || '';
    const data = r.status === 204 ? null : type.includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer());
    return { status: r.status, data, headers: r.headers };
  };
  return {
    get: (p) => call('GET', p),
    post: (p, b, h) => call('POST', p, b ?? {}, h),
    patch: (p, b) => call('PATCH', p, b),
    put: (p, b) => call('PUT', p, b),
    del: (p) => call('DELETE', p),
  };
}
const anon = as(null);
async function register(name, extra = {}) {
  const email = uniq(name);
  const r = await anon.post('/auth/register', { name, email, password: 'Tester-pass-2026', ...extra });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return { email, user: r.data.user, api: as(r.data.token) };
}
/** A team workspace: admin ana, plus people invited with roles. */
async function team(people = []) {
  const ana = await register('ana', { orgName: 'Acme' });
  const out = { ana };
  for (const [name, role] of people) {
    const p = await register(name);
    const inv = (await ana.api.post('/invites', { email: p.email, role })).data.invite;
    const acc = await p.api.post(`/auth/invites/${inv.token}/accept`);
    p.api = as(acc.data.token);
    p.user = acc.data.user;
    out[name] = p;
  }
  return out;
}
const mk = async (p, body) => {
  const r = await p.api.post('/dominoes', body);
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return r.data.domino;
};
// Event rows carry their own type in `type`='event'; the original event name is kept in `event`.
const EV = (t) => t.event;
const inbox = async (p) => (await p.api.get('/notifications')).data.notifications;
const upload = (p, dominoId, name, bytes, mime = 'text/plain') =>
  p.api.post(`/dominoes/${dominoId}/attachments`, new Uint8Array(bytes), {
    'x-filename': encodeURIComponent(name),
    'x-content-type': mime,
  });

// ------------------------------------------------------------ comments + mentions

test('comments: post, mention, notify watchers once, edit, delete; viewers read only', async () => {
  const { ana, juma, eve, vic } = await team([['juma', 'member'], ['eve', 'member'], ['vic', 'viewer']]);
  const outsider = await register('zed');
  const d = await mk(ana, { title: 'Fix login bug' });
  await ana.api.put(`/dominoes/${d.id}/assignees`, { userIds: [juma.user.id] });

  // eve comments and mentions ana; juma (assignee) is a watcher; the outsider mention is ignored.
  const c1 = await eve.api.post(`/dominoes/${d.id}/comments`, {
    body: '@ana can you check the logs?',
    mentions: [ana.user.id, outsider.user.id, eve.user.id],
  });
  assert.equal(c1.status, 201, JSON.stringify(c1.data));
  assert.deepEqual(c1.data.comment.mentions, [ana.user.id]);

  const anaInbox = await inbox(ana);
  assert.equal(anaInbox.filter((x) => x.domino_id === d.id).length, 1, 'mentioned owner gets one notification, not two');
  assert.equal(anaInbox[0].kind, 'mention');
  assert.match(anaInbox[0].title, /eve mentioned you on Fix login bug/);
  const jumaInbox = await inbox(juma);
  assert.equal(jumaInbox[0].kind, 'comment');
  assert.equal((await inbox(eve)).length, 0, 'no notification for your own comment');

  // eve is now a watcher: ana's reply reaches eve and juma.
  await ana.api.post(`/dominoes/${d.id}/comments`, { body: 'Looking now' });
  assert.equal((await inbox(eve))[0].kind, 'comment');

  // Viewers can read but not comment.
  assert.equal((await vic.api.post(`/dominoes/${d.id}/comments`, { body: 'hi' })).status, 403);
  const detail = (await vic.api.get(`/dominoes/${d.id}/detail`)).data;
  assert.equal(detail.can.comment, false);
  const comments = detail.timeline.filter((t) => t.type === 'comment');
  assert.deepEqual(comments.map((c) => c.author_name), ['eve', 'ana']);
  assert.deepEqual(comments[0].mentions.map((m) => m.name), ['ana']);

  // Edit: author only; a newly mentioned person is notified.
  const cid = c1.data.comment.id;
  assert.equal((await juma.api.patch(`/comments/${cid}`, { body: 'nope' })).status, 403);
  const before = (await inbox(juma)).length;
  assert.equal((await eve.api.patch(`/comments/${cid}`, { body: '@ana @juma logs please', mentions: [ana.user.id, juma.user.id] })).status, 204);
  const after = await inbox(juma);
  assert.equal(after.length, before + 1);
  assert.equal(after[0].kind, 'mention');
  assert.equal((await inbox(ana)).filter((x) => x.kind === 'mention').length, 1, 'ana not re-notified');

  // Delete: author or admin; comment count on the board follows.
  assert.equal((await juma.api.del(`/comments/${cid}`)).status, 403);
  assert.equal((await ana.api.del(`/comments/${cid}`)).status, 204);
  const row = (await ana.api.get('/dominoes')).data.dominoes.find((x) => x.id === d.id);
  assert.equal(row.comment_count, 1);

  // Empty and cross-workspace.
  assert.equal((await ana.api.post(`/dominoes/${d.id}/comments`, { body: '   ' })).status, 422);
  assert.equal((await outsider.api.post(`/dominoes/${d.id}/comments`, { body: 'x' })).status, 404);
});

// ------------------------------------------------------------ attachments

test('attachments: upload, attach to a comment, download, permissions, size limit, delete', async () => {
  const { ana, juma, eve } = await team([['juma', 'member'], ['eve', 'member']]);
  const outsider = await register('zed');
  const d = await mk(ana, { title: 'Quarterly report' });

  const up = await upload(juma, d.id, '../../etc/Report Q3.pdf', Buffer.from('%PDF-1.4 hello'), 'application/pdf');
  assert.equal(up.status, 201, JSON.stringify(up.data));
  const a = up.data.attachment;
  assert.equal(a.filename, 'Report Q3.pdf', 'path parts stripped');
  assert.equal(a.size_bytes, 14);

  // Attach it to a comment; someone else's file can't be attached.
  const other = (await upload(eve, d.id, 'notes.txt', Buffer.from('notes'))).data.attachment;
  const bad = await juma.api.post(`/dominoes/${d.id}/comments`, { body: 'see file', attachmentIds: [other.id] });
  assert.equal(bad.status, 422);
  const ok = await juma.api.post(`/dominoes/${d.id}/comments`, { body: '', attachmentIds: [a.id] });
  assert.equal(ok.status, 201, 'a comment can be just a file');

  const detail = (await ana.api.get(`/dominoes/${d.id}/detail`)).data;
  const withFile = detail.timeline.find((t) => t.type === 'comment');
  assert.deepEqual(withFile.attachments.map((x) => x.filename), ['Report Q3.pdf']);
  assert.deepEqual(detail.files.map((x) => x.filename), ['notes.txt'], 'loose files listed separately');
  assert.equal(detail.allFiles.length, 2);

  // Download: inline for PDFs, forced download otherwise; never across workspaces.
  const dl = await ana.api.get(`/attachments/${a.id}`);
  assert.equal(dl.status, 200);
  assert.equal(dl.data.toString(), '%PDF-1.4 hello');
  assert.equal(dl.headers.get('content-type'), 'application/pdf');
  assert.equal(dl.headers.get('x-content-type-options'), 'nosniff');
  const txt = await ana.api.get(`/attachments/${other.id}`);
  assert.equal(txt.headers.get('content-type'), 'application/octet-stream');
  assert.match(txt.headers.get('content-disposition'), /^attachment;/);
  assert.equal((await outsider.api.get(`/attachments/${a.id}`)).status, 404);

  // Delete: uploader or a lead/admin.
  assert.equal((await juma.api.del(`/attachments/${other.id}`)).status, 403);
  const stored = (await pool.query('SELECT storage_key FROM attachments WHERE id = $1', [other.id])).rows[0].storage_key;
  assert.ok(existsSync(storagePath(stored)));
  assert.equal((await eve.api.del(`/attachments/${other.id}`)).status, 204);
  assert.equal(existsSync(storagePath(stored)), false, 'file removed from disk');
  assert.equal((await ana.api.get(`/attachments/${other.id}`)).status, 404);

  // Deleting a comment removes its files.
  const cid = ok.data.comment.id;
  await juma.api.del(`/comments/${cid}`);
  assert.equal((await ana.api.get(`/attachments/${a.id}`)).status, 404);

  // Limits.
  assert.equal((await upload(juma, d.id, 'empty.txt', Buffer.alloc(0))).status, 422);
  const big = await upload(juma, d.id, 'big.bin', Buffer.alloc(10 * 1024 * 1024 + 10));
  assert.equal(big.status, 413);
});

// ------------------------------------------------------------ sign-off

test('sign-off: finishing waits for a lead, approve makes it fall with points to the doer', async () => {
  const { ana, juma, lee } = await team([['juma', 'member'], ['lee', 'lead']]);
  const plan = await mk(ana, { title: 'Release' });
  const d = await mk(ana, { title: 'Write release notes', parentId: plan.id, requiresApproval: true, impact: 4 });
  await ana.api.put(`/dominoes/${d.id}/assignees`, { userIds: [juma.user.id] });

  const done = await juma.api.post(`/dominoes/${d.id}/executions`, {});
  assert.equal(done.status, 200, JSON.stringify(done.data));
  assert.equal(done.data.result.awaitingApproval, true);
  assert.deepEqual(done.data.fell, []);
  let row = (await ana.api.get('/dominoes')).data.dominoes.find((x) => x.id === d.id);
  assert.equal(row.state, 'tipping');
  assert.equal(row.approval_requested_by, juma.user.id);
  assert.ok(Number(row.progress) < 1);
  assert.notEqual((await ana.api.get('/dominoes')).data.dominoes.find((x) => x.id === plan.id).state, 'fallen');

  // Leads are told; more work can't be logged while waiting.
  assert.equal((await inbox(lee))[0].kind, 'approval_request');
  assert.equal((await inbox(ana))[0].kind, 'approval_request');
  assert.equal((await juma.api.post(`/dominoes/${d.id}/executions`, {})).status, 409);

  // Members can't sign off.
  assert.equal((await juma.api.post(`/dominoes/${d.id}/approve`)).status, 403);
  assert.equal((await juma.api.get(`/dominoes/${d.id}/detail`)).data.can.approve, false);
  assert.equal((await lee.api.get(`/dominoes/${d.id}/detail`)).data.can.approve, true);

  const ok = await lee.api.post(`/dominoes/${d.id}/approve`);
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.deepEqual(ok.data.fell.sort(), [d.id, plan.id].sort(), 'the plan falls with its last child');
  const credit = await pool.query("SELECT user_id FROM reward_ledger WHERE domino_id = $1 AND kind = 'fall'", [d.id]);
  assert.equal(credit.rows[0].user_id, juma.user.id, 'points go to whoever did the work');
  assert.equal((await inbox(juma))[0].kind, 'approved');
  assert.equal((await lee.api.post(`/dominoes/${d.id}/approve`)).status, 409);

  const events = (await ana.api.get(`/dominoes/${d.id}/detail`)).data.timeline.filter((t) => t.type === 'event').map(EV);
  assert.ok(events.includes('approval.requested') && events.includes('approval.approved') && events.includes('domino.fell'));
});

test('sign-off: reject sends it back with the reason; own work needs someone else unless nobody can', async () => {
  const { ana, lee } = await team([['lee', 'lead']]);
  const d = await mk(lee, { title: 'Budget', requiresApproval: true, execRequired: 2 });
  await lee.api.post(`/dominoes/${d.id}/executions`, {});
  await lee.api.post(`/dominoes/${d.id}/executions`, {});

  // lee did the work: ana (admin) must sign off, not lee.
  const self = await lee.api.post(`/dominoes/${d.id}/approve`);
  assert.equal(self.status, 403);
  assert.match(self.data.message, /someone else/);

  assert.equal((await ana.api.post(`/dominoes/${d.id}/reject`, { reason: '' })).status, 422);
  const back = await ana.api.post(`/dominoes/${d.id}/reject`, { reason: 'Add the travel line' });
  assert.equal(back.status, 200);
  const row = (await ana.api.get('/dominoes')).data.dominoes.find((x) => x.id === d.id);
  assert.deepEqual([row.exec_done, row.approval_requested_at], [1, null]);
  assert.equal(Number(row.progress), 0.5);
  const tl = (await ana.api.get(`/dominoes/${d.id}/detail`)).data.timeline;
  const note = tl.find((t) => t.type === 'comment');
  assert.deepEqual([note.kind, note.body, note.author_name], ['rejection', 'Add the travel line', 'ana']);
  assert.equal((await inbox(lee))[0].kind, 'rejected');
  assert.equal((await ana.api.del(`/comments/${note.id}`)).status, 409, 'sign-off notes stay');

  // Finish again; turning sign-off off lets it fall straight away, credited to lee.
  await lee.api.post(`/dominoes/${d.id}/executions`, {});
  const off = await lee.api.put(`/dominoes/${d.id}/requires-approval`, { required: false });
  assert.equal(off.status, 200, JSON.stringify(off.data));
  assert.deepEqual(off.data.fell, [d.id]);
  const credit = await pool.query("SELECT user_id FROM reward_ledger WHERE domino_id = $1 AND kind = 'fall'", [d.id]);
  assert.equal(credit.rows[0].user_id, lee.user.id);

  // In a personal workspace you are the only approver, so you can sign off your own work.
  const solo = await register('solo');
  const p = await mk(solo, { title: 'Check myself', requiresApproval: true });
  await solo.api.post(`/dominoes/${p.id}/executions`, {});
  assert.equal((await solo.api.post(`/dominoes/${p.id}/approve`)).status, 200);
});

// ------------------------------------------------------------ timeline + move

test('timeline mixes comments and history in order; comments and files move with a plan', async () => {
  const ana = await register('ana');
  const d = await mk(ana, { title: 'Garden' });
  await ana.api.post(`/dominoes/${d.id}/comments`, { body: 'buy seeds' });
  await upload(ana, d.id, 'plan.png', Buffer.from([0x89, 0x50, 0x4e, 0x47]), 'image/png');
  await ana.api.post(`/dominoes/${d.id}/start`);
  const tl = (await ana.api.get(`/dominoes/${d.id}/detail`)).data.timeline;
  // created -> comment -> file -> started, oldest first
  const kinds = tl.map((t) => (t.type === 'comment' ? 'comment' : t.type === 'event' ? EV(t) : '?'));
  assert.deepEqual(kinds, ['domino.created', 'comment', 'attachment.added', 'domino.started']);

  const team = (await ana.api.post('/workspaces', { name: 'Home' })).data;
  const personalId = ana.user.workspace.id;
  const back = as(team.token);
  const sw = (await back.post(`/workspaces/${personalId}/switch`)).data;
  const api = as(sw.token);
  const moved = await api.post(`/dominoes/${d.id}/move`, { workspaceId: team.user.workspace.id });
  assert.equal(moved.status, 200, JSON.stringify(moved.data));
  const there = as(team.token);
  const detail = (await there.get(`/dominoes/${d.id}/detail`)).data;
  assert.equal(detail.timeline.filter((t) => t.type === 'comment').length, 1);
  assert.equal(detail.files.length, 1);
  assert.equal((await there.get(`/attachments/${detail.files[0].id}`)).status, 200);
});
