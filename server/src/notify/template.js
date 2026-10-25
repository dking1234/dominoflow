// One branded HTML layout for every DominoFlow email (notifications, digest, invites, password reset, tests).
// Email clients ignore most CSS, so the layout is tables with inline styles; a small <style> block adds
// dark-mode and phone tweaks for the clients that support it (Apple Mail, Gmail apps, Outlook.com).

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const C = {
  bg: '#f4f1ea',
  card: '#ffffff',
  ink: '#16181d',
  muted: '#6b6f78',
  line: '#e7e2d8',
  gold: '#d9a441',
  goldDark: '#b8862a',
  dark: '#14161c',
};
const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";

/** A tile (logo) made of three falling dominoes, drawn with table cells so it shows without images. */
const logo = `<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
  <td style="width:34px;height:34px;background:${C.gold};border-radius:9px;text-align:center;vertical-align:middle;font:700 18px ${FONT};color:${C.dark};">&#9889;</td>
  <td style="padding-left:10px;font:700 17px ${FONT};color:#ffffff;letter-spacing:.2px;">DominoFlow</td>
</tr></table>`;

/**
 * layout({ preheader, title, greeting, intro, items, sections, cta, note, footer })
 *   items:    [{ title, body?, meta?, url?, tag? }]              one list
 *   sections: [{ heading, items: [...] }]                        several lists (digest)
 *   cta:      { label, url }                                     main button
 */
export function layout({ preheader = '', title, greeting, intro, items = [], sections = [], cta = null, note = '', footer = '' }) {
  const list = (rows) =>
    rows
      .map(
        (r) => `<tr><td class="df-line" style="padding:12px 0;border-top:1px solid ${C.line};">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
    <td style="width:10px;vertical-align:top;padding-top:7px;"><div style="width:8px;height:8px;border-radius:4px;background:${r.tag === 'late' ? '#e5484d' : C.gold};"></div></td>
    <td class="df-t" style="padding-left:10px;font:15px/1.45 ${FONT};color:${C.ink};">
      ${r.url ? `<a class="df-t" href="${esc(r.url)}" style="color:${C.ink};font-weight:600;text-decoration:none;">${esc(r.title)}</a>` : `<b>${esc(r.title)}</b>`}
      ${r.body ? `<div class="df-b" style="color:#3b3f47;font-size:14px;margin-top:3px;white-space:pre-line;">${esc(r.body)}</div>` : ''}
      ${r.meta ? `<div class="df-muted" style="color:${C.muted};font-size:12px;margin-top:4px;">${esc(r.meta)}</div>` : ''}
    </td>
  </tr></table>
</td></tr>`,
      )
      .join('');
  const sectionHtml = sections
    .filter((s) => s.items?.length)
    .map(
      (s) => `<tr><td style="padding:18px 0 4px;font:700 12px ${FONT};letter-spacing:1px;text-transform:uppercase;color:${C.goldDark};">${esc(s.heading)}</td></tr>${list(s.items)}`,
    )
    .join('');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark">
<title>${esc(title)}</title>
<style>
  @media (max-width:620px){ .df-card{padding:22px 18px!important} .df-wrap{padding:12px!important} .df-h1{font-size:21px!important} }
  @media (prefers-color-scheme:dark){
    .df-body,.df-wrap{background:#0f1115!important} .df-card{background:#181b22!important;border-color:#262a33!important}
    .df-t,.df-t b{color:#eceef2!important} .df-b{color:#c4c8d0!important} .df-muted{color:#9aa0aa!important}
    .df-line{border-color:#2a2f3a!important} .df-gold{color:#e8be6e!important}
  }
  a{color:${C.goldDark}}
</style></head>
<body class="df-body" style="margin:0;padding:0;background:${C.bg};">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${esc(preheader)}&#8203;&nbsp;&#8203;&nbsp;&#8203;&nbsp;</div>
<table role="presentation" class="df-wrap" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${C.bg};padding:28px 12px;">
<tr><td align="center">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;">
    <tr><td style="background:${C.dark};border-radius:16px 16px 0 0;padding:18px 28px;background-image:linear-gradient(135deg,${C.dark} 0%,#262016 100%);">${logo}</td></tr>
    <tr><td class="df-card" style="background:${C.card};border:1px solid ${C.line};border-top:0;border-radius:0 0 16px 16px;padding:30px 32px;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
        <tr><td class="df-h1 df-t" style="font:700 23px/1.3 ${FONT};color:${C.ink};padding-bottom:8px;">${esc(title)}</td></tr>
        ${greeting ? `<tr><td class="df-t" style="font:15px/1.55 ${FONT};color:${C.ink};padding-bottom:6px;">${esc(greeting)}</td></tr>` : ''}
        ${intro ? `<tr><td class="df-b" style="font:15px/1.55 ${FONT};color:#3b3f47;padding-bottom:10px;">${esc(intro)}</td></tr>` : ''}
        ${items.length ? list(items) : ''}
        ${sectionHtml}
        ${
          cta
            ? `<tr><td style="padding:24px 0 6px;"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
          <td style="border-radius:10px;background:${C.gold};"><a href="${esc(cta.url)}" style="display:inline-block;padding:13px 24px;font:700 15px ${FONT};color:${C.dark};text-decoration:none;border-radius:10px;">${esc(cta.label)} &rarr;</a></td>
        </tr></table></td></tr>
        <tr><td class="df-muted" style="font:12px/1.5 ${FONT};color:${C.muted};padding-top:6px;">Or open this link: <a class="df-gold" href="${esc(cta.url)}" style="color:${C.goldDark};word-break:break-all;">${esc(cta.url)}</a></td></tr>`
            : ''
        }
        ${note ? `<tr><td class="df-muted" style="font:13px/1.55 ${FONT};color:${C.muted};padding-top:18px;">${esc(note)}</td></tr>` : ''}
      </table>
    </td></tr>
    <tr><td class="df-muted" style="padding:16px 8px;text-align:center;font:12px/1.5 ${FONT};color:${C.muted};">
      ${esc(footer || 'You get this email because of your DominoFlow notification settings (your profile → Notifications).')}<br>
      DominoFlow · work that falls like dominoes
    </td></tr>
  </table>
</td></tr></table>
</body></html>`;
}

/** The plain-text twin of a layout (for clients that don't show HTML). */
export function plain({ title, greeting, intro, items = [], sections = [], cta = null, note = '', footer = '' }) {
  const list = (rows) => rows.map((r) => `• ${r.title}${r.body ? `\n  ${r.body}` : ''}${r.meta ? `\n  ${r.meta}` : ''}${r.url ? `\n  ${r.url}` : ''}`).join('\n\n');
  return [
    title,
    '',
    greeting,
    intro,
    items.length ? list(items) : null,
    ...sections.filter((s) => s.items?.length).map((s) => `${s.heading.toUpperCase()}\n${list(s.items)}`),
    cta ? `${cta.label}: ${cta.url}` : null,
    note,
    '',
    footer || 'Change what you get in DominoFlow → your profile → Notifications.',
  ]
    .filter((x) => x !== null && x !== undefined)
    .join('\n');
}

/** Both versions at once. */
export const render = (opts) => ({ html: layout(opts), text: plain(opts) });
