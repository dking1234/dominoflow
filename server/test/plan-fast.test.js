// Faster, better-ordered plans: outline drafting, edit operations for changes, testing before release, steps not tasks.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { parseOutline, normalizeDraft, fixPhaseOrder, applyOps, decompose, revise } from '../src/ai/decomposer.js';

const env = { ...process.env };
after(() => {
  process.env = env;
});
const titles = (n, d = 0) => [`${'  '.repeat(d)}${n.title}${n.execSteps ? ` [${n.execSteps.join('; ')}]` : ''}`, ...n.children.flatMap((c) => titles(c, d + 1))];
const chains = (draft) => {
  const t = new Map();
  const w = (n) => {
    t.set(n.key, n.title);
    n.children.forEach(w);
  };
  w(draft.objective);
  return draft.edges.map((e) => `${t.get(e.from)} -> ${t.get(e.to)}`);
};

const OUTLINE = `Here is the plan:
# Launch the booking site
## Plan the work | 4
- Define scope | 5 | 60
## Build the site | 6
- Build booking API | 6 | 4h | Design schema; Write endpoints; Add tests
- Build the pages | 5 | 180
## Release | 5
- Deploy to the cloud | 5 | 90
## Test everything | 5
- Run QA | 5 | 120
ORDER:
Plan the work -> Build the site
Build the site -> Release
Release -> Test everything
NOTES: Small team, React front end.`;

test('the outline format parses into a full plan, with named steps and chains', () => {
  const d = normalizeDraft(parseOutline(OUTLINE));
  const api = d.objective.children[1].children[0];
  assert.equal(api.title, 'Build booking API');
  assert.deepEqual(api.execSteps, ['Design schema', 'Write endpoints', 'Add tests']);
  assert.equal(api.execRequired, 3);
  assert.equal(api.effortEstMin, 240);
  assert.equal(d.notes, 'Small team, React front end.');
  assert.equal(d.edges.length, 3);
  assert.equal(parseOutline('no outline here'), null);
});

test('testing phases are moved before the release, and the chains follow', () => {
  const { draft, moved } = fixPhaseOrder(normalizeDraft(parseOutline(OUTLINE)));
  assert.deepEqual(moved, ['Test everything']);
  assert.deepEqual(draft.objective.children.map((c) => c.title), ['Plan the work', 'Build the site', 'Test everything', 'Release']);
  assert.deepEqual(chains(draft).sort(), ['Build the site -> Test everything', 'Plan the work -> Build the site', 'Test everything -> Release'].sort());
});

test('edit operations: placed in order, steps stay steps', () => {
  const d = normalizeDraft(parseOutline(OUTLINE.replace(/## Test everything[\s\S]*?ORDER:/, 'ORDER:').replace('Release -> Test everything', '')));
  const { draft, applied } = applyOps(
    d,
    [
      { op: 'add', title: 'Test the site', under: 'OBJECTIVE', before: 'Release', children: [{ title: 'Run QA', steps: ['Smoke', 'Regression'] }] },
      { op: 'add', title: 'Write page copy', under: 'Build the pages' }, // asked for steps: becomes a step, not a task
      { op: 'rename', target: 'Define scope', title: 'Agree the scope' },
      { op: 'remove', target: 'nothing like this' },
    ],
    { instruction: 'add a testing phase before release and steps for build the pages' },
  );
  assert.equal(applied, 3);
  assert.deepEqual(draft.objective.children.map((c) => c.title), ['Plan the work', 'Build the site', 'Test the site', 'Release']);
  assert.ok(chains(draft).includes('Build the site -> Test the site'));
  assert.ok(chains(draft).includes('Test the site -> Release'));
  const pages = draft.objective.children[1].children[1];
  assert.deepEqual(pages.execSteps, ['Write page copy']);
  assert.equal(pages.children.length, 0);
  assert.deepEqual(draft.objective.children[2].children[0].execSteps, ['Smoke', 'Regression']);
});

test('with a model: drafting asks for an outline (one call), changes ask for operations (one short call)', async () => {
  process.env.AI_PROVIDER = 'anthropic';
  process.env.AI_API_KEY = 'k';
  const realFetch = globalThis.fetch;
  const calls = [];
  let reply = OUTLINE;
  globalThis.fetch = async (url, init) => {
    if (!String(url).startsWith('https://api.anthropic.com')) return realFetch(url, init);
    calls.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ content: [{ type: 'text', text: typeof reply === 'string' ? reply : JSON.stringify(reply) }] }), { status: 200 });
  };
  try {
    const { draft } = await decompose({ objective: 'Launch the booking site' });
    assert.equal(calls.length, 1, 'the outline was enough');
    assert.match(calls[0].system, /indented outline/);
    assert.equal(draft.objective.children[2].title, 'Test everything', 'already in the right order');

    calls.length = 0;
    reply = { ops: [{ op: 'steps', target: 'Run QA', steps: ['Smoke test', 'Regression test', 'Sign off'] }], note: 'Named the QA steps.' };
    const r = await revise({ draft, instruction: 'give Run QA steps' });
    assert.equal(calls.length, 1);
    assert.match(calls[0].system, /edit operations/);
    assert.match(calls[0].messages[0].content, /OBJECTIVE: Launch the booking site/);
    assert.equal(r.note, 'Named the QA steps.');
    const qa = r.draft.objective.children[2].children[0];
    assert.deepEqual(qa.execSteps, ['Smoke test', 'Regression test', 'Sign off']);
  } finally {
    globalThis.fetch = realFetch;
    process.env.AI_PROVIDER = 'none';
  }
});

test('child actions that are really stages become named steps; plans without chains get a suggested order', async () => {
  const { tidyDraft } = await import('../src/ai/decomposer.js');
  const d = normalizeDraft(parseOutline(`# Site
## Design | 5
- Create wireframes | 4 | 60
  - Sketch layout | 3 | 30
  - Choose colours | 2 | 30
## Build | 6
- Build API | 6 | 120
## Launch | 5
- Go live | 5 | 30`));
  const t = tidyDraft(d);
  const wf = t.objective.children[0].children[0];
  assert.deepEqual(wf.execSteps, ['Sketch layout', 'Choose colours']);
  assert.equal(wf.children.length, 0);
  assert.deepEqual(chains(t), ['Design -> Build', 'Build -> Launch']);
  assert.equal(t.edges[0].type, 'soft');
});

test('a phase asked "before launch" goes next to Launch, not inside it; "a; b" steps are split', () => {
  const d = normalizeDraft(parseOutline(`# Site
## Build | 6
- Build API | 6 | 120
## Launch website | 5
- Go live | 5 | 30
ORDER:
Build -> Launch website`));
  const { draft } = applyOps(d, [{ op: 'add', title: 'Security review', under: 'Launch website', children: [{ title: 'Penetration test', steps: ['Scan; Exploit; Report'] }] }], {
    instruction: 'add a security review phase before launch, with steps for the penetration test',
  });
  assert.deepEqual(draft.objective.children.map((c) => c.title), ['Build', 'Security review', 'Launch website']);
  assert.deepEqual(draft.objective.children[1].children[0].execSteps, ['Scan', 'Exploit', 'Report']);
  assert.deepEqual(chains(draft).sort(), ['Build -> Security review', 'Security review -> Launch website'].sort());
});

test('the model puts the phase inside Launch with a "before" sibling task: it still becomes a phase before Launch', () => {
  const d = normalizeDraft(parseOutline(`# App
## Test app | 5
- Run QA | 5 | 60
## Launch app | 5
- Prepare submission | 5 | 60
ORDER:
Test app -> Launch app`));
  const { draft } = applyOps(
    d,
    [
      { op: 'add', title: 'Security review', under: 'Launch app', before: 'Prepare submission' },
      { op: 'add', title: 'Penetration test', under: 'Security review', steps: ['Scan', 'Exploit', 'Report'] },
    ],
    { instruction: 'add a security review phase before launch, with steps for the penetration test' },
  );
  assert.deepEqual(draft.objective.children.map((c) => c.title), ['Test app', 'Security review', 'Launch app']);
  const pen = draft.objective.children[1].children[0];
  assert.equal(pen.title, 'Penetration test');
  assert.deepEqual(pen.execSteps, ['Scan', 'Exploit', 'Report']);
  assert.deepEqual(chains(draft).sort(), ['Security review -> Launch app', 'Test app -> Security review'].sort());
});
