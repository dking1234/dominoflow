// Text out of attached files, for Domino Brain: plain text, PDF and Word (.docx).
import { readFile } from 'node:fs/promises';

const TEXT_FILE = /\.(txt|md|markdown|csv|tsv|json|log|ya?ml|xml|html?|sql|js|ts|py)$/i;
export const MAX_TEXT_CHARS = 200_000;

export function fileKind(filename, mime = '') {
  if (/\.pdf$/i.test(filename) || mime === 'application/pdf') return 'pdf';
  if (/\.docx$/i.test(filename) || mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') return 'docx';
  if (mime.startsWith('text/') || /json|xml|csv/.test(mime) || TEXT_FILE.test(filename)) return 'text';
  return null;
}

const clean = (t) =>
  String(t)
    .replace(/\r/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, MAX_TEXT_CHARS);

/** Extract readable text, or null when the file has none (scanned PDF, binary…). */
export async function extractText(path, kind) {
  if (kind === 'text') {
    const t = await readFile(path, 'utf8');
    return t.includes('\u0000') ? null : clean(t) || null;
  }
  if (kind === 'pdf') {
    const { extractText: pdfText, getDocumentProxy } = await import('unpdf');
    const pdf = await getDocumentProxy(new Uint8Array(await readFile(path)));
    const { text } = await pdfText(pdf, { mergePages: false });
    const pages = (Array.isArray(text) ? text : [text]).map((p, i) => (p?.trim() ? `[page ${i + 1}]\n${p.trim()}` : '')).filter(Boolean);
    return pages.length ? clean(pages.join('\n\n')) : null;
  }
  if (kind === 'docx') {
    const mammoth = (await import('mammoth')).default;
    const { value } = await mammoth.extractRawText({ buffer: await readFile(path) });
    return clean(value) || null;
  }
  return null;
}
