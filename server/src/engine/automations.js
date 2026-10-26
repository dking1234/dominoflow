// Rules: "when a task in Website falls, assign QA and set it due in 2 days". They run after a change is saved,
// in their own transaction, and never trigger other rules (so they can't loop).
import { pool, tx } from '../db/pool.js';
import { createContext, addEvent } from './context.js';
import { createDomino } from './cascade.js';
import { setAssignees } from './assign.js';
import { notify } from './reminders.js';

export const TRIGGERS = {
  created: { event: 'domino.created', label: 'A task is added' },
  started: { event: 'domino.started', label: 'A task is started' },
  fell: { event: 'domino.fell', label: 'A task is finished' },
  blocked: { event: 'domino.blocked', label: 'A task is blocked' },
  ready: { event: 'domino.unlocked', label: 'A task becomes ready (its blockers are done)' },
  signoff: { event: 'approval.requested', label: 'A task waits for sign-off' },
};
const BY_EVENT = new Map(Object.entries(TRIGGERS).map(([k, v]) => [v.event, k]));
export const ACTION_TYPES = ['assign', 'set_priority', 'set_due', 'set_stage', 'notify', 'comment', 'add_task'];

function matches(rule, d, ancestors) {
  if (rule.plan_id && !ancestors.has(rule.plan_id)) return false;
  const c = rule.conditions ?? {};
  if (c.levels?.length && !c.levels.includes(d.level)) return false;
  if (c.priorities?.length && !c.priorities.includes(d.priority)) return false;
  if (c.titleContains && !d.title.toLowerCase().includes(String(c.titleContains).toLowerCase())) return false;
  return true;
}

async function runAction(c, ctx, rule, d, a) {
  const who = (await c.query('SELECT owner_id, coalesce(array_agg(user_id) FILTER (WHERE user_id IS NOT NULL), \'{}\') AS assignees FROM dominoes LEFT JOIN assignments ON domino_id = dominoes.id WHERE dominoes.id = $1 GROUP BY owner_id', [d.id])).rows[0];
  switch (a.type) {
    case 'assign': {
      const ok = (await c.query('SELECT user_id FROM memberships WHERE org_id = $1 AND user_id = ANY($2) AND role <> \'viewer\'', [ctx.orgId, a.userIds ?? []])).rows.map((r) => r.user_id);
      if (ok.length) await setAssignees(c, ctx, d.id, ok);
      return;
    }
    case 'set_priority':
      await c.query('UPDATE dominoes SET priority = $2, version = version + 1 WHERE id = $1', [d.id, a.priority]);
      return;
    case 'set_stage':
      await c.query("UPDATE dominoes SET stage = $2, version = version + 1 WHERE id = $1 AND state <> 'fallen' AND EXISTS (SELECT 1 FROM orgs WHERE id = $3 AND $2 = ANY(stages))", [d.id, a.stage, ctx.orgId]);
      return;
    case 'set_due':
      await c.query("UPDATE dominoes SET due_at = date_trunc('day', now()) + make_interval(days => $2) + interval '17 hours', version = version + 1 WHERE id = $1", [d.id, Number(a.days) || 1]);
      return;
    case 'comment':
      await c.query("INSERT INTO comments (org_id, domino_id, author_id, body) VALUES ($1, $2, NULL, $3)", [ctx.orgId, d.id, `⚙️ ${rule.name}: ${a.text}`]);
      return;
    case 'notify': {
      let to = [];
      if (a.to === 'owner') to = who?.owner_id ? [who.owner_id] : [];
      else if (a.to === 'assignees') to = who?.assignees?.length ? who.assignees : who?.owner_id ? [who.owner_id] : [];
      else if (a.to === 'leads') to = (await c.query("SELECT user_id FROM memberships WHERE org_id = $1 AND role IN ('admin','lead') AND NOT via_system", [ctx.orgId])).rows.map((r) => r.user_id);
      else if (a.userId) to = [a.userId];
      for (const userId of new Set(to)) {
        ctx.notifications.push(await notify(c, { userId, orgId: ctx.orgId, dominoId: d.id, kind: 'automation', title: a.message ? `${a.message}` : `${rule.name}: ${d.title}`, body: d.title }));
      }
      return;
    }
    case 'add_task': {
      const parentId = d.parent_id ?? d.id;
      await createDomino(c, ctx, { title: String(a.title).slice(0, 200), parentId, ...(a.assigneeId ? {} : {}) });
      return;
    }
    default:
  }
}

/** Run the rules that match what just happened. Called after a change commits; never throws. */
export async function runAutomations(prev) {
  if (!prev?.orgId || prev.fromRule || !prev.events?.length) return;
  try {
    const wanted = prev.events.map((e) => ({ trigger: BY_EVENT.get(e.type), dominoId: e.dominoId })).filter((x) => x.trigger && x.dominoId);
    if (!wanted.length) return;
    const rules = (await pool.query('SELECT * FROM automation_rules WHERE org_id = $1 AND enabled AND trigger = ANY($2)', [prev.orgId, [...new Set(wanted.map((w) => w.trigger))]])).rows;
    if (!rules.length) return;
    const ctx = createContext({ orgId: prev.orgId, actorId: null });
    ctx.fromRule = true;
    await tx(async (c) => {
      for (const w of wanted) {
        const d = (await c.query('SELECT * FROM dominoes WHERE id = $1 AND org_id = $2 AND archived_at IS NULL', [w.dominoId, prev.orgId])).rows[0];
        if (!d) continue;
        const ancestors = new Set((await c.query('SELECT ancestor FROM domino_closure WHERE descendant = $1', [d.id])).rows.map((r) => r.ancestor));
        for (const rule of rules.filter((r) => r.trigger === w.trigger && matches(r, d, ancestors))) {
          try {
            await c.query('SAVEPOINT rule');
            for (const a of rule.actions ?? []) await runAction(c, ctx, rule, d, a);
            await c.query('RELEASE SAVEPOINT rule');
            await c.query('UPDATE automation_rules SET run_count = run_count + 1, last_run_at = now(), last_error = NULL WHERE id = $1', [rule.id]);
            await addEvent(c, ctx, 'automation.ran', d.id, { rule: rule.name });
          } catch (err) {
            await c.query('ROLLBACK TO SAVEPOINT rule');
            await c.query('UPDATE automation_rules SET last_error = $2, last_run_at = now() WHERE id = $1', [rule.id, err.message.slice(0, 300)]);
          }
        }
      }
    });
    const { publish } = await import('../realtime.js');
    publish(ctx);
  } catch (err) {
    console.error('[automations]', err.message);
  }
}
