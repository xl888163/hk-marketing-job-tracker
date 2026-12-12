// LinkedIn hiring POSTS (people writing "we're hiring a Marketing Manager in HK…").
// Post search needs a signed-in LinkedIn session, so this runs in a visible Chromium window
// with the tracker's own browser profile (data/browser-profile). YOU sign in there yourself;
// the tracker never sees or stores your password. Runs only on demand, slowly, to keep your
// account in good standing. LinkedIn's terms restrict automated access - use sparingly.
import path from 'node:path';
import { DATA_DIR, sleep } from '../util.js';

const ROLE_RE = /\b((?:senior |sr\.? |assistant |associate |regional |digital |b2b |product |brand |field |growth |content |integrated |corporate |crm |partner |channel |performance |event |revenue |lifecycle |trade |ecosystem |community |marketing communications )*(?:marketing|marcom|brand|communications|demand generation)[\w &/-]{0,25}?(?:manager|lead|specialist|director|head))\b/i;

function relToISO(t = '', now = Date.now()) {
  const m = t.match(/(\d+)\s*(m|h|d|w|mo|y)\b/);
  if (!m) return null;
  const mult = { m: 1 / 1440, h: 1 / 24, d: 1, w: 7, mo: 30, y: 365 }[m[2]];
  return new Date(now - Number(m[1]) * mult * 864e5).toISOString().slice(0, 10);
}

const OTHER_CITY = /\b(london|singapore|sydney|melbourne|new york|san francisco|austin|texas|shanghai|beijing|shenzhen|guangzhou|tokyo|seoul|dubai|riyadh|mumbai|bengaluru|bangalore|kuala lumpur|jakarta|manila|bangkok|ho chi minh|hanoi|taipei|paris|berlin|amsterdam|toronto|penang|malaysia|vietnam|india|thailand|indonesia|philippines|australia|japan|korea|uae|saudi)\b/i;

const hash = (str) => [...str].reduce((h, c) => (Math.imul(h, 31) + c.charCodeAt(0)) | 0, 7).toString(36).replace('-', 'n');

/** Registry match on free text; short names (UPS, EY, SAP…) must appear in their exact case. */
function companyInText(matchCompany, text) {
  const c = matchCompany(text);
  if (!c) return null;
  const names = [c.name, ...(c.aliases || [])];
  const ok = names.some((n) => (n.length > 4 ? new RegExp(`(^|[^\\w])${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\w])`, 'i') : new RegExp(`(^|[^\\w-])${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\w-])`)).test(text));
  return ok ? c : null;
}

/**
 * Turn one LinkedIn post into 0..n jobs. Job-alert "digest" posts that list several openings are split
 * into their individual listings, and each listing must itself be a relevant role located in Hong Kong.
 */
export function postToJobs(p, { hiring, hk, seeker, classify, matchCompany, isRelevant, query = '' }) {
  const text = p.text || '';
  if (!hiring.test(text) || seeker.test(text)) return [];
  const blocks = text.split(/\n\s*\n|\n(?=\s*\d{1,2}[.)]\s)/).map((b) => b.trim()).filter(Boolean);
  const listingBlocks = blocks.filter((b) => /apply|lnkd\.in|@\S/i.test(b) && ROLE_RE.test(b));
  const isDigest = listingBlocks.length >= 2;
  const segments = isDigest ? listingBlocks : [text];
  const authorActivity = p.authorUrl ? `${p.authorUrl.replace(/\/$/, '')}/recent-activity/all/` : '';
  const postUrl = p.postLink || (p.urn ? `https://www.linkedin.com/feed/update/${p.urn}/` : authorActivity);
  const jobs = [];
  for (const seg of segments) {
    const role = seg.match(ROLE_RE)?.[1]?.trim();
    if (!role || !isRelevant(role)) continue;
    // Location: the listing must mention Hong Kong, and not be about another city.
    const hkHere = hk.test(seg) || (!isDigest && hk.test(p.headline || ''));
    if (!hkHere) continue;
    const firstHk = seg.search(hk), other = seg.match(OTHER_CITY);
    if (other && (firstHk < 0 || seg.indexOf(other[0]) < firstHk)) continue;
    const locLine = seg.match(/(?:📍|location\s*:)[^\n]*/i)?.[0];
    if (locLine && !hk.test(locLine)) continue;
    // FMCG / agency / mainland employers or clients named up front -> excluded like everywhere else.
    if (classify(seg.slice(0, 800)).excluded) continue;
    // Company: "@Company" / "· Company ·" in a digest listing; registry name in the text; the poster's company page; "Title at Company" headline.
    const listed = isDigest ? (seg.match(/@\s*([A-Z][^@\n–—|]+?)\s*(?:@|–|—|\||$)/)?.[1] || seg.match(/·\s*([^·\n]+?)\s*·/)?.[1]) : '';
    const inText = companyInText(matchCompany, seg.slice(0, 1500));
    const isCompanyPage = /\/company\//.test(p.authorUrl || '');
    const fromHeadline = (p.headline || '').match(/(?:\bat|@)\s*([^|·•,\n]+)/i)?.[1]?.replace(/\s+(?:-|–|—|\/).*$/, '').trim();
    const company = (listed || '').trim() || inText?.name || companyInText(matchCompany, text.slice(0, 2000))?.name || (isCompanyPage ? p.name : '') || fromHeadline || '';
    const cls = classify(company);
    if (cls.excluded) continue;
    const key = p.urn ? `${p.urn.split(':').pop()}${isDigest ? '-' + hash(seg.slice(0, 120)) : ''}` : 'h' + hash((p.authorUrl || '') + seg.slice(0, 300));
    jobs.push({
      id: `lip:${key}`,
      title: role.replace(/\b\w/g, (c) => c.toUpperCase()),
      company: cls.company?.name || company || `(see post by ${p.name})`,
      location: 'Hong Kong',
      postedDate: relToISO(p.when),
      url: p.jobLink || postUrl,
      applyUrl: p.jobLink || postUrl,
      linkedinUrl: postUrl,
      description: isDigest ? `${seg}\n\n— from a job-alert post listing several roles —` : text,
      poster: { name: p.name, headline: p.headline, url: p.authorUrl, activity: authorActivity },
      postedWhen: p.when,
      sources: ['linkedin-post'],
      keyword: query,
    });
  }
  return jobs;
}

export async function searchLinkedInPosts({ cfg, classify, matchCompany = () => null, isRelevant, log, maxQueries }) {
  let chromium;
  try { ({ chromium } = await import('playwright')); } catch { return { jobs: [], status: 'playwright not installed' }; }
  const P = cfg.search.linkedinPosts;
  const hiring = new RegExp(P.hiringPattern, 'i');
  const hk = new RegExp(P.hongKongPattern, 'i');
  const seeker = new RegExp(P.excludePattern || 'open to work', 'i');

  const ctx = await chromium.launchPersistentContext(path.join(DATA_DIR, 'browser-profile'), { headless: false, viewport: { width: 1280, height: 900 } });
  const page = ctx.pages()[0] || (await ctx.newPage());
  const out = new Map();
  let status = 'ok';
  try {
    // 1) Make sure we're signed in – wait for the user to do it in the window if needed.
    await page.goto('https://www.linkedin.com/feed/', { waitUntil: 'domcontentloaded' });
    const signedIn = () => /linkedin\.com\/(feed|search|in\/|mynetwork)/.test(page.url()) && !/login|checkpoint|authwall|signup/.test(page.url());
    if (!signedIn()) {
      log('  Please sign in to LinkedIn in the browser window that just opened (waiting up to 5 minutes)…');
      const until = Date.now() + 5 * 60e3;
      while (!signedIn() && Date.now() < until) await sleep(3000);
      if (!signedIn()) { status = 'not signed in'; return { jobs: [], status }; }
      log('  Signed in – thanks. Your session is remembered for next time.');
    }

    // 2) Search posts for each query
    for (const q of P.queries.slice(0, maxQueries || P.queries.length)) {
      const url = `https://www.linkedin.com/search/results/content/?keywords=${encodeURIComponent(q)}&datePosted=%22${P.datePosted}%22&sortBy=%22date_posted%22`;
      log(`  Posts: "${q}"`);
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await sleep(P.delayMs);
      if (/checkpoint|challenge/.test(page.url())) { status = 'LinkedIn security check – complete it in the window, then rerun'; break; }
      for (let i = 0; i < P.scrollsPerQuery; i++) {
        // expand truncated post text
        await page.evaluate(() => document.querySelectorAll('button').forEach((b) => { if (/^…?\s*(see more|more)$/i.test(b.innerText.trim())) b.click(); })).catch(() => {});
        await page.mouse.wheel(0, 2200);
        await sleep(P.delayMs / 2 + Math.random() * 1500);
      }
      const posts = await page.evaluate(() => {
        // Current layout (2026): each result is [data-view-name="feed-full-update"]. Older layout used data-urn.
        // LinkedIn serves several markup variants; each post is a list item whose componentkey starts with
        // "update-card" (with or without data-view-name attributes). Older layout: div[data-urn].
        let cards = [...document.querySelectorAll('[role="listitem"][componentkey^="update-card"], [data-view-name="feed-full-update"], div[data-urn*="urn:li:activity:"]')];
        cards = cards.filter((c) => !cards.some((o) => o !== c && o.contains(c))); // outermost only
        return cards.map((n) => {
          const actorLinks = [...n.querySelectorAll('a[href*="/in/"], a[href*="/company/"], a[href*="/showcase/"]')].filter((x) => !x.closest('[data-testid="expandable-text-box"]'));
          const actor = actorLinks[0];
          const textEl = n.querySelector('[data-testid="expandable-text-box"], [data-view-name="feed-commentary"], .update-components-text');
          const text = (textEl || n).innerText || '';
          const header = (n.innerText || '').split(text.slice(0, 40))[0] || '';
          const lines = header.split('\n').map((l) => l.trim()).filter(Boolean);
          const name = actorLinks.map((x) => (x.innerText || '').split('\n')[0].trim()).find(Boolean)
            || actor?.getAttribute('aria-label')?.match(/View (.+?)[’']s? profile/)?.[1] || '';
          const when = lines.find((l) => /^\d+\s*(m|h|d|w|mo|y)\b/.test(l)) || '';
          const headline = lines.filter((l) => l !== name && !/^•|3rd|2nd|1st|Follow|Promoted|Feed post|^\d+\s*(m|h|d|w|mo|y)\b|Visibility/i.test(l)).sort((a, b) => b.length - a.length)[0] || '';
          const postLink = n.querySelector('a[href*="/feed/update/"], a[href*="/posts/"]')?.href.split('?')[0] || '';
          const urn = n.getAttribute('data-urn') || postLink.match(/urn:li:(?:activity|share|ugcPost):\d+/)?.[0] || '';
          const jobLink = n.querySelector('a[href*="/jobs/view/"]')?.href.split('?')[0] || '';
          return { urn, postLink, text: text.slice(0, 6000), name, headline, authorUrl: (actor?.href || '').split('?')[0], when, jobLink };
        }).filter((p) => p.text.length > 30);
      });
      if (!posts.length) {
        const dbg = await page.evaluate(() => ({ url: location.href, cards: document.querySelectorAll('[data-view-name="feed-full-update"]').length, title: document.title, text: document.body.innerText.slice(0, 400) })).catch((e) => ({ err: e.message }));
        log(`    (no posts found – page: ${JSON.stringify(dbg).slice(0, 500)})`);
        await import('node:fs').then((fs) => page.content().then((h) => fs.writeFileSync(path.join(DATA_DIR, 'posts-debug.html'), h))).catch(() => {});
      }
      let kept = 0;
      for (const p of posts) {
        for (const job of postToJobs(p, { hiring, hk, seeker, classify, matchCompany, isRelevant, query: q })) {
          if (out.has(job.id)) continue;
          out.set(job.id, job); kept++;
        }
      }
      log(`    ${posts.length} posts read, ${kept} hiring posts kept`);
      await sleep(P.delayMs);
    }
  } catch (e) {
    status = `error: ${e.message}`;
  } finally {
    await ctx.close().catch(() => {});
  }
  return { jobs: [...out.values()], status };
}
