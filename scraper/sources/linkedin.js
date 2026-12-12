// LinkedIn public (logged-out) job search. Same approach as the open-source JobSpy project:
// the guest search endpoint returns HTML job cards; the guest posting endpoint returns the JD.
// Requests are paced and back off on 429. No login, no cookies.
import path from 'node:path';
import { politeFetch, sleep, decodeEntities, htmlToText, relativeToISO, DATA_DIR, readJSON, writeJSON } from '../util.js';

const SEARCH = 'https://www.linkedin.com/jobs-guest/jobs/api/seeMoreJobPostings/search';
const POSTING = 'https://www.linkedin.com/jobs-guest/jobs/api/jobPosting/';

const pick = (s, re) => { const m = s.match(re); return m ? decodeEntities(m[1].replace(/<[^>]+>/g, '')).trim() : ''; };

export function parseCards(html) {
  return html.split(/<li>/).slice(1).map((li) => {
    const id = pick(li, /jobPosting:(\d+)/);
    if (!id) return null;
    const href = pick(li, /class="base-card__full-link[^"]*"[^>]*href="([^"]+)"/).split('?')[0];
    return {
      linkedinId: id,
      title: pick(li, /<h3 class="base-search-card__title">([\s\S]*?)<\/h3>/),
      company: pick(li, /<h4 class="base-search-card__subtitle">([\s\S]*?)<\/h4>/),
      companyUrl: pick(li, /<h4 class="base-search-card__subtitle">[\s\S]*?href="([^"?]+)/),
      location: pick(li, /job-search-card__location">([\s\S]*?)<\/span>/),
      postedDate: pick(li, /<time[^>]*datetime="([^"]+)"/),
      linkedinUrl: href || `https://www.linkedin.com/jobs/view/${id}`,
    };
  }).filter(Boolean);
}

export async function searchLinkedIn({ keywords, location, postedWithinDays = 30, pages = 3, delayMs = 2500, log, cursorName = 'linkedin-cursor.json' }) {
  const seen = new Map();
  let rateLimited = false;
  // Rotate: start from where the previous scan stopped, so throttled runs still cover every keyword over time.
  const cursorFile = path.join(DATA_DIR, cursorName);
  const start = (readJSON(cursorFile, { next: 0 }).next || 0) % keywords.length;
  const order = [...keywords.slice(start), ...keywords.slice(0, start)];
  let done = 0;
  for (const kw of order) {
    for (let p = 0; p < pages; p++) {
      const qs = new URLSearchParams({ keywords: kw, location, f_TPR: `r${postedWithinDays * 86400}`, start: String(p * 10) });
      const res = await politeFetch(`${SEARCH}?${qs}`, {}, { log, retries: 2, baseDelay: 15000 });
      if (res.status === 429) { log(`  LinkedIn rate-limited on "${kw}" - stopping search early`); rateLimited = true; break; }
      if (!res.ok) { log(`  LinkedIn ${res.status} for "${kw}"`); break; }
      const cards = parseCards(await res.text());
      let fresh = 0;
      for (const c of cards) if (!seen.has(c.linkedinId)) { seen.set(c.linkedinId, { ...c, keyword: kw }); fresh++; }
      log(`  "${kw}" page ${p + 1}: ${cards.length} cards (${fresh} new)`);
      await sleep(delayMs + Math.random() * 1000);
      if (cards.length < 10) break;
    }
    if (rateLimited) break;
    done++;
  }
  writeJSON(cursorFile, { next: (start + Math.max(done, 1)) % keywords.length, at: new Date().toISOString() });
  return { jobs: [...seen.values()], rateLimited };
}

/** Fetch one posting's details. Returns null on rate limit / failure. */
export async function fetchLinkedInDetail(id, { log = () => {} } = {}) {
  const res = await politeFetch(POSTING + id, {}, { log, retries: 1, baseDelay: 20000 });
  if (!res.ok) return { error: res.status };
  const html = await res.text();
  const descHtml = (html.match(/<div class="show-more-less-html__markup[^"]*"[^>]*>([\s\S]*?)<\/div>/) || [])[1] || '';
  const criteria = {};
  for (const m of html.matchAll(/<h3 class="description__job-criteria-subheader">([\s\S]*?)<\/h3>[\s\S]*?<span class="description__job-criteria-text[^"]*">([\s\S]*?)<\/span>/g))
    criteria[decodeEntities(m[1]).trim()] = decodeEntities(m[2]).trim();
  let applyUrl = '';
  const code = (html.match(/<code id="applyUrl"[^>]*>\s*<!--"?([\s\S]*?)"?-->/) || [])[1];
  if (code) {
    const raw = decodeEntities(code.trim());
    try { applyUrl = new URL(raw).searchParams.get('url') || raw; } catch { applyUrl = raw; }
  }
  const posted = pick(html, /posted-time-ago__text[^>]*>([\s\S]*?)<\/span>/);
  return {
    description: htmlToText(descHtml),
    seniority: criteria['Seniority level'] || '',
    employmentType: criteria['Employment type'] || '',
    jobFunction: criteria['Job function'] || '',
    linkedinIndustry: criteria['Industries'] || '',
    applyUrl,
    postedDate: relativeToISO(posted),
    applicants: pick(html, /num-applicants__caption[^>]*>([\s\S]*?)<\/(?:span|figcaption)>/),
  };
}
