// Domino Brain: keeps a searchable memory of a workspace and finds the pieces that answer a question.
// Search is hybrid: Postgres full-text (always on) + embeddings (when a model is set), merged with
// reciprocal-rank fusion. Vectors live in Postgres as bytes and are cached in memory per workspace.
import { createHash } from 'node:crypto';
import { pool } from '../db/pool.js';
import { chunkText, collectDocs } from './collect.js';
import { embedConfig, embedModel, embedTexts, fromBytes, toBytes } from './embed.js';

const STOP = new Set(
  ('a an and are as at be but by did do does for from had has have how i in is it its me my of on or our so that the their them then there these this ' +
    'to was we were what when where which who why will with you your about any can could should would tell show give find ' +
    'na ya wa la za kwa ni je nini lini wapi nani kwanini gani hii hiyo huu ile kuhusu au pia sana tu bado').split(' '),
);
const state = new Map(); // orgId -> { lastSync, lastError, syncing }
const cache = new Map(); // orgId -> { sig, ids, vecs }

const sha = (s) => createHash('sha1').update(s).digest('hex');
const orgState = (orgId) => {
  if (!state.has(orgId)) state.set(orgId, { lastSync: 0, lastError: null, syncing: null });
  return state.get(orgId);
};

/** Bring the memory of one workspace up to date. Embeds at most `embedCap` new chunks per call. */
export async function syncOrg(orgId, { embedCap = 200 } = {}) {
  const st = orgState(orgId);
  if (st.syncing) return st.syncing;
  st.syncing = (async () => {
    const mark = await changeMark(orgId);
    const client = await pool.connect();
    try {
      const knownFiles = new Set(
        (await client.query("SELECT DISTINCT source_id FROM brain_chunks WHERE org_id = $1 AND source_type = 'file'", [orgId])).rows.map((r) => r.source_id),
      );
      const docs = await collectDocs(client, orgId, { knownFiles });
      const keep = new Set(docs.filter((d) => d.keep).map((d) => `${d.type}|${d.id}`));
      const want = new Map();
      for (const d of docs) {
        if (d.keep) continue;
        chunkText(d.body).forEach((body, i) => {
          const content = `${d.header}\n${body}`;
          want.set(`${d.type}|${d.id}|${i}`, { ...d, chunk: i, content, hash: sha(content) });
        });
      }
      const have = (await client.query('SELECT id, source_type, source_id, chunk, content_hash FROM brain_chunks WHERE org_id = $1', [orgId])).rows;
      const stale = [];
      for (const h of have) {
        if (keep.has(`${h.source_type}|${h.source_id}`)) continue;
        const w = want.get(`${h.source_type}|${h.source_id}|${h.chunk}`);
        if (!w) stale.push(h.id);
        else if (w.hash === h.content_hash) want.delete(`${h.source_type}|${h.source_id}|${h.chunk}`);
      }
      if (stale.length) await client.query('DELETE FROM brain_chunks WHERE id = ANY($1)', [stale]);
      const changed = [...want.values()];
      for (let i = 0; i < changed.length; i += 500) {
        const part = changed.slice(i, i + 500);
        await client.query(
          `INSERT INTO brain_chunks (org_id, source_type, source_id, chunk, domino_id, author_id, source_at, content, content_hash)
           SELECT $1::uuid, * FROM unnest($2::text[], $3::text[], $4::int[], $5::uuid[], $6::uuid[], $7::timestamptz[], $8::text[], $9::text[])
           ON CONFLICT (org_id, source_type, source_id, chunk) DO UPDATE
             SET content = excluded.content, content_hash = excluded.content_hash, domino_id = excluded.domino_id,
                 author_id = excluded.author_id, source_at = excluded.source_at, embedding = NULL, embed_model = NULL, updated_at = now()`,
          [
            orgId,
            part.map((c) => c.type),
            part.map((c) => String(c.id)),
            part.map((c) => c.chunk),
            part.map((c) => c.dominoId),
            part.map((c) => c.authorId ?? null),
            part.map((c) => c.at ?? null),
            part.map((c) => c.content),
            part.map((c) => c.hash),
          ],
        );
      }
      let embedded = 0;
      const model = embedModel();
      if (model && embedCap > 0) {
        try {
          const pending = (
            await client.query('SELECT id, content FROM brain_chunks WHERE org_id = $1 AND (embedding IS NULL OR embed_model IS DISTINCT FROM $2) ORDER BY id LIMIT $3', [orgId, model, embedCap])
          ).rows;
          if (pending.length) {
            const vecs = await embedTexts(pending.map((p) => p.content), 'doc');
            await client.query(
              `UPDATE brain_chunks b SET embedding = v.e, embed_model = $3, updated_at = now()
               FROM unnest($1::bigint[], $2::bytea[]) AS v(id, e) WHERE b.id = v.id`,
              [pending.map((p) => p.id), vecs.map(toBytes), model],
            );
            embedded = pending.length;
          }
          st.lastError = null;
        } catch (err) {
          st.lastError = err.message;
        }
      }
      st.lastSync = Date.now();
      st.mark = mark;
      return { docs: docs.length, changed: changed.length, removed: stale.length, embedded, error: st.lastError };
    } finally {
      client.release();
      st.syncing = null;
    }
  })();
  return st.syncing;
}

/** What changed last in a workspace: almost every write leaves an event row. */
async function changeMark(orgId) {
  const r = (await pool.query('SELECT id AS e FROM events WHERE org_id = $1 ORDER BY created_at DESC, id DESC LIMIT 1', [orgId])).rows[0] ?? {};
  return String(r.e ?? 0);
}

/** Sync if anything changed since the last sync (used right before answering, so new comments are found at once). */
export async function freshen(orgId, { embedCap = 16 } = {}) {
  const st = orgState(orgId);
  try {
    const mark = await changeMark(orgId);
    if (mark === st.mark && Date.now() - st.lastSync < 10 * 60_000) return null;
    return await syncOrg(orgId, { embedCap });
  } catch (err) {
    st.lastError = err.message;
    return null;
  }
}

/** Words for keyword search: lower-case, no stop words, safe for to_tsquery. */
export function keywords(q) {
  return [...new Set(String(q).toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').match(/[a-z0-9]{2,}/g) ?? [])].filter((w) => !STOP.has(w)).slice(0, 12);
}

async function vectorIndex(orgId, model) {
  const sig = (await pool.query('SELECT count(*)::int AS n, max(updated_at) AS t FROM brain_chunks WHERE org_id = $1 AND embed_model = $2', [orgId, model])).rows[0];
  const key = `${model}|${sig.n}|${sig.t?.toISOString?.() ?? ''}`;
  const hit = cache.get(orgId);
  if (hit?.key === key) return hit;
  const rows = (await pool.query('SELECT id, embedding FROM brain_chunks WHERE org_id = $1 AND embed_model = $2', [orgId, model])).rows;
  const idx = { key, ids: rows.map((r) => r.id), vecs: rows.map((r) => fromBytes(r.embedding)) };
  cache.set(orgId, idx);
  return idx;
}

/**
 * Find the memory pieces that best answer `query`.
 * Returns { hits: [{ id, type, dominoId, title, state, author, at, text, score, via }], mode, note? }.
 */
export async function search(orgId, query, { k = 8, perDomino = 3 } = {}) {
  const ranked = new Map(); // chunk id -> { score, via }
  const add = (id, rank, via) => {
    const r = ranked.get(id) ?? { score: 0, via: new Set() };
    r.score += 1 / (60 + rank);
    r.via.add(via);
    ranked.set(id, r);
  };

  const words = keywords(query);
  if (words.length) {
    const tsq = words.map((w) => `${w}:*`).join(' | ');
    const rows = (
      await pool.query(
        `SELECT id FROM brain_chunks WHERE org_id = $1 AND tsv @@ to_tsquery('simple', $2)
         ORDER BY ts_rank_cd(tsv, to_tsquery('simple', $2)) DESC, source_at DESC NULLS LAST LIMIT 40`,
        [orgId, tsq],
      )
    ).rows;
    rows.forEach((r, i) => add(r.id, i, 'words'));
  }

  let mode = 'keywords';
  let note;
  const model = embedModel();
  if (model) {
    try {
      const [qv] = await embedTexts([query], 'query');
      const idx = await vectorIndex(orgId, model);
      const minSim = Number(process.env.BRAIN_MIN_SIMILARITY || 0.3);
      const scored = [];
      for (let i = 0; i < idx.vecs.length; i++) {
        const v = idx.vecs[i];
        if (v.length !== qv.length) continue;
        let dot = 0;
        for (let j = 0; j < v.length; j++) dot += v[j] * qv[j];
        if (dot >= minSim) scored.push([idx.ids[i], dot]);
      }
      scored.sort((a, b) => b[1] - a[1]);
      scored.slice(0, 40).forEach(([id], i) => add(id, i, 'meaning'));
      mode = 'hybrid';
    } catch (err) {
      note = `searched by keywords only (${err.message})`;
    }
  }

  const top = [...ranked.entries()].sort((a, b) => b[1].score - a[1].score).slice(0, k * 4);
  if (!top.length) return { hits: [], mode, ...(note ? { note } : {}) };
  const rows = (
    await pool.query(
      `SELECT b.id, b.source_type, b.source_id, b.domino_id, b.source_at, b.content, d.title, d.state, u.name AS author
       FROM brain_chunks b LEFT JOIN dominoes d ON d.id = b.domino_id LEFT JOIN users u ON u.id = b.author_id
       WHERE b.id = ANY($1) AND b.org_id = $2 AND (d.id IS NULL OR d.archived_at IS NULL)`,
      [top.map(([id]) => id), orgId],
    )
  ).rows;
  const byId = new Map(rows.map((r) => [Number(r.id), r]));
  const perD = new Map();
  const hits = [];
  for (const [id, r] of top) {
    const row = byId.get(Number(id));
    if (!row) continue;
    const n = perD.get(row.domino_id) ?? 0;
    if (n >= perDomino) continue;
    perD.set(row.domino_id, n + 1);
    hits.push({
      id: Number(row.id),
      type: row.source_type,
      sourceId: row.source_id,
      dominoId: row.domino_id,
      title: row.title,
      state: row.state,
      author: row.author,
      at: row.source_at,
      text: row.content,
      score: Number(r.score.toFixed(4)),
      via: [...r.via],
    });
    if (hits.length >= k) break;
  }
  return { hits, mode, ...(note ? { note } : {}) };
}

/** Freshen, then search. Never throws: memory is a bonus, not a requirement. */
export async function recall(orgId, query, opts = {}) {
  try {
    await freshen(orgId, opts);
    return await search(orgId, query, opts);
  } catch (err) {
    return { hits: [], mode: 'off', note: err.message };
  }
}

export async function brainStatus(orgId) {
  const c = embedConfig();
  const model = embedModel();
  const r = (
    await pool.query(
      `SELECT count(*)::int AS chunks, count(*) FILTER (WHERE embedding IS NOT NULL AND embed_model = $2)::int AS embedded,
              count(DISTINCT domino_id)::int AS dominoes,
              count(*) FILTER (WHERE source_type = 'comment')::int AS comments,
              count(*) FILTER (WHERE source_type = 'file')::int AS files
       FROM brain_chunks WHERE org_id = $1`,
      [orgId, model ?? ''],
    )
  ).rows[0];
  const st = orgState(orgId);
  return {
    mode: model ? 'hybrid' : 'keywords',
    provider: c.provider,
    model: model ? model.split(':').slice(1).join(':') : null,
    ...r,
    pending: model ? r.chunks - r.embedded : 0,
    lastSync: st.lastSync ? new Date(st.lastSync).toISOString() : null,
    error: st.lastError,
  };
}

/** For the background job: every workspace that has anything to remember. */
export async function syncAll({ embedCap = 200 } = {}) {
  const orgs = (await pool.query('SELECT DISTINCT org_id FROM dominoes WHERE archived_at IS NULL')).rows;
  const out = [];
  for (const o of orgs) out.push({ orgId: o.org_id, ...(await syncOrg(o.org_id, { embedCap })) });
  return out;
}
