// WhatsApp through Meta's WhatsApp Cloud API. Messages DominoFlow starts must use templates approved in
// WhatsApp Manager (see server/WHATSAPP.md); Meta's test template `hello_world` works before yours are approved.

export function whatsappConfig() {
  return {
    token: process.env.WHATSAPP_TOKEN || '',
    phoneId: process.env.WHATSAPP_PHONE_ID || '',
    version: process.env.WHATSAPP_API_VERSION || 'v23.0',
    lang: process.env.WHATSAPP_LANG || 'en',
    notifyTemplate: process.env.WHATSAPP_TEMPLATE_NOTIFY || 'df_notification',
    verifyTemplate: process.env.WHATSAPP_TEMPLATE_VERIFY || 'df_verify',
    countryCode: (process.env.DEFAULT_COUNTRY_CODE || '255').replace(/\D/g, ''),
  };
}
export const whatsappReady = () => {
  const c = whatsappConfig();
  return Boolean(c.token && c.phoneId);
};

/** "0712 345 678" → "255712345678" (E.164 digits, no +), using DEFAULT_COUNTRY_CODE for local numbers. */
export function normalizePhone(input, countryCode = whatsappConfig().countryCode) {
  let d = String(input ?? '').replace(/[^\d+]/g, '');
  if (d.startsWith('+')) d = d.slice(1);
  else if (d.startsWith('00')) d = d.slice(2);
  else if (d.startsWith('0')) d = countryCode + d.slice(1);
  d = d.replace(/\D/g, '');
  return /^\d{8,15}$/.test(d) ? d : null;
}

/** Template parameters must be short single lines without tabs or 4+ spaces (Meta's rule). */
const clean = (s, max = 300) =>
  String(s ?? '')
    .replace(/[\t\n\r]+/g, ' ')
    .replace(/ {4,}/g, '   ')
    .trim()
    .slice(0, max) || '-';

/** Send a template message. `params` fill {{1}}, {{2}}… in the template body. */
export async function sendTemplate(to, template, params = []) {
  const c = whatsappConfig();
  const isHello = template === 'hello_world';
  const body = {
    messaging_product: 'whatsapp',
    to,
    type: 'template',
    template: {
      name: template,
      language: { code: isHello ? 'en_US' : c.lang },
      ...(isHello || !params.length ? {} : { components: [{ type: 'body', parameters: params.map((p) => ({ type: 'text', text: clean(p) })) }] }),
    },
  };
  const res = await fetch(`https://graph.facebook.com/${c.version}/${c.phoneId}/messages`, {
    method: 'POST',
    headers: { authorization: `Bearer ${c.token}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const e = data?.error;
    throw new Error(`WhatsApp ${res.status}: ${e?.error_user_msg || e?.message || 'request failed'}${e?.code ? ` (code ${e.code})` : ''}`);
  }
  return data?.messages?.[0]?.id ?? null;
}

/** A DominoFlow update: {{1}} = what happened, {{2}} = details / link. */
export const sendUpdate = (to, headline, details) => sendTemplate(to, whatsappConfig().notifyTemplate, [headline, details]);
export const sendCode = (to, code) => sendTemplate(to, whatsappConfig().verifyTemplate, [code]);
