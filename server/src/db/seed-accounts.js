// Test accounts for trying every role and feature by hand.
// (Not named *-test.js: node --test would pick it up as a test file.)
//   npm run db:seed:test           create them (skips if they already exist)
//   npm run db:seed:test -- --reset  delete the test accounts and their data, then create them fresh
// All test emails end in @test.dominoflow.local and share one password.
import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import { pool, tx } from './pool.js';
import { migrate } from './migrator.js';
import { createContext } from '../engine/context.js';
import { addEdge, createDomino, logExecution, startDomino } from '../engine/cascade.js';
import { setAssignees } from '../engine/assign.js';
import { addComment, notifyApprovalRequested } from '../engine/collab.js';
import { setPicks } from '../engine/personal.js';
import { createPersonalWorkspace, setActive } from '../engine/workspaces.js';
import { config } from '../config.js';

export const PASSWORD = 'Test1234!';
const DOMAIN = '@test.dominoflow.local';
const TEAM_WS = 'Acme Test';
const PEOPLE = [
  { key: 'admin', name: 'Amina Admin', role: 'admin' },
  { key: 'lead', name: 'Lee Lead', role: 'lead' },
  { key: 'juma', name: 'Juma Member', role: 'member' },
  { key: 'neema', name: 'Neema Member', role: 'member' },
  { key: 'viewer', name: 'Victor Viewer', role: 'viewer' },
  { key: 'solo', name: 'Sara Solo', role: null }, // personal workspace only
];
const email = (key) => `${key}${DOMAIN}`;
const day = 864e5;
const inDays = (n, hour = 17) => {
  const d = new Date(Date.now() + n * day);
  d.setHours(hour, 0, 0, 0);
  return d.toISOString();
};

async function reset(client) {
  const users = (await client.query('SELECT id FROM users WHERE email LIKE $1', [`%${DOMAIN}`])).rows.map((r) => r.id);
  if (!users.length) return 0;
  // Workspaces only test people belong to (their personal ones and Acme Test) go with them.
  await client.query(
    `DELETE FROM orgs o WHERE (o.kind = 'personal' AND o.owner_id = ANY($1))
       OR (o.name = $2 AND NOT EXISTS (SELECT 1 FROM memberships m WHERE m.org_id = o.id AND NOT (m.user_id = ANY($1))))`,
    [users, TEAM_WS],
  );
  await client.query('DELETE FROM invites WHERE email LIKE $1', [`%${DOMAIN}`]);
  await client.query('DELETE FROM users WHERE id = ANY($1)', [users]);
  return users.length;
}

async function main() {
  await migrate({ quiet: true });
  const wantReset = process.argv.includes('--reset');
  const out = await tx(async (c) => {
    if (wantReset) {
      const n = await reset(c);
      if (n) console.log(`removed ${n} test accounts and their workspaces`);
    } else if ((await c.query('SELECT 1 FROM users WHERE email = $1', [email('admin')])).rowCount) {
      return null;
    }

    const hash = await bcrypt.hash(PASSWORD, 10);
    const u = {};
    for (const p of PEOPLE) {
      const row = (
        await c.query('INSERT INTO users (name, email, password_hash, capacity_hours_week) VALUES ($1, $2, $3, 30) RETURNING *', [
          p.name,
          email(p.key),
          hash,
        ])
      ).rows[0];
      u[p.key] = { ...row, personal: await createPersonalWorkspace(c, row.id) };
    }

    // ---- the team workspace
    const org = (await c.query("INSERT INTO orgs (name, kind) VALUES ($1, 'team') RETURNING id", [TEAM_WS])).rows[0].id;
    for (const p of PEOPLE.filter((x) => x.role)) {
      await c.query('INSERT INTO memberships (org_id, user_id, role) VALUES ($1, $2, $3)', [org, u[p.key].id, p.role]);
      await setActive(c, u[p.key].id, org);
    }
    await c.query("UPDATE users SET skills = '{design,frontend}' WHERE id = $1", [u.juma.id]);
    await c.query("UPDATE users SET skills = '{backend,reporting}' WHERE id = $1", [u.neema.id]);
    const team = (await c.query("INSERT INTO teams (org_id, name) VALUES ($1, 'Field') RETURNING id", [org])).rows[0].id;
    for (const [k, role] of [['lead', 'lead'], ['juma', 'member'], ['neema', 'member']]) {
      await c.query('INSERT INTO team_members (team_id, user_id, role) VALUES ($1, $2, $3)', [team, u[k].id, role]);
    }
    const as = (k, o = org) => createContext({ orgId: o, actorId: u[k].id });
    const mk = (k, input, o = org) => createDomino(c, as(k, o), input);

    const plan = await mk('admin', { title: 'Launch v2 of the mobile app', impact: 6, dueAt: inDays(21), teamId: team });
    const design = await mk('admin', { title: 'Design', parentId: plan.id, impact: 4 });
    const build = await mk('admin', { title: 'Build', parentId: plan.id, impact: 6 });
    const launch = await mk('admin', { title: 'Launch', parentId: plan.id, impact: 5 });
    const research = await mk('lead', { title: 'Interview 5 farmers', parentId: design.id, execRequired: 5, impact: 3, effortEstMin: 45, ownerId: u.juma.id });
    const mockups = await mk('lead', { title: 'Mockups for the new home screen', parentId: design.id, impact: 4, effortEstMin: 180, dueAt: inDays(5), requiresApproval: true, skills: ['design'] });
    const api = await mk('lead', { title: 'Sync API for offline mode', parentId: build.id, impact: 5, effortEstMin: 480, requiresApproval: true, skills: ['backend'] });
    const ui = await mk('lead', { title: 'Offline banner + retry UI', parentId: build.id, impact: 4, effortEstMin: 240, skills: ['frontend'] });
    const store = await mk('admin', { title: 'Play Store listing', parentId: launch.id, impact: 3, effortEstMin: 90 });
    await mk('admin', { title: 'Announce to pilot districts', parentId: launch.id, impact: 4, effortEstMin: 60 });
    await mk('admin', { title: 'Weekly standup', level: 'action', execRequired: 12, impact: 2, effortEstMin: 15 });
    await mk('neema', { title: 'Fix crash on Android 9', impact: 5, dueAt: inDays(-1), effortEstMin: 120 }); // overdue on purpose

    await addEdge(c, as('admin'), { fromId: research.id, toId: mockups.id, type: 'partial', threshold: 0.6 });
    await addEdge(c, as('admin'), { fromId: api.id, toId: ui.id });
    await addEdge(c, as('admin'), { fromId: build.id, toId: launch.id });

    await setAssignees(c, as('lead'), mockups.id, [u.juma.id]);
    await setAssignees(c, as('lead'), api.id, [u.neema.id]);
    await setAssignees(c, as('lead'), ui.id, [u.juma.id]);
    await setAssignees(c, as('admin'), store.id, [u.neema.id]);

    // Juma has 3 of 5 interviews done: mockups are unlocked (60%).
    for (let i = 0; i < 3; i++) await logExecution(c, as('juma'), research.id, { minutes: 50 });
    // Neema finished the sync API: it waits for sign-off by Lee or Amina.
    await startDomino(c, as('neema'), api.id);
    const signCtx = as('neema');
    await logExecution(c, signCtx, api.id, { minutes: 420 });
    await notifyApprovalRequested(c, signCtx, api.id);

    // A conversation with a mention.
    await addComment(c, as('lead'), mockups.id, {
      body: '@Juma Member keep it rough: layout and the offline state are what matter.',
      mentions: [u.juma.id],
    });
    await addComment(c, as('juma'), mockups.id, { body: 'On it. I will share a first pass tomorrow.' });

    // A reminder that fires two minutes after seeding (for Juma).
    await c.query('UPDATE dominoes SET remind_at = $2 WHERE id = $1', [mockups.id, new Date(Date.now() + 2 * 60e3)]);

    // A pending invite to test sign-up through a link.
    const token = crypto.randomBytes(24).toString('base64url');
    await c.query(
      "INSERT INTO invites (org_id, email, role, team_id, token, invited_by) VALUES ($1, $2, 'member', $3, $4, $5)",
      [org, email('newbie'), team, token, u.admin.id],
    );

    // ---- Sara's personal workspace
    const sp = u.solo.personal.id;
    const sara = (input) => mk('solo', input, sp);
    const fit = await sara({ title: 'Run a half marathon', impact: 5, dueAt: inDays(60) });
    const run = await sara({ title: 'Morning run', parentId: fit.id, recurrence: 'daily', impact: 3, remindAt: inDays(1, 6) });
    await sara({ title: 'Stretch 10 min', recurrence: 'daily', impact: 2 });
    await sara({ title: 'Read 20 pages', recurrence: 'weekdays', impact: 2 });
    const site = await sara({ title: 'Launch personal website', impact: 5, dueAt: inDays(10) });
    const about = await sara({ title: 'Write the About page', parentId: site.id, impact: 4, effortEstMin: 60 });
    const domain = await sara({ title: 'Buy a domain', parentId: site.id, impact: 3, effortEstMin: 15 });
    const deploy = await sara({ title: 'Deploy', parentId: site.id, impact: 4, effortEstMin: 45 });
    await addEdge(c, as('solo', sp), { fromId: domain.id, toId: deploy.id });
    const tax = await sara({ title: 'File tax return', impact: 4, dueAt: inDays(3) });
    await logExecution(c, as('solo', sp), run.id, {});
    // Habit history: a 5-day running streak before today.
    await c.query(
      `INSERT INTO habit_log (domino_id, period, user_id)
       SELECT $1, (now() AT TIME ZONE 'Africa/Dar_es_Salaam')::date - g, $2 FROM generate_series(1, 5) g ON CONFLICT DO NOTHING`,
      [run.id, u.solo.id],
    );
    await setPicks(c, { orgId: sp, userId: u.solo.id }, [about.id, domain.id, tax.id]);
    await c.query(
      'INSERT INTO focus_sessions (user_id, org_id, domino_id, minutes, completed) VALUES ($1, $2, $3, 25, true)',
      [u.solo.id, sp, about.id],
    );
    await setActive(c, u.solo.id, sp);
    return { token };
  });

  if (!out) {
    console.log(`Test accounts already exist (password ${PASSWORD}). Use --reset to recreate them.`);
  } else {
    const pad = (s, n) => s.padEnd(n);
    console.log(`\nTest accounts — password for all: ${PASSWORD}\n`);
    console.log(`${pad('Email', 34)}${pad('Name', 16)}Role in "${TEAM_WS}"`);
    for (const p of PEOPLE) console.log(`${pad(email(p.key), 34)}${pad(p.name, 16)}${p.role ?? '— (personal only)'}`);
    console.log(`\nInvite link for ${email('newbie')} (sign-up test):`);
    console.log(`  ${(process.env.APP_URL || config.corsOrigin).replace(/\/$/, '')}/?invite=${out.token}\n`);
  }
  await pool.end();
}

main().catch(async (err) => {
  console.error(err);
  await pool.end();
  process.exit(1);
});
