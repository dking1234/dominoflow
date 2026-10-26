// Account emails (invites, password reset, welcome) built on the shared layout.
import { render } from './template.js';
import { emailReady, sendEmail } from './channels/email.js';
import { appUrl } from './dispatch.js';

export { appUrl };
export const inviteLink = (token) => `${appUrl()}/?invite=${token}`;
export const resetLink = (token) => `${appUrl()}/?reset=${token}`;

/** Send if email is set up; never throws (the caller still has the link to copy). */
async function trySend(to, subject, mail) {
  if (!emailReady()) return { emailed: false, reason: 'email is not set up on the server' };
  try {
    await sendEmail({ to, subject, ...mail });
    return { emailed: true };
  } catch (err) {
    console.error(`email to ${to} failed: ${err.message}`);
    return { emailed: false, reason: 'the email could not be sent; copy the link instead' };
  }
}

export function inviteMail({ inviter, org, team, role, link, expiresAt }) {
  return render({
    preheader: `${inviter} invited you to ${org} on DominoFlow`,
    title: `Join ${org} on DominoFlow`,
    greeting: 'Hi,',
    intro: `${inviter} invited you to work with them in ${org}${team ? ` (team ${team})` : ''} as ${role === 'admin' ? 'an admin' : `a ${role}`}. DominoFlow turns plans into small tasks that fall one after another, so everyone sees what to do next.`,
    cta: { label: 'Accept the invite', url: link },
    note: `The link works until ${new Date(expiresAt).toUTCString().slice(0, 16)}. Use this email address when you sign up. If you weren't expecting this, you can ignore it.`,
    footer: 'You got this email because someone invited this address to DominoFlow.',
  });
}

export function resetMail({ name, link }) {
  return render({
    preheader: 'Reset your DominoFlow password',
    title: 'Reset your password',
    greeting: `Hi ${name.split(' ')[0]},`,
    intro: 'Someone (hopefully you) asked to reset the password for this DominoFlow account. Choose a new one with the button below.',
    cta: { label: 'Choose a new password', url: link },
    note: "The link works for one hour and only once. If you didn't ask for this, ignore this email; your password stays the same.",
    footer: 'You got this email because a password reset was requested for this address.',
  });
}

export function welcomeMail({ name }) {
  return render({
    preheader: 'Your DominoFlow account is ready',
    title: 'Welcome to DominoFlow',
    greeting: `Hi ${name.split(' ')[0]},`,
    intro: 'Your account is ready. Three things to try first:',
    items: [
      { title: 'Pick up to three for today', body: 'Open Today and choose the dominoes that matter most.' },
      { title: 'Ask the assistant', body: 'Type "plan a product launch" or "what should I do next?" in Chat.' },
      { title: 'Turn on notifications', body: 'Your profile → Notifications decides what reaches your email.' },
    ],
    cta: { label: 'Open DominoFlow', url: appUrl() },
    footer: 'You got this email because you created a DominoFlow account.',
  });
}

export function otpMail({ name, code, purpose }) {
  return render({
    preheader: `Your DominoFlow code is ${code}`,
    title: purpose === 'enable' ? 'Confirm sign-in codes' : purpose === 'verify' ? 'Confirm your email' : 'Your sign-in code',
    greeting: `Hi ${name.split(' ')[0]},`,
    intro:
      purpose === 'enable'
        ? 'Enter this code in DominoFlow to turn on sign-in codes for your account:'
        : purpose === 'verify'
          ? 'Welcome to DominoFlow. Enter this code to confirm this is your email and finish creating your account:'
          : 'Enter this code in DominoFlow to finish signing in:',
    items: [{ title: code.split('').join(' '), meta: 'Works for 10 minutes, once.' }],
    note: "If you didn't try to sign in, someone may know your password: change it in DominoFlow → your profile → Password.",
    footer: 'You got this email because sign-in codes protect this DominoFlow account.',
  });
}

export function passwordChangedMail({ name, when }) {
  return render({
    preheader: 'Your DominoFlow password was changed',
    title: 'Your password was changed',
    greeting: `Hi ${name.split(' ')[0]},`,
    intro: `The password for your DominoFlow account was changed on ${when}.`,
    note: "If this wasn't you, reset your password now with \"Forgot password?\" on the sign-in page, and tell your admin.",
    cta: { label: 'Open DominoFlow', url: appUrl() },
    footer: 'You got this security email because your account password changed.',
  });
}

export const sendOtp = (to, opts) => trySend(to, `${opts.code} is your DominoFlow code`, otpMail(opts));
export const sendPasswordChanged = (to, opts) => trySend(to, 'Your DominoFlow password was changed', passwordChangedMail(opts));
export { emailReady };
export const sendInvite = (to, opts) => trySend(to, `${opts.inviter} invited you to ${opts.org} on DominoFlow`, inviteMail(opts));
export const sendReset = (to, opts) => trySend(to, 'Reset your DominoFlow password', resetMail(opts));
export const sendWelcome = (to, opts) => trySend(to, 'Welcome to DominoFlow', welcomeMail(opts));
