// Official career-site adapters. Each returns { jobs, status } where jobs are HK + marketing-relevant.
import { politeFetch, sleep, htmlToText, relativeToISO } from '../util.js';
import { isHongKong } from '../classify.js';

const JSONH = { Accept: 'application/json', 'Content-Type': 'application/json' };

// ---------- Workday (public CXS JSON API used by every *.myworkdayjobs.com site) ----------
async function workday(c, { searchText, maxResults, isRelevant, log, delayMs }) {
  const { host, tenant, site } = c.ats;
  const base = `https://${host}/wday/cxs/${tenant}/${site}`;
  const out = [];
  for (let offset = 0; offset < maxResults; offset += 20) {
    const res = await politeFetch(`${base}/jobs`, { method: 'POST', headers: JSONH, body: JSON.stringify({ appliedFacets: {}, limit: 20, offset, searchText }) }, { log, retries: 2, baseDelay: 10000 });
    if (res.status === 429) return { jobs: out, status: 'rate-limited' };
    if (!res.ok) return { jobs: out, status: `http ${res.status}` };
    const j = await res.json();
    const postings = j.jobPostings || [];
    for (const p of postings) {
      if (!isRelevant(p.title)) continue;
      const multi = /\d+ locations/i.test(p.locationsText || '');
      if (!multi && !isHongKong(p.locationsText)) continue;
      await sleep(delayMs / 2);
      const d = await politeFetch(`${base}${p.externalPath}`, { headers: JSONH }, { log, retries: 1, baseDelay: 10000 });
      if (!d.ok) continue;
      const info = (await d.json()).jobPostingInfo || {};
      const locs = [info.location, ...(info.additionalLocations || [])].join(' | ');
      if (!isHongKong(locs) && !isHongKong(p.locationsText)) continue;
      out.push({
        sourceId: `wd:${tenant}:${info.jobReqId || p.externalPath}`,
        title: info.title || p.title,
        location: locs || p.locationsText,
        postedDate: info.startDate || relativeToISO(p.postedOn),
        description: htmlToText(info.jobDescription || ''),
        employmentType: info.timeType || '',
        url: info.externalUrl || `https://${host}/${site}${p.externalPath}`,
        applyUrl: (info.externalUrl || `https://${host}/${site}${p.externalPath}`) + '/apply',
      });
    }
    if (postings.length < 20 || offset + 20 >= (j.total || 0)) break;
    await sleep(delayMs);
  }
  return { jobs: out, status: 'ok' };
}

// ---------- Greenhouse (boards-api, public) ----------
async function greenhouse(c, { isRelevant, log }) {
  const res = await politeFetch(`https://boards-api.greenhouse.io/v1/boards/${c.ats.board}/jobs?content=true`, { headers: JSONH }, { log });
  if (!res.ok) return { jobs: [], status: `http ${res.status}` };
  const { jobs = [] } = await res.json();
  return {
    status: 'ok',
    jobs: jobs.filter((j) => isHongKong(j.location?.name) && isRelevant(j.title)).map((j) => ({
      sourceId: `gh:${c.ats.board}:${j.id}`,
      title: j.title,
      location: j.location?.name,
      postedDate: (j.first_published || j.updated_at || '').slice(0, 10),
      description: htmlToText(htmlToText(j.content || '')), // content is entity-encoded HTML
      url: j.absolute_url,
      applyUrl: j.absolute_url,
    })),
  };
}

// ---------- SmartRecruiters (public postings API) ----------
async function smartrecruiters(c, { isRelevant, log, delayMs }) {
  const res = await politeFetch(`https://api.smartrecruiters.com/v1/companies/${c.ats.id}/postings?country=hk&limit=100`, { headers: JSONH }, { log });
  if (!res.ok) return { jobs: [], status: `http ${res.status}` };
  const { content = [] } = await res.json();
  const out = [];
  for (const p of content.filter((p) => isRelevant(p.name))) {
    await sleep(delayMs / 2);
    const d = await politeFetch(`https://api.smartrecruiters.com/v1/companies/${c.ats.id}/postings/${p.id}`, { headers: JSONH }, { log });
    const info = d.ok ? await d.json() : {};
    const sec = info.jobAd?.sections || {};
    const desc = ['companyDescription', 'jobDescription', 'qualifications', 'additionalInformation'].map((k) => sec[k]?.text || '').join('\n');
    out.push({
      sourceId: `sr:${c.ats.id}:${p.id}`,
      title: p.name,
      location: [p.location?.city, p.location?.country].filter(Boolean).join(', '),
      postedDate: (p.releasedDate || '').slice(0, 10),
      description: htmlToText(desc),
      url: info.postingUrl || `https://jobs.smartrecruiters.com/${c.ats.id}/${p.id}`,
      applyUrl: info.applyUrl || info.postingUrl || `https://jobs.smartrecruiters.com/${c.ats.id}/${p.id}`,
    });
  }
  return { jobs: out, status: 'ok' };
}

const ADAPTERS = { workday, greenhouse, smartrecruiters };

export async function scrapeOfficial(c, opts) {
  const fn = ADAPTERS[c.ats?.type];
  if (!fn) return { jobs: [], status: 'no adapter' };
  try { return await fn(c, opts); } catch (e) { return { jobs: [], status: `error: ${e.message}` }; }
}
