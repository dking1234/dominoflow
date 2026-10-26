// Personal productivity: habits and streaks, today's picks, focus sessions, reminders, weekly review.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { pool, tx } from '../src/db/pool.js';
import { migrate } from '../src/db/migrator.js';
import { createApp } from '../src/app.js';
import { streakFor } from '../src/engine/personal.js';
import { fireDueReminders, nextReminder } from '../src/engine/reminders.js';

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
  };
}
async function person(name, extra = {}) {
  const email = uniq(name);
  const r = await as(null).post('/auth/register', { name, email, password: 'Tester-pass-2026', timezone: 'Africa/Dar_es_Salaam', ...extra });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return { email, user: r.data.user, api: as(r.data.token) };
}
const mk = async (p, body) => {
  const r = await p.api.post('/dominoes', body);
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return r.data.domino;
};
const done = (p, id) => p.api.post(`/dominoes/${id}/executions`, {});
const row = async (id) => (await pool.query('SELECT * FROM dominoes WHERE id = $1', [id])).rows[0];
/** Pretend a habit was finished `days` ago (its log entry and fell_at move back with it). */
async function backdate(id, days) {
  await pool.query(`UPDATE dominoes SET fell_at = now() - make_interval(days => $2) WHERE id = $1`, [id, days]);
  await pool.query(
    `UPDATE habit_log SET period = period - $2::int WHERE domino_id = $1 AND period = (SELECT max(period) FROM habit_log WHERE domino_id = $1)`,
    [id, days],
  );
}

// ------------------------------------------------------------ streak rules

test('streaks: daily, weekdays (weekends don\'t break them), weekly', () => {
  // 2026-10-07 is a Wednesday.
  assert.equal(streakFor('daily', ['2026-10-07', '2026-10-06', '2026-10-05'], '2026-10-07'), 3);
  assert.equal(streakFor('daily', ['2026-10-06', '2026-10-05'], '2026-10-07'), 2, 'today not done yet: still alive');
  assert.equal(streakFor('daily', ['2026-10-05'], '2026-10-07'), 0, 'missed yesterday: broken');
  // Fri, Mon, Tue done; today Wed not yet.
  assert.equal(streakFor('weekdays', ['2026-10-02', '2026-10-05', '2026-10-06'], '2026-10-07'), 3);
  // On Sunday, Friday's streak is still alive.
  assert.equal(streakFor('weekdays', ['2026-10-01', '2026-10-02'], '2026-10-04'), 2);
  assert.equal(streakFor('weekly', ['2026-10-05', '2026-09-28', '2026-09-14'], '2026-10-07'), 2);
  assert.equal(streakFor('weekly', ['2026-09-28', '2026-09-21'], '2026-10-07'), 2, 'this week not done yet');
});

test('repeating reminders move to the next day / weekday / week', () => {
  const tz = 'Africa/Dar_es_Salaam';
  const fri = new Date('2026-10-09T05:00:00Z'); // Fri 08:00 in Dar es Salaam
  const now = fri.getTime() + 60_000;
  assert.equal(nextReminder(fri, 'daily', tz, now).toISOString(), '2026-10-10T05:00:00.000Z');
  assert.equal(nextReminder(fri, 'weekdays', tz, now).toISOString(), '2026-10-12T05:00:00.000Z'); // Monday
  assert.equal(nextReminder(fri, 'weekly', tz, now).toISOString(), '2026-10-16T05:00:00.000Z');
  // Missed several days: jumps past now, not one step at a time.
  assert.equal(nextReminder(fri, 'daily', tz, fri.getTime() + 3.5 * 864e5).toISOString(), '2026-10-13T05:00:00.000Z');
});

// ------------------------------------------------------------ habits

test('a habit falls, logs the day, stands back up the next day with points kept, and streaks grow', async () => {
  const ana = await person('ana');
  const area = await mk(ana, { title: 'Health' });
  const walk = await mk(ana, { title: 'Walk 30 min', parentId: area.id, recurrence: 'daily' });

  const first = await done(ana, walk.id);
  assert.deepEqual(first.data.fell.sort(), [walk.id, area.id].sort());
  let h = (await ana.api.get('/habits')).data.habits;
  assert.equal(h.length, 1);
  assert.equal(h[0].doneNow, true);
  assert.equal(h[0].streak, 1);
  const parentPoints = await pool.query(
    "SELECT count(*)::int AS n FROM reward_ledger WHERE domino_id = $1 AND kind = 'fall' AND status <> 'reversed'",
    [area.id],
  );
  assert.equal(parentPoints.rows[0].n, 1);

  // Same day: nothing to renew.
  await ana.api.get('/dominoes');
  assert.equal((await row(walk.id)).state, 'fallen');

  // A day later it stands back up; the parent follows, and nobody loses points.
  await backdate(walk.id, 1);
  await ana.api.get('/dominoes');
  assert.equal((await row(walk.id)).state, 'standing');
  assert.equal((await row(area.id)).state, 'tipping');
  const after = await pool.query(
    "SELECT count(*)::int AS n FROM reward_ledger WHERE user_id = $1 AND status = 'reversed'",
    [ana.user.id],
  );
  assert.equal(after.rows[0].n, 0);
  h = (await ana.api.get('/habits')).data.habits;
  assert.equal(h[0].doneNow, false);
  assert.equal(h[0].streak, 1, 'yesterday counts until today ends');

  await done(ana, walk.id);
  h = (await ana.api.get('/habits')).data.habits;
  assert.deepEqual([h[0].doneNow, h[0].streak, h[0].best], [true, 2, 2]);
  assert.equal(h[0].history.at(-1).done, true);
  assert.equal(h[0].history.at(-2).done, true);
});

test('habits cannot have sub-dominoes', async () => {
  const ana = await person('ana');
  const habit = await mk(ana, { title: 'Read', recurrence: 'daily' });
  const child = await ana.api.post('/dominoes', { title: 'chapter 1', parentId: habit.id });
  assert.equal(child.status, 422);
  const plan = await mk(ana, { title: 'Plan' });
  await mk(ana, { title: 'step', parentId: plan.id });
  const turn = await ana.api.patch(`/dominoes/${plan.id}`, { recurrence: 'weekly' });
  assert.equal(turn.status, 422);
  // Turning repetition off and on for a leaf works.
  assert.equal((await ana.api.patch(`/dominoes/${habit.id}`, { recurrence: null })).data.domino.recurrence, null);
  assert.equal((await ana.api.patch(`/dominoes/${habit.id}`, { recurrence: 'weekdays' })).data.domino.recurrence, 'weekdays');
});

// ------------------------------------------------------------ today

test("today's three: pick, limit, carry over, done count", async () => {
  const ana = await person('ana');
  const a = await mk(ana, { title: 'A', impact: 5 });
  const b = await mk(ana, { title: 'B' });
  const c = await mk(ana, { title: 'C' });
  const d = await mk(ana, { title: 'D' });

  let t = (await ana.api.get('/today')).data;
  assert.equal(t.picks.length, 0);
  assert.ok(t.suggestions.length >= 3);

  const over = await ana.api.put('/today', { dominoIds: [a.id, b.id, c.id, d.id] });
  assert.equal(over.status, 422);
  const eve = await person('eve');
  const theirs = await mk(eve, { title: 'not yours' });
  assert.equal((await ana.api.put('/today', { dominoIds: [theirs.id] })).status, 422);

  t = (await ana.api.put('/today', { dominoIds: [c.id, a.id] })).data;
  assert.deepEqual(t.picks.map((p) => p.title), ['C', 'A']);
  assert.ok(!t.suggestions.some((s) => s.id === a.id || s.id === c.id));
  await done(ana, a.id);
  t = (await ana.api.get('/today')).data;
  assert.equal(t.done, 1);

  // Yesterday's unfinished pick is offered again.
  await pool.query(
    "INSERT INTO daily_picks (user_id, org_id, day, domino_id, position) VALUES ($1, $2, $3::date - 1, $4, 1)",
    [ana.user.id, ana.user.orgId, t.day, d.id],
  );
  t = (await ana.api.get('/today')).data;
  assert.deepEqual(t.carryOver.map((x) => x.title), ['D']);
});

// ------------------------------------------------------------ focus + review

test('focus sessions and the weekly review', async () => {
  const ana = await person('ana');
  const a = await mk(ana, { title: 'Ship it', dueAt: new Date(Date.now() + 3 * 864e5).toISOString(), impact: 4 });
  const habit = await mk(ana, { title: 'Stretch', recurrence: 'daily' });
  const f = await ana.api.post('/focus-sessions', { dominoId: a.id, minutes: 25, completed: true });
  assert.equal(f.status, 201);
  await ana.api.post('/focus-sessions', { minutes: 10 });
  assert.equal((await ana.api.post('/focus-sessions', { minutes: 0 })).status, 422);
  await done(ana, a.id);
  await done(ana, habit.id);

  const r = (await ana.api.get('/review')).data;
  assert.equal(r.isCurrent, true);
  assert.equal(r.fellCount, 2);
  assert.deepEqual(r.onTime, { hits: 1, total: 1 });
  assert.ok(r.points.settled > 0);
  assert.deepEqual([r.focus.minutes, r.focus.sessions, r.focus.completed], [35, 2, 1]);
  assert.deepEqual(r.habits.map((h) => [h.title, h.done, h.target]), [['Stretch', 1, 7]]);

  const saved = (await ana.api.put('/review', { weekStart: r.weekStart, wins: 'Shipped', nextFocus: 'Rest' })).data;
  assert.equal(saved.reflection.wins, 'Shipped');
  assert.equal((await ana.api.get(`/review?week=${r.weekEnd}`)).data.reflection.nextFocus, 'Rest');
  // Any day in a week opens that week; the previous week is empty.
  const prev = new Date(Date.parse(`${r.weekStart}T00:00:00Z`) - 3 * 864e5).toISOString().slice(0, 10);
  const last = (await ana.api.get(`/review?week=${prev}`)).data;
  assert.equal(last.isCurrent, false);
  assert.equal(last.fellCount, 0);
});

// ------------------------------------------------------------ reminders + notifications

test('reminders notify the people on it once; habit reminders repeat; fallen ones stay quiet', async () => {
  const ana = await person('ana', { orgName: 'Acme' });
  const past = new Date(Date.now() - 60_000).toISOString();
  const call = await mk(ana, { title: 'Call the bank', remindAt: past });
  const water = await mk(ana, { title: 'Drink water', recurrence: 'daily', remindAt: past });
  const finished = await mk(ana, { title: 'Already done', remindAt: past });
  await done(ana, finished.id);

  // Assigned to juma: he gets it, not the owner.
  const juma = await person('juma');
  const inv = (await ana.api.post('/invites', { email: juma.email })).data.invite;
  juma.api = as((await juma.api.post(`/auth/invites/${inv.token}/accept`)).data.token);
  const handed = await mk(ana, { title: 'Pick up parcel', remindAt: past });
  await ana.api.put(`/dominoes/${handed.id}/assignees`, { userIds: [juma.user.id] });

  const sent = await tx((c) => fireDueReminders(c));
  const mine = sent.filter((s) => [call.id, water.id, finished.id, handed.id].includes(s.domino_id));
  assert.deepEqual(
    mine.map((s) => [s.title, s.user_id === ana.user.id ? 'ana' : 'juma']).sort(),
    [
      ['Reminder: Call the bank', 'ana'],
      ['Reminder: Pick up parcel', 'juma'],
      ['Time for: Drink water', 'ana'],
    ],
  );
  assert.ok((await row(call.id)).reminded_at);
  assert.ok(new Date((await row(water.id)).remind_at) > new Date(), 'habit reminder moved to the next day');

  const again = await tx((c) => fireDueReminders(c));
  assert.equal(again.filter((s) => [call.id, water.id, handed.id].includes(s.domino_id)).length, 0);

  let list = (await ana.api.get('/notifications')).data;
  assert.equal(list.unread, 2);
  await ana.api.post('/notifications/read', { ids: [list.notifications[0].id] });
  assert.equal((await ana.api.get('/notifications')).data.unread, 1);
  await ana.api.post('/notifications/read', {});
  list = (await ana.api.get('/notifications')).data;
  assert.equal(list.unread, 0);

  // A new reminder time fires again.
  await ana.api.patch(`/dominoes/${call.id}`, { remindAt: past });
  assert.equal((await row(call.id)).reminded_at, null);
});
