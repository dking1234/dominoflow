// The morning digest: each person's picks, what's due today, what's overdue and sign-offs waiting,
// once a day after DIGEST_TIME (default 07:30) in their own time zone.
import { render } from './template.js';
import { pool } from '../db/pool.js';
import { emailReady, sendEmail } from './channels/email.js';
import { whatsappReady, sendUpdate } from './channels/whatsapp.js';
import { localMinutes } from './prefs.js';
import { linkTo } from './dispatch.js';

const at = () => {
  const [h, m] = (process.env.DIGEST_TIME || '07:30').split(':').map(Number);
  return h * 60 + (m || 0);
};
const localDate = (tz, now = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);

/** What one person's digest says today (across all their workspaces). */
export async function buildDigest(db, user, day) {
  const mine = `(d.owner_id = $1 AND NOT EXISTS (SELECT 1 FROM assignments a2 WHERE a2.domino_id = d.id))
                OR EXISTS (SELECT 1 FROM assignments a WHERE a.domino_id = d.id AND a.user_id = $1)`;
  const leaf = `NOT EXISTS (SELECT 1 FROM dominoes c WHERE c.parent_id = d.id AND c.archived_at IS NULL)`;
  const q = (sql, params) => db.query(sql, params).then((r) => r.rows);
  const picks = await q(
    `SELECT d.id, d.title, d.state, o.name AS org FROM daily_picks p JOIN dominoes d ON d.id = p.domino_id JOIN orgs o ON o.id = d.org_id
     WHERE p.user_id = $1 AND p.day = $2 AND d.archived_at IS NULL ORDER BY p.position`,
    [user.id, day],
  );
  const due = await q(
    `SELECT d.id, d.title, o.name AS org FROM dominoes d JOIN orgs o ON o.id = d.org_id JOIN memberships m ON m.org_id = d.org_id AND m.user_id = $1
     WHERE d.archived_at IS NULL AND d.state <> 'fallen' AND ${leaf} AND (${mine})
       AND (d.due_at AT TIME ZONE $3)::date = $2::date ORDER BY d.due_at`,
    [user.id, day, user.tz],
  );
  const overdue = await q(
    `SELECT d.id, d.title, o.name AS org FROM dominoes d JOIN orgs o ON o.id = d.org_id JOIN memberships m ON m.org_id = d.org_id AND m.user_id = $1
     WHERE d.archived_at IS NULL AND d.state <> 'fallen' AND ${leaf} AND (${mine}) AND d.due_at < now() ORDER BY d.due_at LIMIT 10`,
    [user.id],
  );
  const signoffs = await q(
    `SELECT d.id, d.title, o.name AS org FROM dominoes d JOIN orgs o ON o.id = d.org_id
     JOIN memberships m ON m.org_id = d.org_id AND m.user_id = $1 AND m.role IN ('admin', 'lead')
     WHERE d.archived_at IS NULL AND d.approval_requested_at IS NOT NULL ORDER BY d.approval_requested_at LIMIT 10`,
    [user.id],
  );
  // Yesterday in their workspaces: what the team finished (the recap, in one line each).
  const finished = await q(
    `SELECT d.id, d.title, o.name AS org, u.name AS by FROM events e JOIN dominoes d ON d.id = e.domino_id JOIN orgs o ON o.id = e.org_id
     JOIN memberships m ON m.org_id = e.org_id AND m.user_id = $1 AND m.role <> 'guest' LEFT JOIN users u ON u.id = e.actor_id
     WHERE e.type = 'domino.fell' AND e.created_at > now() - interval '24 hours' AND d.archived_at IS NULL ORDER BY e.created_at DESC LIMIT 8`,
    [user.id],
  );
  return { picks, due, overdue, signoffs, finished, empty: !picks.length && !due.length && !overdue.length && !signoffs.length };
}

function digestEmail(user, d) {
  const rows = (items, late = false) => items.map((i) => ({ title: `${i.title}${i.state === 'fallen' ? ' ✓' : ''}`, meta: i.org, url: linkTo(i.id), tag: late ? 'late' : null }));
  const counts = [d.picks.length && `${d.picks.length} picks`, d.due.length && `${d.due.length} due`, d.overdue.length && `${d.overdue.length} overdue`, d.signoffs.length && `${d.signoffs.length} to sign off`].filter(Boolean).join(', ');
  const mail = render({
    preheader: counts,
    title: 'Your day in DominoFlow',
    greeting: `Good morning ${user.name.split(' ')[0]},`,
    intro: 'Here is what is on your plate today.',
    sections: [
      { heading: `Today's picks (${d.picks.length})`, items: rows(d.picks) },
      { heading: `Due today (${d.due.length})`, items: rows(d.due) },
      { heading: `Overdue (${d.overdue.length})`, items: rows(d.overdue, true) },
      { heading: `Waiting for your sign-off (${d.signoffs.length})`, items: rows(d.signoffs) },
      ...(d.finished?.length ? [{ heading: `Finished in the last day (${d.finished.length})`, items: d.finished.map((i) => ({ title: `${i.title} ✓`, meta: [i.by, i.org].filter(Boolean).join(' · '), url: linkTo(i.id) })) }] : []),
    ],
    cta: { label: 'Plan my day', url: linkTo(null) },
    footer: 'Turn this digest off in DominoFlow → your profile → Notifications.',
  });
  return { subject: `Your day in DominoFlow: ${counts}`, html: mail.html, text: mail.text };
}

/** Job "digest-tick" (every 10 minutes): send digests that are due. Returns how many were sent. */
export async function digestTick({ db = pool, now = new Date() } = {}) {
  const email = emailReady();
  const wa = whatsappReady();
  if (!email && !wa) return 0;
  const users = (
    await db.query(
      `SELECT u.id, u.name, u.email, coalesce(u.timezone, 'Africa/Dar_es_Salaam') AS tz,
              coalesce(p.digest_email, true) AS digest_email, coalesce(p.digest_whatsapp, false) AS digest_whatsapp, p.digest_last_sent::text AS digest_last_sent,
              (SELECT address FROM contact_points c WHERE c.user_id = u.id AND c.channel = 'whatsapp' AND c.verified_at IS NOT NULL) AS whatsapp
       FROM users u LEFT JOIN notification_prefs p ON p.user_id = u.id
       WHERE EXISTS (SELECT 1 FROM memberships m WHERE m.user_id = u.id) AND u.deactivated_at IS NULL AND u.deleted_at IS NULL
         AND (coalesce(p.digest_email, true) OR coalesce(p.digest_whatsapp, false))`,
    )
  ).rows;
  let sent = 0;
  for (const u of users) {
    const m = localMinutes(u.tz, now);
    const day = localDate(u.tz, now);
    if (m < at() || m > at() + 4 * 60) continue; // a morning window, so a late restart doesn't send at night
    if (u.digest_last_sent && u.digest_last_sent >= day) continue;
    // Claim today's digest first so two workers never both send it.
    const claim = await db.query(
      `INSERT INTO notification_prefs (user_id, digest_last_sent) VALUES ($1, $2)
       ON CONFLICT (user_id) DO UPDATE SET digest_last_sent = $2 WHERE notification_prefs.digest_last_sent IS NULL OR notification_prefs.digest_last_sent < $2
       RETURNING user_id`,
      [u.id, day],
    );
    if (!claim.rowCount) continue;
    const d = await buildDigest(db, u, day);
    if (d.empty) continue;
    if (email && u.digest_email && u.email) {
      try {
        const msg = digestEmail(u, d);
        const id = await sendEmail({ to: u.email, ...msg });
        await db.query(`INSERT INTO deliveries (user_id, channel, status, detail, provider_id) VALUES ($1, 'email', 'sent', 'daily digest', $2)`, [u.id, id]);
        sent += 1;
      } catch (err) {
        await db.query(`INSERT INTO deliveries (user_id, channel, status, detail) VALUES ($1, 'email', 'failed', $2)`, [u.id, `daily digest: ${err.message}`.slice(0, 1000)]);
      }
    }
    if (wa && u.digest_whatsapp && u.whatsapp) {
      try {
        const head = `Your day: ${d.picks.length} picks, ${d.due.length} due, ${d.overdue.length} overdue${d.signoffs.length ? `, ${d.signoffs.length} to sign off` : ''}`;
        const id = await sendUpdate(u.whatsapp, head, linkTo(null));
        await db.query(`INSERT INTO deliveries (user_id, channel, status, detail, provider_id) VALUES ($1, 'whatsapp', 'sent', 'daily digest', $2)`, [u.id, id]);
        sent += 1;
      } catch (err) {
        await db.query(`INSERT INTO deliveries (user_id, channel, status, detail) VALUES ($1, 'whatsapp', 'failed', $2)`, [u.id, `daily digest: ${err.message}`.slice(0, 1000)]);
      }
    }
  }
  return sent;
}
