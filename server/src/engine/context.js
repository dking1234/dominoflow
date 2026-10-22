/**
 * A cascade context collects everything that happened inside one transaction,
 * so it can be pushed to clients after commit.
 */
export function createContext({ orgId, actorId }) {
  return {
    orgId,
    actorId,
    events: [], // { type, dominoId, payload }
    unlocked: [], // domino ids that moved locked -> standing
    fell: [], // domino ids that fell
    credits: [], // { userId, kind, points, status, dominoId }
    notifications: [], // rows from the notifications table, pushed to each person after commit
  };
}

export async function addEvent(client, ctx, type, dominoId, payload = {}) {
  await client.query(
    'INSERT INTO events (org_id, domino_id, actor_id, type, payload) VALUES ($1, $2, $3, $4, $5)',
    [ctx.orgId, dominoId, ctx.actorId, type, payload],
  );
  ctx.events.push({ type, dominoId, payload });
}
