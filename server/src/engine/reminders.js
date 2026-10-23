// Reminders and notifications. A domino can carry a reminder time; when it comes due, the people
// working on it (assignees, else the owner) get a notification. Reminders on habits repeat.
import { pool, tx } from '../db/pool.js';
import { createContext } from './context.js';
import { renewHabits } from './cascade.js';
import { dispatch } from '../notify/dispatch.js';

const DAY = 864e5;

/** Weekday (0 = Sunday) of an instant in a time zone. */
function weekdayIn(date, tz) {
  const name = new Intl.DateTimeFormat('en-US', { weekday: 'short', timeZone: tz }).format(date);
  return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(name);
}

/** The next time a repeating reminder should fire, strictly after `now`. */
export function nextReminder(at, recurrence, tz, now = Date.now()) {
  let t = new Date(at).getTime();
  const step = recurrence === 'weekly' ? 7 * DAY : DAY;
  do {
    t += step;
    if (recurrence === 'weekdays') {
      while ([0, 6].includes(weekdayIn(new Date(t), tz))) t += DAY;
    }
  } while (t <= now);
  return new Date(t);
}

export async function notify(client, { userId, orgId, dominoId = null, kind, title, body = null }) {
  const { rows } = await client.query(
    `INSERT INTO notifications (user_id, org_id, domino_id, kind, title, body) VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING id, user_id, org_id, domino_id, kind, title, body, created_at, read_at`,
    [userId, orgId, dominoId, kind, title, body],
  );
  void dispatch(rows[0]); // email / push / WhatsApp, per the person's settings (after commit)
  return rows[0];
}

/** Fire every reminder that is due. Returns the notifications created (for pushing to clients). */
export async function fireDueReminders(client, now = new Date()) {
  const due = (
    await client.query(
      `SELECT d.id, d.org_id, d.title, d.state, d.recurrence, d.remind_at, d.due_at, d.owner_id,
              coalesce(u.timezone, 'Africa/Dar_es_Salaam') AS tz,
              coalesce(array_agg(a.user_id) FILTER (WHERE a.user_id IS NOT NULL), '{}') AS assignees
       FROM dominoes d LEFT JOIN users u ON u.id = d.owner_id LEFT JOIN assignments a ON a.domino_id = d.id
       WHERE d.remind_at <= $1 AND d.reminded_at IS NULL AND d.archived_at IS NULL
       GROUP BY d.id, u.timezone
       ORDER BY d.remind_at LIMIT 200`,
      [now],
    )
  ).rows;
  const sent = [];
  for (const d of due) {
    const people = d.assignees.length ? d.assignees : d.owner_id ? [d.owner_id] : [];
    // Nothing to nudge about once it has fallen (a habit already done today, or a finished task).
    if (d.state !== 'fallen') {
      const members = (
        await client.query('SELECT user_id FROM memberships WHERE org_id = $1 AND user_id = ANY($2)', [d.org_id, people])
      ).rows.map((r) => r.user_id);
      for (const userId of members) {
        sent.push(
          await notify(client, {
            userId,
            orgId: d.org_id,
            dominoId: d.id,
            kind: d.recurrence ? 'habit' : 'reminder',
            title: d.recurrence ? `Time for: ${d.title}` : `Reminder: ${d.title}`,
            body: d.due_at ? `Due ${new Date(d.due_at).toISOString()}` : null,
          }),
        );
      }
    }
    if (d.recurrence) {
      await client.query('UPDATE dominoes SET remind_at = $2 WHERE id = $1', [d.id, nextReminder(d.remind_at, d.recurrence, d.tz, now.getTime())]);
    } else {
      await client.query('UPDATE dominoes SET reminded_at = $2 WHERE id = $1', [d.id, now]);
    }
  }
  return sent;
}

/**
 * Every minute: stand finished habits back up for the new day/week, and send due reminders.
 * `publish(ctx)` pushes board events; `toUser(userId, event, payload)` pushes a notification.
 */
export function startPersonalScheduler({ intervalMs = 60_000, publish, toUser } = {}) {
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try {
      const orgs = (
        await pool.query(
          "SELECT DISTINCT org_id FROM dominoes WHERE recurrence IS NOT NULL AND archived_at IS NULL AND state = 'fallen'",
        )
      ).rows;
      for (const o of orgs) {
        const ctx = createContext({ orgId: o.org_id, actorId: null });
        await tx((c) => renewHabits(c, ctx));
        if (publish && ctx.events.length) publish(ctx);
      }
      const sent = await tx((c) => fireDueReminders(c));
      for (const n of sent) toUser?.(n.user_id, 'notification', n);
    } catch (err) {
      console.error('personal scheduler failed:', err.message);
    } finally {
      running = false;
    }
  };
  const first = setTimeout(run, 3000);
  const timer = setInterval(run, intervalMs);
  timer.unref?.();
  first.unref?.();
  return () => {
    clearTimeout(first);
    clearInterval(timer);
  };
}
