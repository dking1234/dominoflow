// What runs in the background, and how often. Used by the API process (default) and `npm run worker`.
import { pool, tx } from '../db/pool.js';
import { createContext } from '../engine/context.js';
import { scanOrg } from '../engine/risk.js';
import { renewHabits } from '../engine/cascade.js';
import { fireDueReminders } from '../engine/reminders.js';
import { forecastOrg, summarize, snapshot } from '../engine/forecast.js';
import { fanOut, sendChannel } from '../notify/dispatch.js';
import { digestTick } from '../notify/digest.js';
import { defineJob, every, onJobFailed } from './queue.js';
import { syncAll } from '../brain/index.js';
import { runAll as runAgents } from '../agent/index.js';

const MIN = 60_000;

/** Register every job handler. `publish` / `toUser` push live updates (only in the API process). */
export function registerJobs({ publish = null, toUser = null } = {}) {
  defineJob('risk-scan', async () => {
    const orgs = (await pool.query('SELECT id FROM orgs')).rows;
    for (const o of orgs) {
      const ctx = createContext({ orgId: o.id, actorId: null });
      const result = await tx((c) => scanOrg(c, ctx));
      if (publish && (result.raised.length || ctx.events.length || ctx.notifications.length)) publish(ctx, result);
    }
  });

  defineJob('personal-tick', async () => {
    const orgs = (
      await pool.query("SELECT DISTINCT org_id FROM dominoes WHERE recurrence IS NOT NULL AND archived_at IS NULL AND state = 'fallen'")
    ).rows;
    for (const o of orgs) {
      const ctx = createContext({ orgId: o.org_id, actorId: null });
      await tx((c) => renewHabits(c, ctx));
      if (publish && ctx.events.length) publish(ctx);
    }
    const sent = await tx((c) => fireDueReminders(c));
    for (const n of sent) toUser?.(n.user_id, 'notification', n);
  });

  defineJob('forecast-snapshots', async () => {
    const orgs = (await pool.query('SELECT DISTINCT org_id FROM dominoes WHERE archived_at IS NULL AND parent_id IS NULL')).rows;
    for (const o of orgs) {
      const client = await pool.connect();
      try {
        const f = await forecastOrg(client, o.org_id);
        const roots = [...f.model.byId.values()].filter((d) => !d.parent_id);
        for (const r of roots) await snapshot(client, o.org_id, summarize(f.model, f.sim, r.id));
      } finally {
        client.release();
      }
    }
  });

  defineJob('digest-tick', () => digestTick());
  defineJob('brain-sync', () => syncAll({ embedCap: Number(process.env.BRAIN_EMBED_PER_RUN || 200) }));
  defineJob('agent-scan', async () => {
    if (process.env.AGENT_ENABLED === 'false') return;
    for (const r of await runAgents()) for (const n of r.notifications ?? []) toUser?.(n.user_id, 'notification', n);
  });
  defineJob('notify', (data) => fanOut(data));
  defineJob('send', (data, info) => sendChannel(data, info));

  onJobFailed((name, data, err) => {
    if (name !== 'send') console.error(`background job ${name} gave up: ${err.message}`);
  });
}

/** Start the repeating jobs. */
export async function scheduleJobs() {
  await every('personal-tick', MIN, {}, { firstDelay: 3000 });
  await every('risk-scan', Number(process.env.RISK_SCAN_MINUTES || 10) * MIN, {}, { firstDelay: 5000 });
  await every('digest-tick', 10 * MIN, {}, { firstDelay: 20_000 });
  await every('brain-sync', Number(process.env.BRAIN_SYNC_MINUTES || 2) * MIN, {}, { firstDelay: 30_000 });
  await every('agent-scan', Number(process.env.AGENT_SCAN_MINUTES || 60) * MIN, {}, { firstDelay: 2 * MIN });
  await every('forecast-snapshots', 6 * 60 * MIN, {}, { firstDelay: 60_000 });
}
