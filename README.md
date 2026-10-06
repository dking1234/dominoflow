# DominoFlow

Domino-effect task execution with rewards and AI prioritisation. Every objective, project, task and action is a **domino**; completing one pushes the next. The engine always knows which domino to push next so the most others fall with it.

Full system spec: [DominoFlow — System Specification](https://claude.ai/code/artifact/ef66f0eb-a9ce-42f1-a956-164d6c551be9)

## Phase 1 MVP (this repo)

- **Domino tree** — objectives → projects → tasks → actions, progress rolls up by impact weight.
- **Push edges** — `full`, `partial` (unlock at N%), `join_all`, `join_any`, `soft`; cycles are rejected.
- **Cascade engine** — logging the last execution makes a domino fall, unlocks successors, raises parents, credits rewards, all in one transaction.
- **Rewards** — fall points with momentum, cascade bonus, team cascade, verification for impact ≥ 4, reversal on reopen.
- **Leverage score v1** — `GET /api/v1/me/next` ranks what to push next.
- **Live board** — React UI with real-time cascade highlights over Socket.IO.

## Phase 2: AI core

- **Plan with AI** — type an objective (plus optional deadline and context) and get an editable domino tree with chains. Nothing is created until you accept. Every draft is logged so `GET /api/v1/ai/stats` tracks the Phase 2 exit gate (60% of AI drafts accepted).
- **Providers** — set `AI_PROVIDER` in `server/.env` to `anthropic`, `openai` or `ollama` (local, no key). With `none` (default) a built-in template turns your context lines into tasks, so the planner always works.
- **Risk scanner** — every `RISK_SCAN_MINUTES` (default 10) the server flags **stalled** dominoes (quiet for 2× their usual rhythm), **drifting** ones (time logged > 1.5× estimate) and **overdue** ones, each with the dominoes it holds up. Logging work or a fall clears them. See the Risks tab or `GET /api/v1/risks`.

```bash
# server/.env examples
AI_PROVIDER=ollama          # uses http://localhost:11434, model llama3.1 (override with AI_MODEL)
AI_PROVIDER=anthropic       # needs AI_API_KEY
AI_PROVIDER=openai          # needs AI_API_KEY
```

## Run it locally (Windows, macOS, Linux)

Requirements: Node.js 20+, Docker Desktop.

```bash
docker compose up -d        # PostgreSQL on :5433 (and Redis on :6380 for Phase 2)
npm install
npm run db:migrate
npm run db:seed             # optional demo data: demo@dominoflow.local / domino123
npm run dev                 # API on :4000, web on http://localhost:5173
```

Settings live in `server/.env` (copy `server/.env.example`). The defaults already match `docker-compose.yml`, so the file is optional for local work.

## Tests

```bash
npm test                    # engine tests against the PostgreSQL in DATABASE_URL
```

## Layout

```
docker-compose.yml        PostgreSQL 16 + Redis 7
server/                   Node.js + Express 5 API
  src/db/migrations/      SQL migrations
  src/engine/             cascade.js, rewards.js, leverage.js
  src/routes/             REST endpoints
  src/realtime.js         Socket.IO gateway
  test/                   engine tests (node:test)
web/                      React + Vite domino board
```

## API (v1)

| Method | Path | Purpose |
| --- | --- | --- |
| POST | /api/v1/auth/register, /auth/login | Account + JWT |
| GET/POST | /api/v1/dominoes | List, create |
| PATCH/DELETE | /api/v1/dominoes/:id | Edit (version check), archive |
| POST | /api/v1/dominoes/:id/start, /executions, /reopen, /block, /unblock, /verify | State changes |
| GET/POST/DELETE | /api/v1/edges | Push edges |
| GET | /api/v1/me/next | Top 3 by leverage score |
| GET | /api/v1/rewards/me, /rewards/leaderboard | Points, momentum |
| GET | /api/v1/events | Activity feed |
| GET | /api/v1/ai/status | Which AI provider is active |
| POST | /api/v1/ai/decompose | Objective → draft domino tree (not saved) |
| POST | /api/v1/ai/drafts/:id/accept, /discard | Create the (edited) draft, or drop it |
| GET | /api/v1/ai/stats | Draft acceptance rate (exit gate) |
| GET/POST | /api/v1/risks, /risks/scan | Open risk alerts, scan now |

## Roadmap

1. **MVP personal** ✓ → 2. **AI core** ✓ (decomposer, stall/drift/overdue alerts; BullMQ workers once Redis is in place) → 3. **Teams** (roles, shared chains, React Native app) → 4. **Prediction** (Monte Carlo, calibration, auto-replan) → 5. **Scale**.

Current simplifications: JWT access tokens last 7 days (no refresh rotation yet); scores are computed on request and the risk scan runs in-process instead of in Redis/BullMQ workers.
