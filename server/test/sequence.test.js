// Dominoes keep the order they were made in, even when an AI plan creates them all in one transaction,
// and the board orders steps by tree + push edges.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { pool, tx } from '../src/db/pool.js';
import { migrate } from '../src/db/migrator.js';
import { createContext } from '../src/engine/context.js';
import { materialize } from '../src/ai/decomposer.js';
import { insertUser } from './helpers.js';
import { sequence, inSequence } from '../../web/src/sequence.js';

before(() => migrate({ quiet: true }));
after(() => pool.end());

const node = (key, title, children = []) => ({ key, title, level: 'task', impact: 3, execRequired: 1, children });

test('an AI plan comes back in the order it was written, with step numbers', async () => {
  const org = (await pool.query("INSERT INTO orgs (name) VALUES ('seq') RETURNING id")).rows[0].id;
  const u = await insertUser(pool, org, { name: 'ana', email: `ana-seq-${Date.now()}@t.io`, role: 'admin' });
  const draft = {
    objective: node('o', 'Open a shop', [
      node('p1', 'Find a place', [node('t1', 'List areas'), node('t2', 'Visit three'), node('t3', 'Sign lease')]),
      node('p2', 'Stock', [node('t4', 'Pick suppliers'), node('t5', 'Order')]),
      node('p3', 'Open day'),
    ]),
    // Written out of order on purpose: "Order" must come after "Pick suppliers" anyway,
    // and "Stock" waits for "Find a place".
    edges: [
      { from: 't4', to: 't5', type: 'full' },
      { from: 'p1', to: 'p2', type: 'full' },
    ],
  };
  await tx((c) => materialize(c, createContext({ orgId: org, actorId: u.id }), draft));
  const rows = (await pool.query('SELECT id, parent_id, title, seq, created_at FROM dominoes WHERE org_id = $1 ORDER BY seq', [org])).rows;
  const created = new Set(rows.map((r) => String(r.created_at)));
  assert.equal(created.size, 1, 'all created in one transaction (same timestamp)');
  assert.deepEqual(
    rows.map((r) => r.title),
    ['Open a shop', 'Find a place', 'List areas', 'Visit three', 'Sign lease', 'Stock', 'Pick suppliers', 'Order', 'Open day'],
  );

  const edges = (await pool.query('SELECT from_id, to_id FROM edges WHERE org_id = $1', [org])).rows;
  // Shuffle the input: the board must still put them in sequence.
  const shuffled = [...rows].reverse();
  const { index, label } = sequence(shuffled, edges);
  const ordered = inSequence(shuffled, index);
  assert.deepEqual(ordered.map((r) => r.title), rows.map((r) => r.title));
  const byTitle = Object.fromEntries(rows.map((r) => [r.title, label.get(r.id)]));
  assert.deepEqual(
    [byTitle['Open a shop'], byTitle['Find a place'], byTitle['Sign lease'], byTitle['Stock'], byTitle['Order'], byTitle['Open day']],
    [undefined, '1', '1.3', '2', '2.2', '3'],
  );
});

test('push edges reorder siblings that were made in the wrong order', () => {
  const d = (id, seq, parent_id = 'p') => ({ id, seq, parent_id });
  const list = [{ id: 'p', seq: 1 }, d('deploy', 2), d('build', 3), d('test', 4)];
  // build -> test -> deploy, although deploy was made first.
  const edges = [
    { from_id: 'build', to_id: 'test' },
    { from_id: 'test', to_id: 'deploy' },
  ];
  const { index, label } = sequence(list, edges);
  assert.deepEqual(inSequence(list, index).map((x) => x.id), ['p', 'build', 'test', 'deploy']);
  assert.equal(label.get('deploy'), '3');
  // A cycle doesn't hang or drop anything.
  const loop = sequence(list, [...edges, { from_id: 'deploy', to_id: 'build' }]);
  assert.equal(loop.index.size, 4);
});
