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

## Phase 3: Teams

- **Teams and roles** — workspace roles (admin, lead, member, viewer) plus team leads. Members work on dominoes they own, are assigned to, or that nobody owns; leads and admins can do everything; viewers are read-only.
- **Invite links** — admins and leads create a one-time link (14 days) for an email, role and team; the invitee signs up from the link. Joining by workspace id is no longer possible.
- **Assignment** — assign one or more people to a domino. Suggestions rank people by skills × free time (open hours vs weekly capacity) × on-time record, team members first.
- **Workload warnings** — someone over their weekly capacity, or one person holding more than 40% of a plan's open work.
- **Team view** — people with skills, capacity and load; teams with members, roles and points; invites.
- **Mobile app** — `mobile/` (Expo): push-next, my dominoes with one-tap +1, risks and activity. See `mobile/README.md`.

## Phase 4: Prediction

- **Forecasts** — the whole workspace is simulated 1,000 times: each person works through their items one at a time at their weekly hours, push edges set the order, and estimates vary by each person's track record. Every plan gets a *likely* date (P50), a *90% sure* date (P90) and its chance of making the deadline.
- **Calibration** — from finished dominoes with an estimate and logged minutes: "usually takes 1.4× the estimate". Forecasts use it automatically.
- **Critical path** — the chain where any delay moves the finish date; highlighted on the board, and work on it gets a 1.5× boost in *Push next*.
- **What sets the date** — the forecast names the item that finishes last and whose queue it waits in.
- **Replan** — for a late plan: move work to the person free soonest, pair up on the longest item, defer low-impact work, or (last resort) move the deadline. Each option is re-simulated, so you see its real effect before applying it.
- **At-risk alerts** — plans with under 70% chance of making their deadline show up in Risks with a Replan button.
- **Accuracy** — a daily snapshot per plan; when plans finish, the Forecasts view shows how often the 90% date landed within 15% (the Phase 4 exit gate).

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
| GET/PATCH | /api/v1/users, /users/:id | People with skills, capacity, load; edit self (admins: anyone, roles) |
| GET/POST/PATCH/DELETE | /api/v1/teams, /teams/:id | Teams |
| PUT/DELETE | /api/v1/teams/:id/members/:userId | Add, change role, remove |
| GET/POST/DELETE | /api/v1/invites | Invite links (admins, leads) |
| GET | /api/v1/auth/invites/:token | Public invite preview |
| PUT | /api/v1/dominoes/:id/assignees | Set who works on it |
| POST | /api/v1/dominoes/:id/claim | Take an unowned domino |
| GET | /api/v1/dominoes/:id/suggest-assignees | Ranked candidates with reasons |
| GET | /api/v1/insights/workload | Overload and concentration warnings |
| GET | /api/v1/forecasts | Every plan: P50, P90, chance on time, what sets the date, accuracy |
| GET | /api/v1/forecasts/:id | One plan: distribution, critical path, per-item dates |
| GET | /api/v1/calibration | Per-person estimate bias |
| POST | /api/v1/replan/:id, /replan/:id/apply | Measured options; apply one (owner or lead) |

## Roadmap

1. **MVP personal** ✓ → 2. **AI core** ✓ (decomposer, stall/drift/overdue alerts; BullMQ workers once Redis is in place) → 3. **Teams** ✓ (roles, invites, assignment, workload, Expo app) → 4. **Prediction** ✓ (Monte Carlo, calibration, critical path, auto-replan) → 5. **Scale**.

Current simplifications: JWT access tokens last 7 days (no refresh rotation yet); scores are computed on request and the risk scan runs in-process instead of in Redis/BullMQ workers.
