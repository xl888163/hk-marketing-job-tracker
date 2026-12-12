// Shared helpers: polite fetching, HTML -> text, small utilities.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DATA_DIR = path.join(ROOT, 'data');
export const CONFIG_DIR = path.join(ROOT, 'config');

export const UA = 'Mozilla/5.0 (compatible; HKJobTracker/1.0; personal job search)';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function readJSON(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
export function writeJSON(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2));
  fs.renameSync(tmp, file);
}

/**
 * Polite fetch: identifies itself, retries on 429/5xx with backoff and honours Retry-After.
 * It never tries to disguise itself or bypass a site's rate limits - if a site keeps
 * refusing, the source is reported as rate-limited and skipped for this run.
 */
export async function politeFetch(url, opts = {}, { retries = 2, baseDelay = 8000, log = () => {} } = {}) {
  let attempt = 0;
  while (true) {
    let res;
    try {
      res = await fetch(url, {
        ...opts,
        headers: { 'User-Agent': UA, 'Accept-Language': 'en-US,en;q=0.9', ...(opts.headers || {}) },
        signal: AbortSignal.timeout(opts.timeout || 25000),
      });
    } catch (e) {
      if (attempt >= retries) throw e;
      attempt++; await sleep(baseDelay * attempt); continue;
    }
    if ((res.status === 429 || res.status >= 500) && attempt < retries) {
      const ra = Number(res.headers.get('retry-after'));
      const wait = Number.isFinite(ra) && ra > 0 ? Math.min(ra * 1000, 60000) : baseDelay * 2 ** attempt;
      log(`  ${res.status} from ${new URL(url).host}, waiting ${Math.round(wait / 1000)}s`);
      attempt++; await sleep(wait); continue;
    }
    return res;
  }
}

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'", rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', ndash: '–', mdash: '—', hellip: '…', bull: '•' };
export function decodeEntities(s = '') {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&([a-z0-9#]+);/gi, (m, n) => ENT[n.toLowerCase()] ?? m);
}

/** Convert job-description HTML to readable plain text, keeping bullets and paragraphs. */
export function htmlToText(html = '') {
  return decodeEntities(
    html
      .replace(/<(script|style)[\s\S]*?<\/\1>/gi, '')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<li[^>]*>/gi, '\n• ')
      .replace(/<\/(p|div|h[1-6]|ul|ol|li|tr)>/gi, '\n')
      .replace(/<[^>]+>/g, '')
  )
    .replace(/[ \t ]+/g, ' ')
    .replace(/\n\s*\n\s*\n+/g, '\n\n')
    .split('\n').map((l) => l.trim()).join('\n')
    .trim();
}

export function slug(s = '') {
  return s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

/** Convert relative phrases like "3 days ago" / "Posted 30+ Days Ago" to ISO date. */
export function relativeToISO(text, now = new Date()) {
  if (!text) return null;
  const t = text.toLowerCase();
  if (/today|just now|hour|minute/.test(t)) return now.toISOString().slice(0, 10);
  if (/yesterday/.test(t)) return new Date(now - 864e5).toISOString().slice(0, 10);
  const m = t.match(/(\d+)\+?\s*(day|week|month)/);
  if (m) {
    const n = Number(m[1]) * ({ day: 1, week: 7, month: 30 }[m[2]]);
    return new Date(now - n * 864e5).toISOString().slice(0, 10);
  }
  return null;
}

export function logger(prefix) {
  return (...a) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${prefix}`, ...a);
}
