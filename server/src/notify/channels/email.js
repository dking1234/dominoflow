// Email over SMTP (a Gmail app password, the company mail server, or any SMTP service).
import nodemailer from 'nodemailer';

let transport = null;
let key = '';

export function emailConfig() {
  return {
    host: process.env.SMTP_HOST || '',
    port: Number(process.env.SMTP_PORT || 587),
    user: process.env.SMTP_USER || '',
    pass: process.env.SMTP_PASS || '',
    from: process.env.MAIL_FROM || process.env.SMTP_USER || '',
    secure: process.env.SMTP_SECURE ? process.env.SMTP_SECURE === 'true' : Number(process.env.SMTP_PORT || 587) === 465,
  };
}
export const emailReady = () => {
  const c = emailConfig();
  return Boolean(c.host && (c.from || c.host === 'console'));
};
/** Emails "sent" in console mode (tests read these). */
export const sentToConsole = [];

function getTransport() {
  const c = emailConfig();
  const k = JSON.stringify(c);
  if (!transport || k !== key) {
    // SMTP_HOST=console: don't send, print each email (for trying things out without a mail account).
    transport = c.host === 'console' ? nodemailer.createTransport({ jsonTransport: true }) : nodemailer.createTransport({
      host: c.host,
      port: c.port,
      secure: c.secure,
      ...(c.user ? { auth: { user: c.user, pass: c.pass } } : {}),
    });
    key = k;
  }
  return transport;
}

/** Send one email; returns the provider's message id. */
/** Recent send results (no addresses), for /health?deep=1. */
export const emailStats = { sent: 0, failed: 0, lastError: null, lastErrorAt: null, lastSentAt: null };

export async function sendEmail({ to, subject, text, html, headers }) {
  const c = emailConfig();
  let info;
  try {
    info = await getTransport().sendMail({ from: c.from || 'dominoflow@localhost', to, subject, text, html, headers });
  } catch (err) {
    emailStats.failed += 1;
    emailStats.lastError = err.message;
    emailStats.lastErrorAt = new Date().toISOString();
    throw err;
  }
  emailStats.sent += 1;
  emailStats.lastSentAt = new Date().toISOString();
  if (c.host === 'console') {
    sentToConsole.push({ to, subject, text, html });
    if (process.env.EMAIL_CONSOLE_QUIET !== 'true') console.log(`\n--- email to ${to}: ${subject}\n${text}\n---`);
  }
  return info.messageId;
}

/** Check the SMTP login without sending (for the doctor). */
export async function verifyEmail() {
  if (!emailReady()) return { ok: false, error: 'SMTP_HOST / MAIL_FROM not set' };
  if (emailConfig().host === 'console') return { ok: true, note: 'console mode: emails are printed, not sent' };
  try {
    await getTransport().verify();
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}
