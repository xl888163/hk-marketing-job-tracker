#!/usr/bin/env node
// Orchestrates a scan: official career sites -> LinkedIn search -> JD enrichment -> classify -> merge -> data/jobs.json
// Usage: node scraper/run.js [--quick] [--cv] [--no-linkedin] [--no-official] [--details-only] [--max-details=N]
//   --posts  LinkedIn hiring posts via your signed-in browser session (local, on demand only)
//   --cv  search LinkedIn with keywords derived from your saved CV (data/profile.json) or config/cv-keywords.json
import path from 'node:path';
import { DATA_DIR, readJSON, writeJSON, sleep, logger, slug } from './util.js';
import { loadConfig, matchCompany, isRelevantRole, levelOf, classifyCompany, extractRequirements, requirementsBlock, isHongKong } from './classify.js';
import { searchLinkedIn, fetchLinkedInDetail } from './sources/linkedin.js';
import { scrapeOfficial } from './sources/official.js';
import { cvKeywords } from './cvKeywords.js';
import { searchLinkedInPosts } from './sources/linkedin-posts.js';
import { CONFIG_DIR } from './util.js';

const JOBS_FILE = path.join(DATA_DIR, 'jobs.json');
const STATUS_FILE = path.join(DATA_DIR, 'scrape-status.json');
const args = process.argv.slice(2);
const flag = (f) => args.includes(f);
const QUICK = flag('--quick');
const CV = flag('--cv');
const maxDetailsArg = args.find((a) => a.startsWith('--max-details='));
const MAX_DETAILS = maxDetailsArg ? Number(maxDetailsArg.split('=')[1]) : QUICK ? 15 : 80;

const log = logger('scan');
const status = { running: true, startedAt: new Date().toISOString(), phase: 'starting', log: [] };
const say = (msg) => { log(msg); status.log.push(`${new Date().toISOString().slice(11, 19)} ${msg}`); status.log = status.log.slice(-200); writeJSON(STATUS_FILE, status); };

const titleKey = (t) => slug(t).replace(/-(hong-kong|hk|apac|asia|asia-pacific|contract|\d+-months?)/g, '');

// Ads that say the company is opening, launching or building up its Hong Kong office
const NEW_HK_RE = /(new|newly (?:established|opened)|launch(?:ing)? (?:of )?(?:our|a)|set(?:ting)? up (?:our|a)|establish(?:ing)? (?:our|a)|expand(?:ing)? (?:into|our presence in)|first (?:hire|marketing hire) (?:in|for))\s+(?:regional (?:headquarters|hq|office) in |office in |presence in |team in )?(?:hong kong|hk)\b|(?:hong kong|hk) (?:office|team|entity) (?:launch|opening|set-?up)|greenfield (?:role|opportunity) in hong kong|regional headquarters? in hong kong/i;

function enrich(cfg, job) {
  const cls = classifyCompany(cfg, job.company, job.linkedinIndustry || '');
  const c = cls.company;
  const text = `${job.title}\n${job.description || ''}`;
  const req = extractRequirements(cfg, requirementsBlock(job.description || '') + '\n' + text);
  return {
    ...job,
    company: c ? c.name : job.company,
    companyRaw: job.companyRaw || job.company,
    excluded: !!cls.excluded,
    excludeReason: cls.reason || '',
    tier: cls.tier ?? null,
    category: cls.category || '',
    industry: c?.industry || job.linkedinIndustry || '',
    hq: c?.hq || '',
    glassdoor: c?.glassdoor ?? null,
    careersUrl: c?.ats?.host ? `https://${c.ats.host}/${c.ats.site}` : c?.careers || '',
    level: levelOf(cfg, job.title),
    skills: req.skills,
    yearsExp: req.years,
    newHkOffice: c?.hkNew || (NEW_HK_RE.test(text) ? 'Job ad mentions a new / expanding Hong Kong office' : ''),
  };
}

async function main() {
  const cfg = loadConfig();
  const S = cfg.search;
  const prev = readJSON(JOBS_FILE, { jobs: [] });
  const byId = new Map(prev.jobs.map((j) => [j.id, j]));
  const now = new Date().toISOString();
  const sources = [];
  const relevant = (t) => isRelevantRole(cfg, t);

  const upsert = (incoming) => {
    // cross-source dedupe: same company + similar title
    const companyKey = slug(classifyCompany(cfg, incoming.company).company?.name || incoming.company);
    const tk = titleKey(incoming.title);
    let existing = byId.get(incoming.id) || [...byId.values()].find((j) => j.companyKey === companyKey && titleKey(j.title) === tk);
    const merged = { ...(existing || {}), ...Object.fromEntries(Object.entries(incoming).filter(([, v]) => v !== '' && v != null)) };
    if (existing) {
      merged.id = existing.id;
      merged.sources = [...new Set([...(existing.sources || []), ...(incoming.sources || [])])];
      // official links win over LinkedIn
      if (existing.url && existing.sources?.includes('official') && !incoming.sources?.includes('official')) { merged.url = existing.url; merged.applyUrl = existing.applyUrl || merged.applyUrl; }
      if (existing.description && !incoming.description) merged.description = existing.description;
      merged.firstSeen = existing.firstSeen || now;
    } else merged.firstSeen = now;
    merged.companyKey = companyKey;
    merged.lastSeen = now;
    byId.set(merged.id, enrich(cfg, merged));
  };

  // 0) Manually added / other-board jobs (data/manual-jobs.json)
  const manual = readJSON(path.join(DATA_DIR, 'manual-jobs.json'), { jobs: [] }).jobs || [];
  for (const j of manual) upsert({ sources: ['manual'], ...j });
  if (manual.length) say(`Merged ${manual.length} manually added jobs`);

  // LinkedIn hiring posts – needs your signed-in session, so it runs alone and only when asked.
  if (flag('--posts')) {
    status.phase = 'LinkedIn hiring posts';
    say('LinkedIn hiring posts (a browser window opens – sign in there if asked)…');
    const r = await searchLinkedInPosts({ cfg, classify: (n) => classifyCompany(cfg, n), matchCompany: (t) => matchCompany(cfg, t), isRelevant: relevant, log: say, maxQueries: QUICK ? 2 : undefined });
    for (const j of r.jobs) upsert(j);
    sources.push({ name: 'LinkedIn hiring posts', type: 'linkedin-post', status: r.status, found: r.jobs.length, url: 'https://www.linkedin.com/search/results/content/' });
    say(`LinkedIn posts: ${r.status}, ${r.jobs.length} hiring posts`);
  }

  if (!flag('--details-only') && !flag('--posts')) {
    // 1) Official career sites
    if (!flag('--no-official')) {
      status.phase = 'official career sites';
      // Rotate so a throttled run doesn't always hit the same sites first.
      const all = cfg.companies.filter((c) => c.ats);
      const cur = readJSON(path.join(DATA_DIR, 'official-cursor.json'), { next: 0 }).next % Math.max(all.length, 1);
      const withAts = [...all.slice(cur), ...all.slice(0, cur)];
      let wdLimited = 0, visited = 0;
      for (const c of withAts) {
        if (c.ats.type === 'workday' && wdLimited >= 3) { sources.push({ name: c.name, type: 'workday', status: 'skipped (Workday rate-limiting)', found: 0, url: `https://${c.ats.host}/${c.ats.site}` }); continue; }
        visited++;
        say(`Official site: ${c.name} (${c.ats.type})`);
        const r = await scrapeOfficial(c, { searchText: S.officialSites.searchText, maxResults: QUICK ? 60 : S.officialSites.maxResultsPerSite, isRelevant: relevant, log: say, delayMs: S.officialSites.delayMs });
        for (const j of r.jobs) upsert({ ...j, id: j.sourceId, company: c.name, sources: ['official'] });
        sources.push({ name: c.name, type: c.ats.type, status: r.status, found: r.jobs.length, url: c.ats.host ? `https://${c.ats.host}/${c.ats.site}` : c.ats.board ? `https://boards.greenhouse.io/${c.ats.board}` : `https://jobs.smartrecruiters.com/${c.ats.id}` });
        say(`  -> ${r.status}, ${r.jobs.length} HK marketing roles`);
        if (c.ats.type === 'workday') wdLimited = r.status === 'rate-limited' ? wdLimited + 1 : 0;
        await sleep(S.officialSites.delayMs);
      }
      writeJSON(path.join(DATA_DIR, 'official-cursor.json'), { next: (cur + visited) % Math.max(all.length, 1) });
    }

    // 2) LinkedIn discovery
    if (!flag('--no-linkedin')) {
      status.phase = 'LinkedIn search';
      say('LinkedIn search…');
      const L = S.linkedin;
      let keywords = L.keywords, cursor = 'linkedin-cursor.json', pages = QUICK ? L.quickPagesPerKeyword : L.pagesPerKeyword;
      if (CV) {
        const kw = loadCvKeywords(S);
        if (!kw?.queries?.length) say('No CV keywords found – upload your CV in the dashboard first. Using default keywords.');
        else { keywords = kw.queries; cursor = 'linkedin-cv-cursor.json'; pages = QUICK ? 1 : 2; say(`CV-tailored search: ${keywords.join(' · ')}`); }
      }
      const { jobs, rateLimited } = await searchLinkedIn({ keywords, location: S.location, postedWithinDays: L.postedWithinDays, pages, delayMs: L.delayMs, log: say, cursorName: cursor });
      let kept = 0, dropped = 0;
      for (const c of jobs) {
        if (!relevant(c.title) || !isHongKong(c.location)) continue;
        const cls = classifyCompany(cfg, c.company);
        if (cls.excluded) { dropped++; continue; }
        kept++;
        upsert({ id: `li:${c.linkedinId}`, linkedinId: c.linkedinId, title: c.title, company: c.company, location: c.location, postedDate: c.postedDate, linkedinUrl: c.linkedinUrl, url: c.linkedinUrl, companyLinkedIn: c.companyUrl, sources: ['linkedin'], keyword: c.keyword, ...(CV && keywords !== L.keywords ? { cvQuery: c.keyword } : {}) });
      }
      sources.push({ name: CV && keywords !== L.keywords ? 'LinkedIn (CV-tailored)' : 'LinkedIn search', type: 'linkedin', status: rateLimited ? 'partial (rate-limited)' : 'ok', found: kept, excluded: dropped, url: 'https://www.linkedin.com/jobs/' });
      say(`LinkedIn: ${jobs.length} cards, ${kept} relevant kept, ${dropped} excluded (agency/FMCG/mainland)`);
    }
  }

  // 3) Enrich LinkedIn jobs with JD (paced; stops when LinkedIn rate-limits)
  status.phase = 'fetching job descriptions';
  const needs = [...byId.values()].filter((j) => j.linkedinId && !j.description && !j.excluded && !j.detailTried)
    .sort((a, b) => (CV ? (b.cvQuery ? 1 : 0) - (a.cvQuery ? 1 : 0) : 0) || (a.tier ?? 9) - (b.tier ?? 9) || String(b.postedDate).localeCompare(String(a.postedDate)))
    .slice(0, flag('--posts') ? 0 : MAX_DETAILS);
  say(`Fetching ${needs.length} job descriptions from LinkedIn…`);
  let fails = 0, got = 0;
  for (const j of needs) {
    const d = await fetchLinkedInDetail(j.linkedinId, { log: say });
    if (d.error) {
      fails++;
      if (d.error === 429 && fails >= 3) { say('  LinkedIn is rate-limiting JD requests; remaining JDs will load on demand or next scan.'); break; }
      continue;
    }
    fails = 0; got++;
    const upd = { ...j, ...Object.fromEntries(Object.entries(d).filter(([, v]) => v)), detailTried: true };
    if (d.applyUrl) upd.applyUrl = d.applyUrl;
    byId.set(j.id, enrich(cfg, upd));
    await sleep(QUICK ? 4000 : 5000 + Math.random() * 2000);
  }
  say(`  -> ${got} descriptions fetched`);

  // 4) Persist
  const jobs = [...byId.values()].map((j) => enrich(cfg, j));
  const visible = jobs.filter((j) => !j.excluded);
  const out = {
    updatedAt: now,
    techSkills: S.techSkills,
    cvKeywords: readJSON(path.join(CONFIG_DIR, 'cv-keywords.json'), null),
    // keep the latest status of every source, updating the ones that ran this time
    sources: [...(prev.sources || []).filter((p) => !sources.some((s) => s.name === p.name)), ...sources],
    stats: {
      total: visible.length,
      excluded: jobs.length - visible.length,
      byCategory: visible.reduce((m, j) => ((m[j.category] = (m[j.category] || 0) + 1), m), {}),
    },
    jobs: jobs.sort((a, b) => String(b.postedDate || '').localeCompare(String(a.postedDate || ''))),
  };
  writeJSON(JOBS_FILE, out);
  status.running = false; status.phase = 'done'; status.finishedAt = new Date().toISOString();
  say(`Saved ${visible.length} jobs (${out.stats.excluded} excluded) to data/jobs.json`);
}

// CV keywords: computed from the locally saved CV if present (and saved to config/cv-keywords.json so
// the GitHub Actions scan can reuse them without the CV), otherwise read from config/cv-keywords.json.
function loadCvKeywords(S) {
  const file = path.join(CONFIG_DIR, 'cv-keywords.json');
  const prof = readJSON(path.join(DATA_DIR, 'profile.json'), {});
  if (prof.cvText) {
    const kw = { ...cvKeywords(prof.cvText, S.techSkills), updatedAt: new Date().toISOString() };
    const saved = readJSON(file, null);
    if (saved?.custom) kw.queries = saved.queries; // user-edited list wins
    writeJSON(file, { ...kw, custom: !!saved?.custom });
    return kw;
  }
  return readJSON(file, null);
}

main().catch((e) => { status.running = false; status.phase = 'error'; say(`ERROR ${e.stack || e}`); process.exit(1); });
