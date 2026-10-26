// System settings (super admins only): users, workspaces, security policy, email, AI, desktop app, server, audit log.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { pool, tx } from '../db/pool.js';
import { config } from '../config.js';
import { AppError } from '../engine/errors.js';
import { ADMIN_ROLES, areaFor, audit, cleanRoles, envSuperEmails, isSuperAdmin, systemAreas } from '../engine/system.js';
import { describeSettings, saveSetting, setting } from '../engine/settings.js';
import { checkAi, checkDb } from '../health.js';
import { emailConfig, emailReady, emailStats, sendEmail, verifyEmail } from '../notify/channels/email.js';
import { appUrl, resetLink, sendReset } from '../notify/mail.js';
import { render } from '../notify/template.js';
import { disconnectUser, liveClients } from '../realtime.js';
import { openWorkspace } from './workspaces.js';
import { callbackUrl, oauthProviders } from '../engine/oauth.js';
import { dataHealth, exportTraining, trainingKinds, trainingReadiness } from '../engine/insights.js';

export const systemRouter = Router();
const uuid = z.string().uuid();

// Super admins can use everything here; people with a delegated admin role only their part of it.
systemRouter.use('/system', async (req, _res, next) => {
  try {
    const areas = systemAreas(req.user);
    if (areas === 'all') return next();
    const area = areaFor(req.method, `/system${req.path}`.replace(/\/$/, ''));
    if (!area || !areas.has(area)) throw new AppError(403, 'forbidden', areas.size ? 'your admin role does not cover this part of System settings' : 'only a super admin can open System settings');
    // Delegated admins never act on a super admin.
    const target = /^\/users\/([0-9a-f-]{36})\//.exec(req.path)?.[1];
    if (target && req.method !== 'GET') {
      const u = (await pool.query('SELECT email, is_super_admin FROM users WHERE id = $1', [target])).rows[0];
      if (u && isSuperAdmin(u)) throw new AppError(403, 'forbidden', 'only a super admin can change a super admin');
    }
    next();
  } catch (err) {
    next(err);
  }
});

// Who has which admin role (and what each covers).
systemRouter.get('/system/roles', async (_req, res) => {
  const { rows } = await pool.query("SELECT id, name, email, admin_roles FROM users WHERE admin_roles <> '{}' AND deleted_at IS NULL ORDER BY name");
  res.json({ roles: Object.entries(ADMIN_ROLES).map(([key, r]) => ({ key, label: r.label, about: r.about })), people: rows });
});

systemRouter.put('/system/users/:id/roles', async (req, res) => {
  const { roles } = z.object({ roles: z.array(z.enum(Object.keys(ADMIN_ROLES))).max(5) }).parse(req.body);
  const u = await loadUser(uuid.parse(req.params.id));
  if (u.disabled_at && roles.length) throw new AppError(409, 'disabled', 'enable the account first');
  const clean = cleanRoles(roles);
  await pool.query('UPDATE users SET admin_roles = $2 WHERE id = $1', [u.id, clean]);
  await audit(req, 'user.admin_roles', { type: 'user', id: u.id, label: u.email, detail: { before: u.admin_roles, after: clean } });
  res.json({ ok: true, roles: clean });
});

const serverVersion = (() => {
  try {
    return JSON.parse(fs.readFileSync(path.resolve(config.webDist, '..', '..', 'package.json'), 'utf8')).version ?? null;
  } catch {
    return null;
  }
})();

function desktopRelease() {
  try {
    return JSON.parse(fs.readFileSync(path.join(config.desktopReleases, 'latest.json'), 'utf8'));
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- overview
systemRouter.get('/system/overview', async (_req, res) => {
  const q = async (sql) => (await pool.query(sql)).rows[0];
  const counts = await q(`SELECT
      (SELECT count(*)::int FROM users) AS users,
      (SELECT count(*)::int FROM users WHERE disabled_at IS NOT NULL) AS disabled,
      (SELECT count(*)::int FROM orgs WHERE kind = 'team') AS team_workspaces,
      (SELECT count(*)::int FROM dominoes WHERE archived_at IS NULL) AS tasks,
      (SELECT count(*)::int FROM dominoes WHERE archived_at IS NULL AND state <> 'fallen') AS open_tasks,
      (SELECT count(DISTINCT user_id)::int FROM auth_events WHERE kind = 'login_ok' AND created_at > now() - interval '1 day') AS signed_in_today,
      (SELECT count(*)::int FROM auth_events WHERE kind IN ('login_failed', 'login_locked') AND created_at > now() - interval '1 day') AS failed_today,
      (SELECT count(*)::int FROM users WHERE otp_enabled) AS otp_users,
      (SELECT count(*)::int FROM users WHERE email_verified_at IS NULL) AS unverified`);
  const rel = desktopRelease();
  res.json({
    counts,
    server: { version: serverVersion, node: process.version, uptimeSec: Math.round(process.uptime()), publicUrl: appUrl(), live: liveClients() },
    db: await checkDb(),
    email: { ready: emailReady(), host: emailConfig().host || null, ...emailStats },
    desktop: rel ? { version: rel.version, date: rel.date, notes: rel.notes, mac: Boolean(rel.mac) } : null,
    superAdmins: envSuperEmails(),
  });
});

// ---------------------------------------------------------------- users
systemRouter.get('/system/users', async (req, res) => {
  const qs = String(req.query.q ?? '').trim();
  const { rows } = await pool.query(
    `SELECT u.id, u.name, u.email, u.created_at, u.otp_enabled, u.is_super_admin, u.disabled_at, u.password_changed_at, u.email_verified_at, u.admin_roles,
            (SELECT max(created_at) FROM auth_events e WHERE e.user_id = u.id AND e.kind = 'login_ok') AS last_sign_in,
            (SELECT count(*)::int FROM auth_events e WHERE e.user_id = u.id AND e.kind IN ('login_failed','login_locked') AND e.created_at > now() - interval '7 days') AS failed_7d,
            coalesce((SELECT json_agg(json_build_object('id', o.id, 'name', o.name, 'role', m.role) ORDER BY o.name)
                      FROM memberships m JOIN orgs o ON o.id = m.org_id WHERE m.user_id = u.id AND o.kind = 'team'), '[]') AS workspaces
     FROM users u
     WHERE ($1 = '' OR u.name ILIKE '%' || $1 || '%' OR u.email ILIKE '%' || $1 || '%')
     ORDER BY u.created_at DESC LIMIT 200`,
    [qs],
  );
  res.json({ users: rows.map((u) => ({ ...u, is_super_admin: isSuperAdmin(u), super_from_env: envSuperEmails().includes(u.email.toLowerCase()) })) });
});

async function loadUser(id) {
  const u = (await pool.query('SELECT * FROM users WHERE id = $1', [id])).rows[0];
  if (!u) throw new AppError(404, 'not_found', 'user not found');
  return u;
}

systemRouter.post('/system/users/:id/disable', async (req, res) => {
  const u = await loadUser(uuid.parse(req.params.id));
  if (u.id === req.user.id) throw new AppError(409, 'self', "you can't disable your own account");
  if (isSuperAdmin(u)) throw new AppError(409, 'super', 'remove super admin first');
  await pool.query('UPDATE users SET disabled_at = now(), token_version = token_version + 1 WHERE id = $1', [u.id]);
  disconnectUser(u.id);
  await audit(req, 'user.disable', { type: 'user', id: u.id, label: u.email });
  res.json({ ok: true });
});

systemRouter.post('/system/users/:id/enable', async (req, res) => {
  const u = await loadUser(uuid.parse(req.params.id));
  await pool.query('UPDATE users SET disabled_at = NULL WHERE id = $1', [u.id]);
  await audit(req, 'user.enable', { type: 'user', id: u.id, label: u.email });
  res.json({ ok: true });
});

// Confirm someone's email by hand (for example when their code emails don't arrive).
systemRouter.post('/system/users/:id/verify', async (req, res) => {
  const u = await loadUser(uuid.parse(req.params.id));
  await pool.query('UPDATE users SET email_verified_at = coalesce(email_verified_at, now()) WHERE id = $1', [u.id]);
  await audit(req, 'user.verify_email', { type: 'user', id: u.id, label: u.email });
  res.json({ ok: true });
});

systemRouter.post('/system/users/:id/signout', async (req, res) => {
  const u = await loadUser(uuid.parse(req.params.id));
  await pool.query('UPDATE users SET token_version = token_version + 1 WHERE id = $1', [u.id]);
  disconnectUser(u.id);
  await audit(req, 'user.signout', { type: 'user', id: u.id, label: u.email });
  res.json({ ok: true, ...(u.id === req.user.id ? { note: 'you signed yourself out too' } : {}) });
});

systemRouter.post('/system/users/:id/reset-password', async (req, res) => {
  const u = await loadUser(uuid.parse(req.params.id));
  const token = crypto.randomBytes(32).toString('base64url');
  await pool.query('INSERT INTO password_resets (user_id, token_hash) VALUES ($1, $2)', [u.id, crypto.createHash('sha256').update(token).digest('hex')]);
  const sent = await sendReset(u.email, { name: u.name, link: resetLink(token) });
  await audit(req, 'user.reset_password', { type: 'user', id: u.id, label: u.email, detail: { emailed: sent.emailed } });
  // When email is down the admin gets the link to pass on (it works once, for an hour).
  res.json({ ok: true, emailed: sent.emailed, ...(sent.emailed ? {} : { link: resetLink(token) }) });
});

systemRouter.post('/system/users/:id/super', async (req, res) => {
  const { on } = z.object({ on: z.boolean() }).parse(req.body);
  const u = await loadUser(uuid.parse(req.params.id));
  if (!on) {
    if (u.id === req.user.id) throw new AppError(409, 'self', "you can't remove your own super admin role");
    if (envSuperEmails().includes(u.email.toLowerCase())) throw new AppError(409, 'env', 'this person is super admin through SUPER_ADMIN_EMAILS in server/.env; remove them there');
  }
  if (on && u.disabled_at) throw new AppError(409, 'disabled', 'enable the account first');
  await pool.query('UPDATE users SET is_super_admin = $2 WHERE id = $1', [u.id, on]);
  await audit(req, on ? 'user.super_on' : 'user.super_off', { type: 'user', id: u.id, label: u.email });
  res.json({ ok: true });
});

// ---------------------------------------------------------------- workspaces
systemRouter.get('/system/workspaces', async (_req, res) => {
  const { rows } = await pool.query(
    `SELECT o.id, o.name, o.kind, o.created_at,
            ow.name AS owner_name, ow.email AS owner_email,
            (SELECT count(*)::int FROM memberships m WHERE m.org_id = o.id AND NOT m.via_system) AS members,
            (SELECT count(*)::int FROM dominoes d WHERE d.org_id = o.id AND d.archived_at IS NULL) AS tasks,
            (SELECT count(*)::int FROM dominoes d WHERE d.org_id = o.id AND d.archived_at IS NULL AND d.state <> 'fallen') AS open_tasks,
            (SELECT max(e.created_at) FROM events e WHERE e.org_id = o.id) AS last_activity,
            coalesce((SELECT json_agg(u.name ORDER BY u.name) FROM memberships m JOIN users u ON u.id = m.user_id
                      WHERE m.org_id = o.id AND m.role = 'admin' AND NOT m.via_system), '[]') AS admins
     FROM orgs o LEFT JOIN users ow ON ow.id = o.owner_id
     ORDER BY (o.kind = 'team') DESC, last_activity DESC NULLS LAST, o.name`,
  );
  res.json({ workspaces: rows });
});

// Open any workspace with full access (as admin). Recorded in the audit log.
systemRouter.post('/system/workspaces/:id/open', async (req, res) => {
  const id = uuid.parse(req.params.id);
  const out = await tx(async (c) => {
    const org = (await c.query('SELECT id, name, kind FROM orgs WHERE id = $1', [id])).rows[0];
    if (!org) throw new AppError(404, 'not_found', 'workspace not found');
    await c.query(
      "INSERT INTO memberships (org_id, user_id, role, via_system) VALUES ($1, $2, 'admin', true) ON CONFLICT (org_id, user_id) DO NOTHING",
      [id, req.user.id],
    );
    return { org, session: await openWorkspace(c, req.user.id, id, req.user.sid) };
  });
  await audit(req, 'workspace.open', { type: 'workspace', id, label: out.org.name, detail: { kind: out.org.kind } });
  res.json(out.session);
});

// ---------------------------------------------------------------- settings
systemRouter.get('/system/settings', (_req, res) => res.json({ settings: describeSettings() }));

systemRouter.put('/system/settings/:key', async (req, res) => {
  const { value } = z.object({ value: z.any() }).parse(req.body);
  const key = req.params.key;
  if (key === 'require_otp' && value === true && !emailReady()) {
    throw new AppError(409, 'email_needed', 'sign-in codes are sent by email; set up email first');
  }
  const r = await saveSetting(key, value, req.user.id);
  await audit(req, 'setting.change', { type: 'setting', id: key, label: key, detail: r });
  res.json({ settings: describeSettings() });
});

// ---------------------------------------------------------------- email & AI
systemRouter.get('/system/email', async (_req, res) => {
  const c = emailConfig();
  res.json({
    ready: emailReady(),
    host: c.host || null,
    port: c.port,
    from: c.from || null,
    userSet: Boolean(c.user),
    passwordSet: Boolean(c.pass), // never the value
    check: await verifyEmail(),
    ...emailStats,
    oauth: ['google', 'microsoft'].map((id) => ({ id, on: oauthProviders().some((p) => p.id === id), callback: callbackUrl(id) })),
  });
});

systemRouter.post('/system/email/test', async (req, res) => {
  if (!emailReady()) throw new AppError(409, 'email_unavailable', 'email is not set up in server/.env');
  const mail = render({
    title: 'Email works',
    greeting: `Hi ${String(req.user.name || '').split(' ')[0] || 'there'},`,
    intro: 'This test from System settings reached you, so invites, password resets, sign-in codes and notifications can too.',
    cta: { label: 'Open DominoFlow', url: appUrl() },
    footer: 'Sent from DominoFlow System settings.',
  });
  try {
    await sendEmail({ to: req.user.email, subject: 'DominoFlow test email', ...mail });
  } catch (err) {
    throw new AppError(502, 'email_failed', `the mail server refused it: ${err.message}`);
  }
  await audit(req, 'email.test', { type: 'email', label: req.user.email });
  res.json({ ok: true, to: req.user.email });
});

systemRouter.get('/system/ai', async (_req, res) => res.json({ ai: await checkAi() }));

// ---------------------------------------------------------------- audit log (admin actions + sign-in events)
systemRouter.get('/system/audit', async (req, res) => {
  const limit = Math.min(300, Number(req.query.limit) || 100);
  const kind = String(req.query.kind ?? 'all');
  const parts = [];
  if (kind !== 'signins') {
    parts.push(`SELECT 'admin' AS source, a.created_at, a.action AS kind, a.actor_email AS who, a.target_label AS target, a.detail, a.ip, NULL AS user_agent FROM admin_audit a`);
  }
  if (kind !== 'admin') {
    parts.push(`SELECT 'signin' AS source, e.created_at, e.kind, coalesce(u.email, e.email) AS who, NULL AS target, NULL::jsonb AS detail, e.ip, e.user_agent
                FROM auth_events e LEFT JOIN users u ON u.id = e.user_id`);
  }
  const { rows } = await pool.query(`SELECT * FROM (${parts.join(' UNION ALL ')}) x ORDER BY created_at DESC LIMIT $1`, [limit]);
  res.json({ events: rows });
});

// ---------------------------------------------------------------- AI training data (super admins only)
// Examples collected for fine-tuning the model and how complete the work data is, per workspace.
// Contains task titles and chat text, so it never appears in the reports people see.
systemRouter.get('/system/training', async (req, res) => {
  const workspaces = (
    await pool.query(
      `SELECT o.id, o.name, o.kind, (SELECT count(*)::int FROM dominoes d WHERE d.org_id = o.id AND d.archived_at IS NULL) AS tasks
       FROM orgs o ORDER BY (o.kind = 'team') DESC, tasks DESC, o.name`,
    )
  ).rows;
  const orgId = req.query.orgId ? uuid.parse(req.query.orgId) : workspaces[0]?.id;
  if (!orgId) return res.json({ workspaces, orgId: null, readiness: [], dataHealth: null });
  const client = await pool.connect();
  try {
    res.json({
      workspaces,
      orgId,
      readiness: await trainingReadiness(client, { orgId }),
      dataHealth: await dataHealth(client, { orgId, teamId: null }),
    });
  } finally {
    client.release();
  }
});

systemRouter.get('/system/training/:orgId/:kind', async (req, res) => {
  const orgId = uuid.parse(req.params.orgId);
  const kind = z.enum(trainingKinds).parse(req.params.kind);
  const client = await pool.connect();
  try {
    const body = await exportTraining(client, { orgId, kind });
    await audit(req, 'training.export', { type: 'workspace', id: orgId, label: kind });
    res.setHeader('content-type', 'application/x-ndjson; charset=utf-8');
    res.setHeader('content-disposition', `attachment; filename="dominoflow-${kind}-${new Date().toISOString().slice(0, 10)}.jsonl"`);
    res.send(body);
  } finally {
    client.release();
  }
});
