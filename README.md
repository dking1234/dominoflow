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
- **Providers** — set `AI_PROVIDER` in `server/.env` to `anthropic`, `openai`, `ollama` (local, no key, data stays on your computer), or a free OpenAI-compatible service: `openrouter`, `nvidia` (NVIDIA NIM) or `groq`. Any other OpenAI-compatible endpoint works with `AI_PROVIDER=compatible` and `AI_BASE_URL`. `npm run doctor` lists the Ollama models you have. With `none` (default) a built-in template turns your context lines into tasks, so the planner always works.
- **Risk scanner** — every `RISK_SCAN_MINUTES` (default 10) the server flags **stalled** dominoes (quiet for 2× their usual rhythm), **drifting** ones (time logged > 1.5× estimate) and **overdue** ones, each with the dominoes it holds up. Logging work or a fall clears them. See the Risks tab or `GET /api/v1/risks`.

```bash
# server/.env examples
AI_PROVIDER=ollama          # uses http://localhost:11434, model llama3.1 (override with AI_MODEL)
AI_PROVIDER=anthropic       # needs AI_API_KEY
AI_PROVIDER=openai          # needs AI_API_KEY
AI_PROVIDER=openrouter      # free key at openrouter.ai; AI_MODEL e.g. openrouter/free or a model ending in :free
AI_PROVIDER=nvidia          # free key at build.nvidia.com (about 40 requests/min); AI_MODEL e.g. meta/llama-3.3-70b-instruct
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

## Phase 5: Notifications and background jobs

- **Background jobs** — reminders, habit renewal, risk scans, forecast snapshots, the morning digest and every outgoing message run as jobs. With `REDIS_URL` set they go on a BullMQ queue (survive restarts, retry 5× with backoff, one copy across processes); without it they run in-process as before. `npm run worker -w server` runs a dedicated worker (then start the API with `RUN_WORKER=false`).
- **Channels** — every notification stays in the in-app inbox and can also go by **email** (SMTP; `SMTP_HOST=console` prints them), **browser push** (VAPID keys; https or localhost), **phone push** (Expo; development build) and **WhatsApp** (Meta Cloud API; see `server/WHATSAPP.md`).
- **Settings** — profile → Notifications (or Inbox → Notification settings): event × channel switches, browser on/off, WhatsApp number confirmed with a 6-digit code, quiet hours (default 21:00–07:00; reminders and risks still go through), morning digest (07:30), test buttons, and an admin delivery log.
- **New events** — being assigned, and new overdue / high-risk alerts on your tasks. Email and WhatsApp bundle what arrives within 90 seconds; WhatsApp is capped at 10 a person a day.
- `npm run doctor` checks Redis, SMTP, VAPID (prints a key pair when missing) and the WhatsApp token.

## Phase 6: Domino Brain (workspace memory)

- **What it remembers** — every task (description, owner, steps, file names), its history (started, blocked, sign-off rejected with the reason, risk alerts), comments, work notes on executions, and attached files: text (`.txt .md .csv .json` …), PDF and Word `.docx` (read once when uploaded; scanned PDFs without text are skipped). Archived tasks and deleted comments are forgotten.
- **How it searches** — hybrid: Postgres full-text (always on, works in English and Swahili) plus embeddings when a model is set (`nomic-embed-text` on Ollama by default when `AI_PROVIDER=ollama`), merged with reciprocal-rank fusion. Vectors are stored in Postgres; no extension needed.
- **In the assistant** — each question pulls the most relevant pieces into the model's prompt; answers cite them as **[1] [2]** and show source cards that open the task. Without a model, "why / what did we decide / what happened" questions answer straight from memory.
- **Freshness** — the memory refreshes right before each question when anything changed, and a background job (`brain-sync`, every 2 min) embeds the rest. `GET /brain/status`, `GET /brain/search?q=`, `POST /brain/sync` (admins and leads).

## Phase 6b: Chief of staff (agent)

- **What it watches** (every hour, and on **Check now**): overdue work, tasks gone quiet or stalled, tasks blocked for days, sign-offs left waiting, tasks due soon that nobody owns, and people over capacity.
- **What it proposes** — one suggestion per task, the most useful kind: **nudge** the person (with a drafted message), **move** work from an overloaded person to the best-fit person with room, **reschedule** a deadline that no longer matches the work left, **chase a sign-off**, **ask for help** on a blocked task, or **assign** an unowned task. Each card shows why, plus people's own words from Domino Brain (comments, notes) as evidence.
- **Nothing happens without approval.** Admins and leads approve (optionally editing the message, person or date) or dismiss (quiet for a week). Suggestions that are no longer true expire on the next check; still-true ones update their facts.
- **With an AI model** it writes the briefing and warmer, specific messages; without one it uses the rules' text. Urgent new suggestions notify leads (in-app, push, email per settings); nudges reach people as "Nudges from your lead".
- API: `GET /agent`, `POST /agent/run`, `POST /agent/proposals/:id/apply` (`message`, `dueAt`, `userId` optional), `POST /agent/proposals/:id/dismiss`.

## Forecast odds (Monte Carlo)

- Every open task, project and plan gets odds from 1,000 simulated runs of everyone's queues, dependencies and pace: **50% / 80% / 95% by** a date, plus the **chance of making the deadline** and what sets the date (often a person's queue). Shown in the task viewer, the Forecasts view, and the chat.
- **Pace is learned** per person: from logged minutes when people log them, otherwise from when their tasks started and finished (their weekly hours, shared across the tasks they had going at once) against the estimate. 3+ finished tasks are needed; tasks clicked done within minutes are ignored.
- Chat: *when will Website launch finish?*, *chances it's done by Friday?*, *are we on track?* (every plan).

## Company report: time, data health, training data

- **All time** period (from the first task ever created), next to the usual presets.
- **Time to complete**: for every task finished in the period, waiting (created → started), doing (started → finished), estimate, logged minutes, actual vs estimate, time per step and on-time, with medians per person. Tasks started and finished in the same few minutes are marked "not measurable".
- **Data health** (score /100): estimates, real start/finish times, minutes logged, deadlines, owners, named steps, descriptions, work notes, skills — each with why it matters and how to get more.
- **Training data and data health** moved to System settings → AI training data (super admins only, `GET /system/training/:orgId/:kind`). The report is called **Personal report** in a personal workspace and **Team report** in a team workspace.

## Team testing: one server, desktop app, real email

**1. Run one server for everyone** (on the computer that has PostgreSQL, Redis and Ollama):

```bash
npm run serve               # builds the web app, runs migrations, starts on :4000
```

It prints the team address, e.g. `http://192.168.1.20:4000`. Anyone on the same Wi-Fi/VPN can open it in a browser. Put it in `server/.env` as `APP_URL=` so email links point there. Windows asks once to let Node.js through the firewall: allow **private networks**.

**Testers outside your network (ngrok)**: install ngrok, run `ngrok config add-authtoken <your token>` once, claim your free static domain in the ngrok dashboard (Domains), then keep this running next to `npm run serve`:

```bash
ngrok http 4000 --url=https://your-name.ngrok-free.app
```

Or put `NGROK_DOMAIN=your-name.ngrok-free.app` in `server/.env` and run **`npm run share`** (builds, migrates, starts the server and the tunnel in one terminal), or `npm run tunnel` next to a running server.

Set `APP_URL=https://your-name.ngrok-free.app` in `server/.env` (email links) and give testers that address. The desktop app skips ngrok's warning page; in a browser people click "Visit Site" once. The app is then on the internet: set a long random `JWT_SECRET`, and anyone with the address can create an account.

**2. Start clean** (deletes every account, task, chat, file and queued job; tables stay):

```bash
# stop the server first
npm run db:wipe -- --yes
```

Or create a file `server/WIPE-ALL-DATA-ON-START` containing `yes, delete everything`: the next server start deletes all data once and removes the file.

Then start the server and create the first account (with a team workspace name): you are its admin. Invite the team from Team → Invite people.

**3. Real email**: set `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM` in `server/.env` (Gmail: turn on 2-step verification and create an app password). `npm run doctor` checks the login. With email on:
- invites are emailed (with "Email again" and "Copy link" in the list),
- "Forgot password?" sends a one-time reset link (1 hour),
- new accounts get a welcome email;
- sign-in codes (OTP): each person can turn them on in Profile → Password & security; `REQUIRE_LOGIN_OTP=true` makes them required for everyone. Changing a password there emails a confirmation; notifications and the daily digest use the same branded HTML layout (light and dark mode).

Preview every email: `npm run email:preview -w server`, then open `server/email-preview/*.html`.

**4. Desktop app (Electron)** in `desktop/`. Build the installer on Windows (not inside WSL):

```bash
cd desktop
npm install
npm start                   # try it
npm run dist:win            # dist/DominoFlow-…-nsis.exe (installer) and …-portable.exe
```

**Pushing desktop updates**: bump `version` in `desktop/package.json`, then `npm run dist:portable` and `npm run release -- --notes "What changed"` (add `--required` to force it). That puts the .exe and `latest.json` in `server/desktop-releases/`; every desktop app (0.2+) offers the update on start and every 4 hours (Help → Check for updates…), downloads it, checks its SHA-256 and restarts. Testers on 0.1 see a one-time download banner. Web changes need no desktop release: the app loads the latest web app from the server.

On first launch it asks for the server address (it checks `/health` and that the web app is built). To skip that for your team, put the address in `desktop/server.json` before building. File → Change server… switches later. The app gives native notifications (click opens the task), an unread dot on the taskbar icon, remembers its window, and opens outside links in the browser. **Mac**: `npm run dist:mac-zip` (works from Windows/Linux too) builds `DominoFlow-<version>-mac-arm64.zip` and `-mac-x64.zip`; `npm run release` publishes them with the Windows build, and Mac apps update themselves the same way. The Mac build is not notarized: testers follow `desktop/MAC-INSTALL.txt` once (two Terminal lines). A signed .dmg needs a Mac and an Apple Developer account (`npm run dist:mac`).

## Work features (owner, guests, rules, goals, templates, recap, sign-in)

No paid plans: everything here is on for every workspace.

- **Workspace owner**: the creator owns a team workspace. Settings → Workspace → General can transfer it or delete it (type the name to confirm). The owner can't be removed or demoted.
- **Guests**: invite with role *guest* and tick the plans they may see. Guests see only those plans, work only on tasks given to them, and never see AI, reports or the team list. Turn off or limit by email domain in System → Sign-up & sign-in.
- **Rules** (Settings → Workspace → Rules): when a task is created / started / done / blocked / ready / needs sign-off → assign, set priority, due date or stage, notify, comment or add a task. Rules don't trigger other rules.
- **Fields & stages**: up to 20 custom fields (text, number, choice, date, person, yes/no) and up to 8 stages before Done.
- **Goals & portfolio** (flag icon): goals measured by their plans, with the chance of making the date; every plan's health on one page.
- **Templates and plan docs**: New domino → From a template (4 built in, or ⋮ → Save as template on any plan). Each plan has a Doc tab (Markdown, checklists).
- **Recap and meeting notes**: Today shows the last day or week (written by the AI when one is set up, plain rules otherwise). "Meeting notes → tasks" turns pasted notes into tasks with owners and dates you check first. The morning email lists what was finished.
- **Sign in with Google / Microsoft**: add `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` and/or `MICROSOFT_CLIENT_ID`/`MICROSOFT_CLIENT_SECRET` (optional `MICROSOFT_TENANT`) to `server/.env`. Register `<APP_URL>/api/v1/auth/oauth/google/callback` (or `/microsoft/callback`). System → Email & AI shows the exact URLs. The desktop app signs in through the normal browser. Microsoft work accounts must be connected once from Settings → Password & security unless Microsoft marks the email as verified.
- **Admin roles** (System → Users → Manage → Admin roles): *User manager*, *Settings admin* and *Auditor* each open one part of System settings without being super admin. They can't act on super admins; everything is in the audit log.

## Roles and settings

| Role | Scope | Settings they see |
|---|---|---|
| Super admin | Whole server (`SUPER_ADMIN_EMAILS` in `server/.env`, or promoted in the app) | My account, Workspace, **System**: overview, users, workspaces (open any, audited), sign-up & sign-in, server & maintenance, email & AI, AI training data, desktop app, audit log |
| Admin | One team workspace | My account, Workspace (name, people, roles, invites, teams) |
| Lead / Member / Viewer | Their work in a workspace | My account (profile, password & security, sign-in codes, sign-in activity, notifications) |

System settings: **Sign-up & sign-in** (who can sign up, email confirmation with a 6-digit code, allowed email domains, default time zone, sign-in codes for nobody/admins/everyone, password length, lockout, session length), **Server & maintenance** (public address, maintenance mode and message, announcement bar, upload limit, history retention), **AI training data** (data health and JSONL exports, super admins only). They apply at once and override `.env`; secrets (email password, keys, database) stay in `.env` and are never shown.

## My account (everyone)

- **Profile**: name and photo, sign-in email (change it with a code sent to the new address; the old one is told), phone, time zone, working hours and days.
- **Password & security**: security checkup (score and what to fix), change password, sign-in codes, **backup codes** (10 one-time codes, shown once), **trusted devices** (skip the code for 30 days), **where you're signed in** (sign out one device or all others), recent activity. A sign-in from a new device emails an alert.
- **Your information**: download everything DominoFlow holds about you (one JSON file).
- **Deactivate or delete**: deactivate (signed out, no notifications, sign in to return) or delete (30-day wait, signing in cancels; personal data removed, team work kept as "Former member"; sole admins hand over first).

## Security

- Sign-in: 8 wrong passwords lock an account for 15 minutes; sign-in, reset and code requests are rate limited per address (this computer itself is not). Unknown emails take as long as real ones.
- Sessions: changing or resetting a password, or **Sign out other devices** (Profile → Password & security), ends every other session at once, including live connections.
- Passwords: 8+ characters, common ones and ones containing your email name are refused.
- Sign-in codes by email (OTP), per person or `REQUIRE_LOGIN_OTP=true` for everyone.
- `REGISTRATION=invite`: only invited emails can create accounts.
- Each person sees their recent sign-in activity (device, address, time); failures are highlighted.
- Browser protection headers (CSP, no framing, no sniffing, HSTS over https); `/health?deep=1` details only from this computer.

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

## Check connections

```bash
npm run doctor              # database, migrations, API, realtime, web proxy, AI provider, LAN address for the phone
```

Each failing check prints the fix. `GET /health` reports the database and live-client count; `GET /health?deep=1` also probes the AI provider (Ollama: whether the model is pulled).

## Test accounts

`npm run db:seed:test` creates people for trying every role by hand (password for all: `Test1234!`); add `-- --reset` to recreate them from scratch.

| Email | Role |
| --- | --- |
| admin@test.dominoflow.local | admin of the *Acme Test* team workspace |
| lead@test.dominoflow.local | lead (and lead of the *Field* team) |
| juma@test.dominoflow.local, neema@test.dominoflow.local | members |
| viewer@test.dominoflow.local | viewer (read only) |
| solo@test.dominoflow.local | personal workspace only, with habits and a Today plan |

It also prints an invite link for newbie@test.dominoflow.local to test signing up from an invite.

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

## Workspaces: personal and team

- **Personal workspace** — every account has one, private to you. It opens on **Today**; teams, invites and assignment are hidden there.
- **Team workspaces** — create any number from the workspace menu (or name one at sign-up) and invite people. Roles (admin, lead, member, viewer) are per workspace, so you can be an admin in one and a viewer in another.
- **Switching** — the menu at the top of the sidebar. Your next sign-in opens the workspace you used last.
- **Invites for existing accounts** — open the link while signed in (or sign in from it) and accept.
- **Move a plan** — focus a top-level plan and use *Move to…*. Everything under it moves; links to plans that stay behind are cut, and people who aren't in the new workspace are unassigned.
- **Leaving / removing** — leave from the workspace menu; admins can remove people. Access ends at once (every request re-checks membership).

## Personal productivity

- **Today** — pick up to three dominoes to knock down today; suggestions come from *Push next*, and unfinished picks from earlier in the week are offered again.
- **Focus mode** — one domino, a 15/25/50-minute timer, *Mark done*. Focus time feeds the weekly review.
- **Habits** — set *Repeats* (every day, weekdays, every week) on a domino without sub-dominoes. After it falls it stands back up at the start of the next day/week in your time zone, keeps its points, and builds a streak.
- **Reminders** — *Repeat & remind…* on a card (or *Remind me* when creating). Due reminders go to the assignees (else the owner) as an in-app notification, and as a browser notification when the tab is in the background. Habit reminders repeat.
- **Weekly review** — what fell, what slipped, points, on-time rate, focus time, how many of today's picks you kept, habit progress, and three questions to close the week.

## Team collaboration

- **Domino details** — click a card's title (or the comment count) to open its page: description, people, sign-off, files and an activity timeline that mixes comments with the domino's history.
- **Comments and @mentions** — type `@` to pick someone; they get a notification. Everyone following the domino (owner, assignees, earlier commenters) is told about new comments. Authors can edit or delete their comments; admins can delete any. Viewers can read but not comment.
- **Files** — drag files onto the details page, use *Upload*, paste an image into a comment, or attach files to a comment. Up to 10 MB each (`UPLOAD_MAX_MB`), stored on the server in `server/uploads` (`UPLOAD_DIR`). Images and PDFs open in the browser; everything else downloads.
- **Sign-off** — turn on *Require sign-off* for a domino. When the last execution is logged it waits in *In Review* instead of falling, and the workspace's admins/leads (and the team's leads) are notified. *Sign off* makes it fall and gives the points to whoever did the work; *Send back…* undoes the last execution and leaves the reason as a note. Nobody signs off their own work unless they're the only one who could.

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
| GET/PATCH | /api/v1/auth/me | Signed-in user, workspaces; change name or time zone |
| GET/DELETE | /api/v1/assistant | The assistant conversation (and whether it uses an AI model or built-in rules); clear it |
| POST | /api/v1/assistant/chat | Ask the assistant (`{ message }`); replies may carry task links and proposed actions to confirm |
| PATCH | /api/v1/assistant/messages/:id/actions/:i | Record a proposed action as `done` or `dismissed` |
| GET | /api/v1/reports/company | Company (or `teamId`) report for a period (`preset=this-week\|last-week\|last-30\|this-month\|last-month\|this-quarter\|last-90\|custom` with `from`/`to`): delivery vs the previous period, trend, plans with forecasts and critical path, risks, people, teams, quality, deadlines, findings. Admins and leads |
| POST | /api/v1/reports/company/narrative | Executive summary of that report written by the AI model (falls back to the computed findings) |
| GET | /api/v1/metrics | Dashboard numbers: counts, 28-day falls/executions/new work, this week vs last, cycle time, due soon (`scope=all\|mine`, `rootId`) |
| PUT/DELETE | /api/v1/me/avatar | Set your profile photo (raw PNG/JPEG/WebP/GIF body, ≤2 MB) or remove it |
| GET | /api/v1/avatars/:key | A profile photo (public, cached; the key changes when the photo does) |
| POST | /api/v1/auth/invites/:token/accept | Join a workspace with an existing account |
| GET/POST | /api/v1/workspaces | Your workspaces; create a team workspace |
| POST | /api/v1/workspaces/:id/switch, /leave | Open (new token) or leave a workspace |
| PATCH | /api/v1/workspaces/:id | Rename |
| DELETE | /api/v1/users/:id | Remove someone from this workspace (admins) or leave |
| POST | /api/v1/dominoes/:id/move | Move a plan to another workspace |
| GET/PUT | /api/v1/today | Today's picks, carry-over, suggestions, habits |
| GET | /api/v1/habits | Habits with streaks and recent history |
| POST | /api/v1/focus-sessions | Log a focus block |
| GET/PUT | /api/v1/review | Weekly review (?week=any date in it); save the reflection |
| GET | /api/v1/notifications | Reminders inbox |
| POST | /api/v1/notifications/read | Mark some or all read |
| GET | /api/v1/dominoes/:id/detail | One domino with timeline (comments + history), files and what you can do |
| POST | /api/v1/dominoes/:id/comments | Comment (with mentions and attachment ids) |
| PATCH/DELETE | /api/v1/comments/:id | Edit (author) or delete (author, admin) |
| POST | /api/v1/dominoes/:id/attachments | Upload a file (raw body; `x-filename`, `x-content-type` headers) |
| GET/DELETE | /api/v1/attachments/:id | Download; remove (uploader, lead, admin) |
| PUT | /api/v1/dominoes/:id/requires-approval | Turn sign-off on or off |
| POST | /api/v1/dominoes/:id/approve, /reject | Sign off (it falls) or send back with a reason |

## Roadmap

1. **MVP personal** ✓ → 2. **AI core** ✓ (decomposer, stall/drift/overdue alerts; BullMQ workers once Redis is in place) → 3. **Teams** ✓ (roles, invites, assignment, workload, Expo app) → 4. **Prediction** ✓ (Monte Carlo, calibration, critical path, auto-replan) → **Personal + team workspaces** ✓ (workspaces, Today, focus, habits, reminders, weekly review) → **Team collaboration** ✓ (comments, @mentions, files, sign-off, activity) → 5. **Scale** (in progress: background jobs and notifications ✓; next: Google sign-in, Qwen3 fine-tuning).

Current simplifications: JWT access tokens last 7 days (no refresh rotation yet); scores are computed on request and the risk scan, habit renewal and reminders run in-process instead of in Redis/BullMQ workers. Reminders are in-app and browser notifications only (no email or mobile push yet).
