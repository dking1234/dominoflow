// The order work happens in: plans in the order they were made, and inside each one its steps in
// tree order (a parent before its children), with push edges respected among siblings (if A pushes B,
// A comes first). Each domino also gets an outline number like 2.1.3 so the sequence is visible.

const bySeq = (a, b) => (Number(a.seq) || 0) - (Number(b.seq) || 0) || String(a.created_at).localeCompare(String(b.created_at));

/** Order siblings: earliest first, but never before a sibling that pushes it. */
function orderSiblings(siblings, edges, ancestorIn) {
  if (siblings.length < 2) return siblings;
  const ids = new Set(siblings.map((d) => d.id));
  const before = new Map(siblings.map((d) => [d.id, new Set()])); // id -> siblings that must come first
  for (const e of edges) {
    // Lift both ends to this sibling level (an edge between two grandchildren orders their branches).
    const a = ancestorIn(e.from_id, ids);
    const b = ancestorIn(e.to_id, ids);
    if (a && b && a !== b) before.get(b).add(a);
  }
  const left = [...siblings].sort(bySeq);
  const out = [];
  const placed = new Set();
  while (left.length) {
    // The earliest sibling whose pushers are all placed; on a cycle, just take the earliest.
    let i = left.findIndex((d) => [...before.get(d.id)].every((p) => placed.has(p)));
    if (i < 0) i = 0;
    const [d] = left.splice(i, 1);
    placed.add(d.id);
    out.push(d);
  }
  return out;
}

/**
 * @param {object[]} dominoes all dominoes in the workspace (with id, parent_id, seq)
 * @param {object[]} edges push edges (from_id, to_id)
 * @returns {{ index: Map<string, number>, label: Map<string, string> }}
 */
export function sequence(dominoes, edges = []) {
  const byId = new Map(dominoes.map((d) => [d.id, d]));
  const kids = new Map();
  const roots = [];
  for (const d of dominoes) {
    if (d.parent_id && byId.has(d.parent_id)) {
      if (!kids.has(d.parent_id)) kids.set(d.parent_id, []);
      kids.get(d.parent_id).push(d);
    } else roots.push(d);
  }
  const ancestorIn = (id, set) => {
    let cur = byId.get(id);
    while (cur) {
      if (set.has(cur.id)) return cur.id;
      cur = cur.parent_id ? byId.get(cur.parent_id) : null;
    }
    return null;
  };

  const index = new Map();
  const label = new Map();
  let n = 0;
  // Steps are numbered inside their own plan (1, 1.1, 1.2, 2 …); top-level plans carry no number.
  const walk = (list, prefix) => {
    orderSiblings(list, edges, ancestorIn).forEach((d, i) => {
      const l = prefix === null ? '' : prefix ? `${prefix}.${i + 1}` : String(i + 1);
      index.set(d.id, n++);
      if (l) label.set(d.id, l);
      walk(kids.get(d.id) || [], prefix === null ? '' : l);
    });
  };
  walk(roots, null);
  return { index, label };
}

/** Sort a list of dominoes into sequence order. */
export const inSequence = (list, index) =>
  [...list].sort((a, b) => (index.get(a.id) ?? Infinity) - (index.get(b.id) ?? Infinity));
