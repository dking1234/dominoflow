// Phase 3: people, teams and invites.
import { inviteLink, sendInvite } from '../notify/mail.js';
import { guestVisibleIds } from '../engine/guests.js';
import { setting } from '../engine/settings.js';
import { Router } from 'express';
import crypto from 'node:crypto';
import { z } from 'zod';
import { pool, tx } from '../db/pool.js';
import { AppError, notFound } from '../engine/errors.js';
import { actor, requireRole, requireTeamWorkspace, teamRole, forbidden } from '../engine/permissions.js';
import { removeMember } from '../engine/workspaces.js';
import { loadByUser } from '../engine/assign.js';
import { config } from '../config.js';

export const teamsRouter = Router();
const uuid = z.string().uuid();
const ORG_ROLES = ['admin', 'lead', 'member', 'viewer', 'guest'];
const TEAM_ROLES = ['lead', 'member', 'viewer'];
const cleanSkills = (skills) => [...new Set(skills.map((s) => s.trim().toLowerCase()).filter(Boolean))].slice(0, 20);

async function withClient(fn) {
  const client = await pool.connect();
  try {
    return await fn(client);
  } finally {
    client.release();
  }
}

// ---------------------------------------------------------------- people

teamsRouter.get('/users', async (req, res) => {
  const out = await withClient(async (c) => {
    const users = (
      await c.query(
        `SELECT u.id, u.name, u.email, m.role, u.skills, u.capacity_hours_week,
                CASE WHEN u.avatar_key IS NOT NULL THEN '/api/v1/avatars/' || u.avatar_key END AS avatar,
                coalesce(json_agg(json_build_object('id', t.id, 'name', t.name, 'role', tm.role))
                         FILTER (WHERE t.id IS NOT NULL), '[]') AS teams
         FROM memberships m JOIN users u ON u.id = m.user_id
         LEFT JOIN team_members tm ON tm.user_id = u.id
         LEFT JOIN teams t ON t.id = tm.team_id AND t.org_id = m.org_id
         WHERE m.org_id = $1 AND NOT m.via_system GROUP BY u.id, m.role ORDER BY u.name`,
        [req.user.orgId],
      )
    ).rows;
    const load = await loadByUser(c, req.user.orgId);
    return users.map((u) => {
      const l = load.get(u.id) ?? { openHours: 0, openCount: 0 };
      return { ...u, openHours: Math.round(l.openHours * 10) / 10, openCount: l.openCount };
    });
  });
  if (req.user.role === 'guest') {
    // Guests only see the people working on the plans shared with them.
    const vis = [...(await guestVisibleIds(pool, req.user.orgId, req.user.id))];
    const related = (
      await pool.query(
        `SELECT owner_id AS id FROM dominoes WHERE id = ANY($1) AND owner_id IS NOT NULL
         UNION SELECT user_id FROM assignments WHERE domino_id = ANY($1)`,
        [vis],
      )
    ).rows.map((r) => r.id);
    const keep = new Set([...related, req.user.id]);
    return res.json({ users: out.filter((u) => keep.has(u.id)).map(({ email, skills, capacity_hours_week, openHours, openCount, ...u }) => u) });
  }
  res.json({ users: out });
});

teamsRouter.patch('/users/:id', async (req, res) => {
  const id = uuid.parse(req.params.id);
  const input = z
    .object({
      name: z.string().min(1).max(100).optional(),
      skills: z.array(z.string().max(40)).max(20).optional(),
      capacityHoursWeek: z.number().int().min(1).max(100).optional(),
      role: z.enum(ORG_ROLES).optional(),
    })
    .parse(req.body);
  const user = await tx(async (c) => {
    const who = await actor(c, req.user);
    const target = (
      await c.query(
        `SELECT u.*, m.role FROM memberships m JOIN users u ON u.id = m.user_id
         WHERE m.user_id = $1 AND m.org_id = $2 FOR UPDATE OF m`,
        [id, who.orgId],
      )
    ).rows[0];
    if (!target) throw notFound('user');
    const self = target.id === who.id;
    if (!self && who.role !== 'admin') throw forbidden('only admins can edit other people');
    if (input.role !== undefined && input.role !== target.role) {
      if (who.role !== 'admin') throw forbidden('only admins can change roles');
      const owner = (await c.query('SELECT owner_id FROM orgs WHERE id = $1', [who.orgId])).rows[0]?.owner_id;
      if (owner === target.id) throw new AppError(409, 'owner', 'the workspace owner stays an admin; transfer ownership first');
      if (target.role === 'admin') {
        const admins = await c.query("SELECT count(*)::int AS n FROM memberships WHERE org_id = $1 AND role = 'admin'", [who.orgId]);
        if (admins.rows[0].n <= 1) throw new AppError(409, 'last_admin', 'a workspace needs at least one admin');
      }
    }
    if (input.role !== undefined) {
      await c.query('UPDATE memberships SET role = $3 WHERE user_id = $1 AND org_id = $2', [id, who.orgId, input.role]);
    }
    const { rows } = await c.query(
      `UPDATE users SET name = coalesce($2, name), skills = coalesce($3, skills),
         capacity_hours_week = coalesce($4, capacity_hours_week)
       WHERE id = $1 RETURNING id, name, email, skills, capacity_hours_week`,
      [id, input.name ?? null, input.skills ? cleanSkills(input.skills) : null, input.capacityHoursWeek ?? null],
    );
    return { ...rows[0], role: input.role ?? target.role };
  });
  res.json({ user });
});

// Remove someone from this workspace (admins), or leave it yourself. Their account and other workspaces stay.
teamsRouter.delete('/users/:id', async (req, res) => {
  const id = uuid.parse(req.params.id);
  await tx(async (c) => {
    const who = await actor(c, req.user);
    requireTeamWorkspace(who, 'Removing people');
    const self = id === who.id;
    if (!self && who.role !== 'admin') throw forbidden('only admins can remove people');
    const target = (
      await c.query('SELECT role FROM memberships WHERE user_id = $1 AND org_id = $2 FOR UPDATE', [id, who.orgId])
    ).rows[0];
    if (!target) throw notFound('user');
    const owner = (await c.query('SELECT owner_id FROM orgs WHERE id = $1', [who.orgId])).rows[0]?.owner_id;
    if (owner === id) throw new AppError(409, 'owner', self ? 'you own this workspace: transfer ownership before you leave' : 'the workspace owner cannot be removed');
    if (target.role === 'admin') {
      const admins = await c.query("SELECT count(*)::int AS n FROM memberships WHERE org_id = $1 AND role = 'admin'", [who.orgId]);
      if (admins.rows[0].n <= 1) {
        throw new AppError(409, 'last_admin', 'a workspace needs at least one admin; make someone else admin first');
      }
    }
    await removeMember(c, who.orgId, id);
  });
  res.status(204).end();
});

// ---------------------------------------------------------------- teams

teamsRouter.get('/teams', async (req, res) => {
  const { rows } = await pool.query(
    `SELECT t.id, t.name, t.created_at,
            coalesce(json_agg(json_build_object('id', u.id, 'name', u.name, 'role', tm.role) ORDER BY u.name)
                     FILTER (WHERE u.id IS NOT NULL), '[]') AS members,
            (SELECT count(*)::int FROM dominoes d WHERE d.team_id = t.id AND d.archived_at IS NULL AND d.state <> 'fallen') AS open_dominoes,
            (SELECT count(*)::int FROM dominoes d WHERE d.team_id = t.id AND d.archived_at IS NULL AND d.state = 'fallen') AS fallen_dominoes
     FROM teams t LEFT JOIN team_members tm ON tm.team_id = t.id LEFT JOIN users u ON u.id = tm.user_id
     WHERE t.org_id = $1 GROUP BY t.id ORDER BY t.name`,
    [req.user.orgId],
  );
  res.json({ teams: rows });
});

teamsRouter.post('/teams', async (req, res) => {
  const { name } = z.object({ name: z.string().trim().min(1).max(80) }).parse(req.body);
  const team = await tx(async (c) => {
    const who = await requireRole(c, req.user, ['admin', 'lead'], 'only admins and leads can create teams');
    requireTeamWorkspace(who, 'Creating teams');
    const dup = await c.query('SELECT 1 FROM teams WHERE org_id = $1 AND lower(name) = lower($2)', [who.orgId, name]);
    if (dup.rowCount) throw new AppError(409, 'team_exists', 'a team with that name already exists');
    const t = (await c.query('INSERT INTO teams (org_id, name) VALUES ($1, $2) RETURNING *', [who.orgId, name])).rows[0];
    await c.query("INSERT INTO team_members (team_id, user_id, role) VALUES ($1, $2, 'lead')", [t.id, who.id]);
    return t;
  });
  res.status(201).json({ team });
});

async function loadTeam(c, orgId, teamId) {
  const t = (await c.query('SELECT * FROM teams WHERE id = $1 AND org_id = $2', [teamId, orgId])).rows[0];
  if (!t) throw notFound('team');
  return t;
}

/** Admins, org leads and the team's own leads may manage a team. */
async function requireTeamManager(c, user, teamId) {
  const who = await actor(c, user);
  const team = await loadTeam(c, who.orgId, teamId);
  const tRole = await teamRole(c, who.id, team.id);
  if (!['admin', 'lead'].includes(who.role) && tRole !== 'lead') throw forbidden('only a lead of this team can manage it');
  return { who, team };
}

teamsRouter.patch('/teams/:id', async (req, res) => {
  const { name } = z.object({ name: z.string().trim().min(1).max(80) }).parse(req.body);
  const team = await tx(async (c) => {
    const { team } = await requireTeamManager(c, req.user, uuid.parse(req.params.id));
    return (await c.query('UPDATE teams SET name = $2 WHERE id = $1 RETURNING *', [team.id, name])).rows[0];
  });
  res.json({ team });
});

teamsRouter.delete('/teams/:id', async (req, res) => {
  await tx(async (c) => {
    const who = await requireRole(c, req.user, ['admin'], 'only admins can delete teams');
    const team = await loadTeam(c, who.orgId, uuid.parse(req.params.id));
    await c.query('DELETE FROM teams WHERE id = $1', [team.id]); // dominoes keep existing, team_id -> null
  });
  res.status(204).end();
});

teamsRouter.put('/teams/:id/members/:userId', async (req, res) => {
  const { role } = z.object({ role: z.enum(TEAM_ROLES).default('member') }).parse(req.body ?? {});
  const member = await tx(async (c) => {
    const { who, team } = await requireTeamManager(c, req.user, uuid.parse(req.params.id));
    const userId = uuid.parse(req.params.userId);
    const u = await c.query('SELECT 1 FROM memberships WHERE user_id = $1 AND org_id = $2', [userId, who.orgId]);
    if (!u.rowCount) throw notFound('user');
    const { rows } = await c.query(
      `INSERT INTO team_members (team_id, user_id, role) VALUES ($1, $2, $3)
       ON CONFLICT (team_id, user_id) DO UPDATE SET role = EXCLUDED.role RETURNING *`,
      [team.id, userId, role],
    );
    return rows[0];
  });
  res.json({ member });
});

teamsRouter.delete('/teams/:id/members/:userId', async (req, res) => {
  await tx(async (c) => {
    const { team } = await requireTeamManager(c, req.user, uuid.parse(req.params.id));
    const userId = uuid.parse(req.params.userId);
    const leads = await c.query("SELECT user_id FROM team_members WHERE team_id = $1 AND role = 'lead'", [team.id]);
    if (leads.rows.length === 1 && leads.rows[0].user_id === userId) {
      throw new AppError(409, 'last_lead', 'a team needs at least one lead; make someone else lead first');
    }
    await c.query('DELETE FROM team_members WHERE team_id = $1 AND user_id = $2', [team.id, userId]);
  });
  res.status(204).end();
});

// ---------------------------------------------------------------- invites



teamsRouter.get('/invites', async (req, res) => {
  const { rows } = await pool.query(
    `SELECT i.id, i.email, i.role, i.team_id, t.name AS team_name, i.token, i.created_at, i.expires_at,
            u.name AS invited_by_name
     FROM invites i LEFT JOIN teams t ON t.id = i.team_id LEFT JOIN users u ON u.id = i.invited_by
     WHERE i.org_id = $1 AND i.accepted_at IS NULL AND i.expires_at > now() ORDER BY i.created_at DESC`,
    [req.user.orgId],
  );
  res.json({ invites: rows.map((r) => ({ ...r, link: inviteLink(r.token) })) });
});

teamsRouter.post('/invites', async (req, res) => {
  const input = z
    .object({ email: z.string().email(), role: z.enum(ORG_ROLES).default('member'), teamId: uuid.nullish(), dominoIds: z.array(uuid).max(50).optional() })
    .parse(req.body);
  const guest = input.role === 'guest';
  const invite = await tx(async (c) => {
    const who = await requireRole(c, req.user, ['admin', 'lead'], 'only admins and leads can invite people');
    requireTeamWorkspace(who, 'Inviting people');
    if (input.role === 'admin' && who.role !== 'admin') throw forbidden('only admins can invite admins');
    if (input.teamId) await loadTeam(c, who.orgId, input.teamId);
    if (guest) {
      if (!setting('guests_enabled')) throw new AppError(403, 'guests_off', 'guests are turned off on this server');
      const allowed = setting('guest_domains');
      const domain = input.email.split('@')[1].toLowerCase();
      if (allowed.length && !allowed.includes(domain)) {
        throw new AppError(403, 'guest_domain', `guests can only be invited from ${allowed.map((d) => '@' + d).join(', ')}`);
      }
      if (!input.dominoIds?.length) throw new AppError(422, 'plans_needed', 'choose at least one plan to share with the guest');
      const ok = await c.query('SELECT count(*)::int AS n FROM dominoes WHERE id = ANY($1) AND org_id = $2 AND archived_at IS NULL', [input.dominoIds, who.orgId]);
      if (ok.rows[0].n !== new Set(input.dominoIds).size) throw new AppError(422, 'bad_plan', 'one of the plans is not in this workspace');
      // Already a guest here: just share more with them.
      const existing = (
        await c.query("SELECT u.id FROM users u JOIN memberships m ON m.user_id = u.id AND m.org_id = $2 AND m.role = 'guest' WHERE lower(u.email) = lower($1)", [input.email, who.orgId])
      ).rows[0];
      if (existing) {
        for (const d of input.dominoIds) {
          await c.query('INSERT INTO guest_access (org_id, user_id, domino_id, granted_by) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING', [who.orgId, existing.id, d, who.id]);
        }
        return { shared: true, userId: existing.id };
      }
    }
    // People who already have an account accept the link while signed in; only current members are refused.
    const member = await c.query(
      'SELECT 1 FROM users u JOIN memberships m ON m.user_id = u.id AND m.org_id = $2 WHERE u.email = $1',
      [input.email, who.orgId],
    );
    if (member.rowCount) throw new AppError(409, 'already_member', 'that person is already in this workspace');
    // One live invite per email: replace an older one.
    await c.query('DELETE FROM invites WHERE org_id = $1 AND email = $2 AND accepted_at IS NULL', [who.orgId, input.email]);
    const token = crypto.randomBytes(24).toString('base64url');
    const { rows } = await c.query(
      `INSERT INTO invites (org_id, email, role, team_id, token, invited_by, domino_ids)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id, email, role, team_id, token, expires_at, domino_ids`,
      [who.orgId, input.email, input.role, guest ? null : (input.teamId ?? null), token, who.id, guest ? [...new Set(input.dominoIds)] : []],
    );
    const org = (await c.query('SELECT name FROM orgs WHERE id = $1', [who.orgId])).rows[0];
    const team = input.teamId ? (await c.query('SELECT name FROM teams WHERE id = $1', [input.teamId])).rows[0] : null;
    return { ...rows[0], orgName: org?.name ?? 'a workspace', teamName: team?.name ?? null, inviter: who.name ?? 'A teammate' };
  });
  if (invite.shared) return res.status(200).json({ shared: true, emailed: false, emailNote: null });
  const link = inviteLink(invite.token);
  const mail = await sendInvite(invite.email, { inviter: invite.inviter, org: invite.orgName, team: invite.teamName, role: invite.role, link, expiresAt: invite.expires_at });
  const { orgName, teamName, inviter, ...rest } = invite;
  res.status(201).json({ invite: { ...rest, link }, emailed: mail.emailed, emailNote: mail.reason ?? null });
});

teamsRouter.post('/invites/:id/email', async (req, res) => {
  const inv = await tx(async (c) => {
    const who = await requireRole(c, req.user, ['admin', 'lead'], 'only admins and leads can send invites');
    const r = (
      await c.query(
        `SELECT i.*, o.name AS org_name, t.name AS team_name FROM invites i JOIN orgs o ON o.id = i.org_id LEFT JOIN teams t ON t.id = i.team_id
         WHERE i.id = $1 AND i.org_id = $2 AND i.accepted_at IS NULL AND i.expires_at > now()`,
        [uuid.parse(req.params.id), who.orgId],
      )
    ).rows[0];
    if (!r) throw new AppError(404, 'not_found', 'that invite is gone or expired');
    return { ...r, inviter: who.name };
  });
  const mail = await sendInvite(inv.email, { inviter: inv.inviter, org: inv.org_name, team: inv.team_name, role: inv.role, link: inviteLink(inv.token), expiresAt: inv.expires_at });
  res.json({ emailed: mail.emailed, emailNote: mail.reason ?? null });
});

// ---- guests and what is shared with them (admins and leads)
teamsRouter.get('/guests', async (req, res) => {
  const out = await withClient(async (c) => {
    await requireRole(c, req.user, ['admin', 'lead'], 'only admins and leads manage guests');
    const { rows } = await c.query(
      `SELECT u.id, u.name, u.email, m.joined_at,
              coalesce((SELECT json_agg(json_build_object('id', d.id, 'title', d.title) ORDER BY d.title)
                        FROM guest_access g JOIN dominoes d ON d.id = g.domino_id
                        WHERE g.user_id = u.id AND g.org_id = m.org_id AND d.archived_at IS NULL), '[]') AS plans
       FROM memberships m JOIN users u ON u.id = m.user_id
       WHERE m.org_id = $1 AND m.role = 'guest' ORDER BY u.name`,
      [req.user.orgId],
    );
    return rows;
  });
  res.json({ guests: out });
});

teamsRouter.delete('/guests/:userId/plans/:dominoId', async (req, res) => {
  await withClient(async (c) => {
    await requireRole(c, req.user, ['admin', 'lead'], 'only admins and leads manage guests');
    await c.query('DELETE FROM guest_access WHERE org_id = $1 AND user_id = $2 AND domino_id = $3', [req.user.orgId, uuid.parse(req.params.userId), uuid.parse(req.params.dominoId)]);
  });
  res.status(204).end();
});

teamsRouter.delete('/invites/:id', async (req, res) => {
  await tx(async (c) => {
    const who = await requireRole(c, req.user, ['admin', 'lead'], 'only admins and leads can cancel invites');
    await c.query('DELETE FROM invites WHERE id = $1 AND org_id = $2', [uuid.parse(req.params.id), who.orgId]);
  });
  res.status(204).end();
});
