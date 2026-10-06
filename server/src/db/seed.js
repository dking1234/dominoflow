// Demo data: one user and a small domino graph to play with.
import bcrypt from 'bcryptjs';
import { pool, tx } from './pool.js';
import { migrate } from './migrator.js';
import { createContext } from '../engine/context.js';
import { createDomino, addEdge } from '../engine/cascade.js';

const EMAIL = 'demo@dominoflow.local';
const PASSWORD = 'domino123';

await migrate({ quiet: true });

await tx(async (client) => {
  const existing = await client.query('SELECT id FROM users WHERE email = $1', [EMAIL]);
  if (existing.rowCount) {
    console.log(`demo user already exists: ${EMAIL} / ${PASSWORD}`);
    return;
  }
  const org = await client.query("INSERT INTO orgs (name) VALUES ('Demo space') RETURNING id");
  const user = await client.query(
    "INSERT INTO users (org_id, name, email, password_hash, role) VALUES ($1, 'Demo User', $2, $3, 'admin') RETURNING id",
    [org.rows[0].id, EMAIL, await bcrypt.hash(PASSWORD, 10)],
  );
  const ctx = createContext({ orgId: org.rows[0].id, actorId: user.rows[0].id });
  const mk = (input) => createDomino(client, ctx, input);
  const inDays = (n) => new Date(Date.now() + n * 864e5).toISOString();

  const objective = await mk({ title: 'Launch DominoFlow v1', level: 'objective', impact: 6, dueAt: inDays(42) });
  const design = await mk({ title: 'Design', parentId: objective.id, impact: 4 });
  const build = await mk({ title: 'Build MVP', parentId: objective.id, impact: 6 });
  const launch = await mk({ title: 'Launch', parentId: objective.id, impact: 5 });

  const interviews = await mk({ title: 'User interviews', parentId: design.id, execRequired: 5, impact: 3, effortEstMin: 45 });
  const wireframes = await mk({ title: 'Wireframes', parentId: design.id, impact: 4, effortEstMin: 180, dueAt: inDays(7) });
  const schema = await mk({ title: 'Database schema', parentId: build.id, impact: 5, effortEstMin: 120 });
  const cascade = await mk({ title: 'Cascade engine', parentId: build.id, impact: 6, effortEstMin: 480 });
  const board = await mk({ title: 'Domino board UI', parentId: build.id, impact: 5, effortEstMin: 360 });
  const beta = await mk({ title: 'Invite 10 beta users', parentId: launch.id, execRequired: 10, impact: 4, effortEstMin: 15 });
  await mk({ title: 'Daily standup', level: 'action', execRequired: 20, impact: 2, effortEstMin: 15 });

  await addEdge(client, ctx, { fromId: interviews.id, toId: wireframes.id, type: 'partial', threshold: 0.6 });
  await addEdge(client, ctx, { fromId: schema.id, toId: cascade.id });
  await addEdge(client, ctx, { fromId: wireframes.id, toId: board.id });
  await addEdge(client, ctx, { fromId: build.id, toId: launch.id });
  void beta;
  console.log(`seeded demo data — sign in with ${EMAIL} / ${PASSWORD}`);
});

await pool.end();
