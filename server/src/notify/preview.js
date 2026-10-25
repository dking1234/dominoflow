// Write every DominoFlow email as an HTML file you can open in a browser: npm run email:preview
import fs from 'node:fs';
import path from 'node:path';
import { render } from './template.js';
import { inviteMail, resetMail, welcomeMail, appUrl } from './mail.js';

const out = path.resolve(process.cwd(), 'email-preview');
fs.mkdirSync(out, { recursive: true });
const url = appUrl();
const samples = {
  welcome: welcomeMail({ name: 'Neema Mushi' }),
  invite: inviteMail({ inviter: 'Juma Ali', org: 'Kilimo Co', team: 'Field ops', role: 'member', link: `${url}/?invite=sample`, expiresAt: Date.now() + 14 * 864e5 }),
  'password-reset': resetMail({ name: 'Neema Mushi', link: `${url}/?reset=sample` }),
  notification: render({
    title: 'Neema assigned you "Pay supplier invoices"',
    greeting: 'Hi Juma,',
    intro: 'In Kilimo Co:',
    items: [{ title: 'Pay supplier invoices', body: 'Due Friday. Two steps left: check totals, send payment.', meta: 'Kilimo Co', url: `${url}/#/d/sample` }],
    cta: { label: 'Open the task', url: `${url}/#/d/sample` },
  }),
  digest: render({
    title: 'Your day in DominoFlow',
    greeting: 'Good morning Juma,',
    intro: 'Here is what is on your plate today.',
    sections: [
      { heading: "Today's picks (2)", items: [{ title: 'Call the transporter', meta: 'Kilimo Co', url }, { title: 'Draft the March report ✓', meta: 'Kilimo Co', url }] },
      { heading: 'Overdue (1)', items: [{ title: 'Renew the warehouse lease', meta: 'Kilimo Co', url, tag: 'late' }] },
    ],
    cta: { label: 'Plan my day', url },
    footer: 'Turn this digest off in DominoFlow → your profile → Notifications.',
  }),
};
for (const [name, mail] of Object.entries(samples)) fs.writeFileSync(path.join(out, `${name}.html`), mail.html);
console.log(`Wrote ${Object.keys(samples).length} emails to ${out}. Open them in a browser.`);
