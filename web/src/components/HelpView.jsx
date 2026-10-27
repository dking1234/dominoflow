import { useMemo, useState } from 'react';
import { Search } from './Icons.jsx';

// Help: questions and answers on how to use DominoFlow. Searchable, filtered by who you are,
// with a "Take me there" button where it helps.
// g: true = guests see it too. w: who needs it ('team' | 'lead' | 'admin' | 'super'); none = everyone.

const QA = [
  // ---------------- getting started
  { c: 'Getting started', q: 'What is DominoFlow?', a: 'A planner where work is a chain of dominoes. Each task is a domino; when it falls (is done), the dominoes waiting on it become ready. DominoFlow tells you which domino to push next: the one that knocks down the most.', g: true },
  { c: 'Getting started', q: 'What do standing, tipping, locked, blocked and fallen mean?', a: 'Standing = not started. Tipping = in progress. Locked = waiting for another domino to fall first. Blocked = stuck, someone needs to help. Fallen = done.', g: true },
  { c: 'Getting started', q: 'Personal or team workspace: which do I use?', a: 'Everyone gets a private personal workspace for their own work and habits. A team workspace is shared with the people you invite. Switch between them with the workspace name at the top left.' },
  { c: 'Getting started', q: 'Where do I start each day?', a: 'Open Today. It shows a short recap of what changed, your picks for the day (up to 3), what is due and what to do next. Press "Add to Today" on any task to pick it.', go: 'today' },
  { c: 'Getting started', q: 'How do I switch between board and list?', a: 'Use the two icons at the top of the left rail: columns for the board, lines for the list.', go: 'board' },
  { c: 'Getting started', q: 'Can I ask questions instead of searching here?', a: 'Yes. Open the Assistant (chat icon) and ask in plain words, for example "what is late this week?" or "who is overloaded?".' },

  // ---------------- plans & tasks
  { c: 'Plans and tasks', q: 'How do I create a plan or a task?', a: 'Press the gold + button (bottom right) → Blank. Leave "inside" empty for a new plan, or pick a plan to put the task in. Set the priority, due date, team and how many executions (steps) it needs.' },
  { c: 'Plans and tasks', q: 'How do I start from a template?', a: 'Press + → "From a template". Pick a built-in one (product launch, event, onboarding, field work) or one your team saved, give it a name and a start day. All tasks, links and due dates are created for you.' },
  { c: 'Plans and tasks', q: 'How do I save a plan as a template?', a: 'Open the plan → ⋮ menu → "Save as template…". Your team can then use it from + → From a template.' },
  { c: 'Plans and tasks', q: 'Can the AI make the plan for me?', a: 'Yes. Press the lightning icon (Plan with AI), describe the goal, and it drafts the plan with tasks and links. You review and edit the draft before anything is created.' },
  { c: 'Plans and tasks', q: 'How do I add tasks inside a plan?', a: 'Open the plan → ⋮ → "Add inside…", or press + and choose the plan in the "inside" field.' },
  { c: 'Plans and tasks', q: 'How do I mark work as done?', a: 'Open the task and press Start, then record each execution (a step of work) in the Executions tab. When all executions are done the domino falls.', g: true },
  { c: 'Plans and tasks', q: 'What happens when a domino falls?', a: 'Everything linked after it unlocks, and the people on those tasks are told they can start. A plan falls on its own when everything inside it has fallen.', g: true },
  { c: 'Plans and tasks', q: 'How do I link tasks so one waits for another?', a: 'Open the bell (Inbox & risks) → Chains. Choose the first and the next domino and how they link: when it falls, after a share of it (for example 50%), join (all or any must fall) or suggested order only. Then press Link.' },
  { c: 'Plans and tasks', q: 'I am stuck. How do I show that?', a: 'Open the task → ⋮ → Block. It shows as stuck on the board, in the recap and in risks. Press Unblock when it can move again.', g: true },
  { c: 'Plans and tasks', q: 'How do I set priority and due dates?', a: 'When creating, use the Priority picker (urgent, high, normal, low) and the due date. On an existing task, open it and change them in the Overview tab.' },
  { c: 'Plans and tasks', q: 'What is the Doc tab?', a: 'Every plan and task has a page for notes, specs or meeting notes, in simple Markdown: # headings, - lists, [ ] checklists, **bold**. Press Ctrl+S to save. If two people edit at once you are warned instead of overwriting.', g: true },
  { c: 'Plans and tasks', q: 'How do I make a habit or a reminder?', a: 'Open the task → ⋮ → "Repeat & remind…". Choose every day, weekdays or every week and a reminder time. Habits build a streak.' },
  { c: 'Plans and tasks', q: 'How do I focus on one task?', a: 'Open the task → ⋮ → Focus. A timer runs and the time is recorded against the task.' },
  { c: 'Plans and tasks', q: 'How do I remove a task?', a: 'Open it → ⋮ → Archive. Archived work leaves the board but stays in reports.' },

  // ---------------- meetings & recap
  { c: 'Meetings and recap', q: 'What is the recap on the Today screen?', a: 'A short summary of the last day or week: what finished, started, is stuck, overdue or due soon. Switch between Everyone and Mine. If an AI is set up on the server, press "AI recap" for a friendlier write-up; it only uses the facts shown.', go: 'today' },
  { c: 'Meetings and recap', q: 'How do I turn meeting notes into tasks?', a: 'On Today press "Meeting notes → tasks" (or ⋮ → "Meeting notes → tasks…" on a plan). Paste the notes and press Find action items. Check and fix the list, choose the plan, then Create. The notes can be kept on the plan\'s Doc tab.', go: 'today' },
  { c: 'Meetings and recap', q: 'How should I write notes so the tasks come out right?', a: 'One action per line, starting with - or [ ]. Put the name first ("John: book the venue") or before "will" ("Asha will send the list"), and the date at the end ("by Friday", "tomorrow", "next week", "3 Nov"). Decisions and discussion lines are skipped.' },
  { c: 'Meetings and recap', q: 'What is the weekly review?', a: 'Once a week, look back at wins and blockers and choose next week\'s focus. Open it from the chart-with-arrow icon.', go: 'review' },

  // ---------------- team
  { c: 'Team', q: 'How do I invite people?', a: 'Open Team (people icon) → Invites. Type their email and choose a role: admin, lead, member, viewer or guest. They get an email with a link.', go: 'team', w: 'lead' },
  { c: 'Team', q: 'What can each role do?', a: 'Admin: everything in the workspace, including settings. Lead: plans and assigns work, sets goals and rules. Member: works on tasks. Viewer: reads only. Guest: sees only the plans shared with them and works on tasks given to them.', w: 'team' },
  { c: 'Team', q: 'How do I share one plan with a client or partner?', a: 'Invite them as a guest and tick the plans they may see. They never see the rest of the workspace, AI, reports or the team list. Team → Guests shows who sees what and lets you remove access.', go: 'team', w: 'lead' },
  { c: 'Team', q: 'How do I assign a task?', a: 'Open the task → ⋮ → Assign… and pick one or more people. They get a notification.', w: 'team' },
  { c: 'Team', q: 'How do I talk about a task?', a: 'Open the task → Discussion. Comment, mention people with @name and attach files.', g: true },
  { c: 'Team', q: 'What is sign-off?', a: 'Some tasks need a lead or a peer to check them before they count as done. The person finishing asks for sign-off; the checker approves or sends it back.', w: 'team' },
  { c: 'Team', q: 'What is the Chief of staff?', a: 'The compass icon. It looks across the workspace and suggests what to do: unblock someone, move work off an overloaded person, chase late tasks. You approve each suggestion.', go: 'agent', w: 'team' },

  // ---------------- goals, forecasts, reports
  { c: 'Goals and reports', q: 'How do goals work?', a: 'Open Goals & portfolio (flag icon) → New goal. Give it a target date and link the plans that deliver it. Progress and the chance of making the date come from those plans.', go: 'goals', w: 'lead' },
  { c: 'Goals and reports', q: 'How do I see the health of all plans?', a: 'Goals & portfolio → Portfolio: every plan with progress, likely finish, deadline, risks and owner, worst first.', go: 'goals' },
  { c: 'Goals and reports', q: 'How are finish dates forecast?', a: 'DominoFlow simulates the remaining work many times using how fast each person really works. "Likely" is the middle result, "latest" the safe one, and "on time" is the chance of beating the deadline.', go: 'forecasts' },
  { c: 'Goals and reports', q: 'Where are reports?', a: 'The bar-chart icon: Personal report in your personal workspace, Team report in a team workspace. Time spent, finished work, on-time rate and more.', go: 'reports' },

  // ---------------- workspace settings
  { c: 'Workspace settings', q: 'How do I add custom fields like Region or Cost?', a: 'Settings → Workspace → Fields & stages. Add up to 20 fields (text, number, choice, date, person, yes/no). They show on every task\'s Overview.', go: 'settings', w: 'admin' },
  { c: 'Workspace settings', q: 'How do I set stages like Design → Review → QA?', a: 'Settings → Workspace → Fields & stages → Stages. Type them in order, separated by commas. "Done" is added for you when a task falls.', go: 'settings', w: 'admin' },
  { c: 'Workspace settings', q: 'How do I automate repeated steps?', a: 'Settings → Workspace → Rules. Pick when (a task is created, started, done, blocked, ready or needs sign-off) and what to do (assign, set priority, set due date, move to a stage, notify, comment, add a follow-up task). Example: when a field visit is done → add task "Write visit report".', go: 'settings', w: 'lead' },
  { c: 'Workspace settings', q: 'How do I hand the workspace to someone else?', a: 'Settings → Workspace → General → Ownership → Transfer. Only the owner can transfer or delete a workspace.', go: 'settings', w: 'admin' },

  // ---------------- account & security
  { c: 'Account and security', q: 'How do I change my password?', a: 'Settings → Password & security → Change password. Your other devices are signed out.', go: 'settings', g: true },
  { c: 'Account and security', q: 'What are sign-in codes?', a: 'After your password, a 6-digit code is emailed to you. Turn it on in Settings → Password & security. Tick "trust this device" to skip codes there for 30 days, and save your backup codes in case email is down.', go: 'settings', g: true },
  { c: 'Account and security', q: 'Can I sign in with Google or Microsoft?', a: 'If your server has it turned on, the sign-in screen shows "Continue with Google / Microsoft". For an existing account, connect it in Settings → Password & security → Connected accounts. In the desktop app it opens your normal browser; finish there and the app continues by itself.', g: true },
  { c: 'Account and security', q: 'I forgot my password.', a: 'On the sign-in screen press "Forgot password?" and follow the link in the email (it works for one hour).', g: true },
  { c: 'Account and security', q: 'How do I sign out a lost phone or laptop?', a: 'Settings → Password & security → Devices: sign out that device, or use "Sign out everywhere".', go: 'settings', g: true },
  { c: 'Account and security', q: 'How do I download or delete my data?', a: 'Settings → Your information to download everything. Settings → Deactivate or delete to pause or remove your account; deletion waits, and signing in again cancels it.', go: 'settings', g: true },
  { c: 'Account and security', q: 'How do I choose which notifications I get?', a: 'Settings → Notifications: push, email (including the morning digest) and WhatsApp, for each kind of event.', go: 'settings', g: true },

  // ---------------- desktop
  { c: 'Desktop app', q: 'How do I install the desktop app?', a: 'Ask your admin for the Windows or Mac file. On first start, enter the server address they give you. The app updates itself.', g: true },
  { c: 'Desktop app', q: 'The app says it cannot reach the server.', a: 'The server may be stopped or your internet down. Check with your admin; the app reconnects when the server is back. You can change the address from the app menu.', g: true },

  // ---------------- system admins
  { c: 'For system admins', q: 'What can a super admin do?', a: 'Settings → System: manage every user and workspace, sign-up and sign-in rules, server and maintenance mode, email and AI checks, the desktop app version and the audit log.', go: 'settings', w: 'super' },
  { c: 'For system admins', q: 'How do I let someone help run the system without full access?', a: 'System → Users → Manage → Admin roles. User manager handles accounts, Settings admin handles sign-up, sign-in and server settings, Auditor reads the audit log. None of them can act on a super admin.', go: 'settings', w: 'super' },
  { c: 'For system admins', q: 'How do I turn on Google or Microsoft sign-in?', a: 'Add the client id and secret to server/.env (GOOGLE_… or MICROSOFT_…), restart the server, and register the redirect URL shown in System → Email & AI with the provider.', go: 'settings', w: 'super' },
];

const LEVEL = { team: 1, lead: 2, admin: 3 };

export default function HelpView({ user, personal, onGo }) {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(null);
  const [cat, setCat] = useState('All');
  const guest = user.role === 'guest';
  const mine = useMemo(() => {
    // In your personal workspace you run everything yourself, but team-only answers don't apply.
    const level = personal ? 3 : user.role === 'admin' ? 3 : user.role === 'lead' ? 2 : 1;
    return QA.filter((x) => {
      if (guest) return x.g;
      if (x.w === 'super') return Boolean(user.isSuperAdmin);
      if (personal && x.w === 'team') return false;
      return !x.w || (personal && x.w !== 'team') || LEVEL[x.w] <= level;
    });
  }, [guest, personal, user.role, user.isSuperAdmin]);
  const cats = ['All', ...new Set(mine.map((x) => x.c))];
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = mine.filter((x) => (cat === 'All' || x.c === cat) && words.every((w) => `${x.q} ${x.a} ${x.c}`.toLowerCase().includes(w)));
  return (
    <div className="help-view stack">
      <div className="help-search">
        <Search size={16} />
        <input placeholder="Search help, e.g. invite, template, meeting notes" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      <div className="help-cats">
        {cats.map((c) => (
          <button key={c} className={`chip-btn ${cat === c ? 'on' : ''}`} onClick={() => setCat(c)}>
            {c}
          </button>
        ))}
      </div>
      {shown.length === 0 && <div className="empty">No answer found. Try other words{guest ? '' : ', or ask the Assistant (chat icon)'}.</div>}
      {cats
        .filter((c) => c !== 'All' && shown.some((x) => x.c === c))
        .map((c) => (
          <section key={c} className="help-sec">
            <h3>{c}</h3>
            {shown
              .filter((x) => x.c === c)
              .map((x) => {
                const isOpen = open === x.q || words.length > 0;
                return (
                  <div key={x.q} className={`help-item ${isOpen ? 'open' : ''}`}>
                    <button className="help-q" onClick={() => setOpen(open === x.q ? null : x.q)} aria-expanded={isOpen}>
                      <span>{x.q}</span>
                      <span className="help-chev">{isOpen ? '−' : '+'}</span>
                    </button>
                    {isOpen && (
                      <div className="help-a">
                        <p>{x.a}</p>
                        {x.go && !guest && (
                          <button className="link-btn small" onClick={() => onGo(x.go)}>
                            Take me there →
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
          </section>
        ))}
    </div>
  );
}
