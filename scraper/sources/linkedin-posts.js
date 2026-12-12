// LinkedIn hiring POSTS (people writing "we're hiring a Marketing Manager in HK…").
// Post search needs a signed-in LinkedIn session, so this runs in a visible Chromium window
// with the tracker's own browser profile (data/browser-profile). YOU sign in there yourself;
// the tracker never sees or stores your password. Runs only on demand, slowly, to keep your
// account in good standing. LinkedIn's terms restrict automated access - use sparingly.
import path from 'node:path';
import { DATA_DIR, sleep } from '../util.js';

const ROLE_RE = /\b((?:senior |sr\.? |assistant |associate |regional |digital |b2b |product |brand |field |growth |content |integrated |corporate |crm |partner |channel |performance |event |marketing communications )*(?:marketing|marcom|brand|communications|demand generation)[\w &/-]{0,25}?(?:manager|lead|specialist|director|head))\b/i;

function relToISO(t = '', now = Date.now()) {
  const m = t.match(/(\d+)\s*(m|h|d|w|mo|y)\b/);
  if (!m) return null;
  const mult = { m: 1 / 1440, h: 1 / 24, d: 1, w: 7, mo: 30, y: 365 }[m[2]];
  return new Date(now - Number(m[1]) * mult * 864e5).toISOString().slice(0, 10);
}

export async function searchLinkedInPosts({ cfg, classify, isRelevant, log, maxQueries }) {
  let chromium;
  try { ({ chromium } = await import('playwright')); } catch { return { jobs: [], status: 'playwright not installed' }; }
  const P = cfg.search.linkedinPosts;
  const hiring = new RegExp(P.hiringPattern, 'i');
  const hk = new RegExp(P.hongKongPattern, 'i');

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
        const seen = new Set(); const res = [];
        const nodes = [...document.querySelectorAll('[data-urn*="urn:li:activity:"], [data-id*="urn:li:activity:"], [data-chameleon-result-urn*="urn:li:activity:"]')];
        for (const n of nodes) {
          const urn = (n.getAttribute('data-urn') || n.getAttribute('data-id') || n.getAttribute('data-chameleon-result-urn') || '').match(/urn:li:activity:\d+/)?.[0];
          if (!urn || seen.has(urn)) continue; seen.add(urn);
          const q = (sel) => n.querySelector(sel);
          const textEl = q('.update-components-text, .feed-shared-inline-show-more-text, .feed-shared-text, [data-test-id="main-feed-activity-card__commentary"]');
          const actorLink = q('a.update-components-actor__meta-link, a.update-components-actor__image, a[href*="/in/"], a[href*="/company/"]');
          const name = (q('.update-components-actor__title span[aria-hidden="true"], .update-components-actor__name span[aria-hidden="true"], .update-components-actor__title') || {}).innerText || '';
          const headline = (q('.update-components-actor__description span[aria-hidden="true"], .update-components-actor__description') || {}).innerText || '';
          const when = (q('.update-components-actor__sub-description span[aria-hidden="true"], .update-components-actor__sub-description') || {}).innerText || '';
          const article = q('a[href*="/jobs/view/"]');
          res.push({
            urn, text: (textEl || n).innerText.slice(0, 6000), name: name.split('\n')[0].trim(), headline: headline.split('\n')[0].trim(),
            authorUrl: actorLink ? actorLink.href.split('?')[0] : '', when: when.trim(), jobLink: article ? article.href.split('?')[0] : '',
          });
        }
        return res;
      });
      let kept = 0;
      for (const p of posts) {
        if (out.has(p.urn)) continue;
        const text = p.text || '';
        if (!hiring.test(text) || !hk.test(`${text} ${p.headline}`)) continue;
        const role = text.match(ROLE_RE)?.[1]?.trim();
        if (!role || !isRelevant(role)) continue;
        // Company: "Title at Company" in the poster's headline, or the poster itself if it's a company page.
        const isCompanyPage = /\/company\//.test(p.authorUrl);
        const fromHeadline = p.headline.match(/\b(?:at|@)\s+([^|·•,\n]+)/i)?.[1]?.trim();
        const company = isCompanyPage ? p.name : fromHeadline || '';
        const cls = classify(company);
        if (cls.excluded) continue;
        kept++;
        const postUrl = `https://www.linkedin.com/feed/update/${p.urn}/`;
        out.set(p.urn, {
          id: `lip:${p.urn.split(':').pop()}`,
          title: role.replace(/\b\w/g, (c) => c.toUpperCase()),
          company: cls.company?.name || company || `(see post by ${p.name})`,
          location: 'Hong Kong',
          postedDate: relToISO(p.when),
          url: p.jobLink || postUrl,
          applyUrl: p.jobLink || postUrl,
          linkedinUrl: postUrl,
          description: text,
          poster: { name: p.name, headline: p.headline, url: p.authorUrl },
          sources: ['linkedin-post'],
          keyword: q,
        });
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
