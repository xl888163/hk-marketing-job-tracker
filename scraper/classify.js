// Classification: role relevance, seniority, company tier, exclusions, tech requirements.
import path from 'node:path';
import { CONFIG_DIR, readJSON } from './util.js';

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const norm = (s = '') => s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim();
const nameRe = (n) => new RegExp(`(^|[^a-z0-9])${esc(norm(n))}($|[^a-z0-9])`, 'i');

export function loadConfig() {
  const search = readJSON(path.join(CONFIG_DIR, 'search.json'), {});
  const { companies } = readJSON(path.join(CONFIG_DIR, 'companies.json'), { companies: [] });
  const ex = search.exclusions || {};
  const list = (arr) => (arr || []).map((n) => ({ n, re: nameRe(n) }));
  return {
    search,
    companies: companies.map((c) => ({ ...c, _res: [c.name, ...(c.aliases || [])].map(nameRe) })),
    roleInclude: new RegExp(search.role.include, 'i'),
    roleExclude: new RegExp(search.role.exclude, 'i'),
    levels: Object.entries(search.role.levels).map(([k, v]) => [k, new RegExp(v, 'i')]),
    ex: {
      agency: list(ex.agencyMedia),
      agencyName: new RegExp(ex.agencyNamePattern, 'i'),
      fmcg: list(ex.fmcg),
      fmcgInd: new RegExp(ex.fmcgIndustryPattern, 'i'),
      agencyInd: new RegExp(ex.agencyIndustryPattern, 'i'),
      mainland: list(ex.mainlandChina),
      recruiters: list(ex.recruiters),
      recruiterInd: new RegExp(ex.recruiterIndustryPattern, 'i'),
    },
    skills: Object.entries(search.techSkills).map(([k, v]) => [k, new RegExp(v, 'i')]),
  };
}

export function isRelevantRole(cfg, title = '') {
  return cfg.roleInclude.test(title) && !cfg.roleExclude.test(title);
}

export function levelOf(cfg, title = '') {
  for (const [name, re] of cfg.levels) if (re.test(title)) return name;
  return 'Other';
}

export function matchCompany(cfg, companyName = '') {
  const n = norm(companyName);
  if (!n) return null;
  // Prefer the longest matching alias so "Siemens Healthineers" beats "Siemens".
  let best = null, bestLen = 0;
  for (const c of cfg.companies) {
    [c.name, ...(c.aliases || [])].forEach((alias, i) => {
      if (c._res[i].test(n) && alias.length > bestLen) { best = c; bestLen = alias.length; }
    });
  }
  return best;
}

/**
 * Returns { tier, category, excluded, reason, company }.
 * category: "Tier 1 · B2B & critical-infra MNC" | "Tier 2 · HK B2B" | "Tier 3 · Large MNC" | "Recruiter listing" | "Unclassified"
 */
export function classifyCompany(cfg, companyName = '', linkedinIndustry = '') {
  const n = norm(companyName);
  const hit = (lst) => lst.find((x) => x.re.test(n));
  let h;
  if ((h = hit(cfg.ex.mainland))) return { excluded: true, reason: `Mainland China HQ (${h.n})` };
  if ((h = hit(cfg.ex.fmcg))) return { excluded: true, reason: `FMCG (${h.n})` };
  if ((h = hit(cfg.ex.agency))) return { excluded: true, reason: `Agency / media (${h.n})` };

  const company = matchCompany(cfg, companyName);
  if (company) {
    const label = { 1: 'Tier 1 · B2B & critical-infra MNC', 2: 'Tier 2 · HK B2B', 3: 'Tier 3 · Large MNC' }[company.tier];
    return { excluded: false, tier: company.tier, category: label, company };
  }
  if ((h = hit(cfg.ex.recruiters)) || cfg.ex.recruiterInd.test(linkedinIndustry))
    return { excluded: false, tier: 5, category: 'Recruiter listing', reason: h ? h.n : linkedinIndustry };
  if (cfg.ex.agencyName.test(companyName) || cfg.ex.agencyInd.test(linkedinIndustry))
    return { excluded: true, reason: `Agency / media (${linkedinIndustry || 'name'})` };
  if (cfg.ex.fmcgInd.test(linkedinIndustry)) return { excluded: true, reason: `FMCG (${linkedinIndustry})` };
  return { excluded: false, tier: 4, category: 'Unclassified' };
}

export function extractRequirements(cfg, text = '') {
  const skills = [];
  for (const [name, re] of cfg.skills) if (re.test(text)) skills.push(name);
  const ym = text.match(/(\d{1,2})\s*(?:\+|or more|plus)?\s*(?:-|–|to)?\s*(\d{1,2})?\+?\s*years?/i);
  const years = ym ? (ym[2] ? `${ym[1]}–${ym[2]} yrs` : `${ym[1]}+ yrs`) : null;
  return { skills, years };
}

/** Pick the requirements / qualifications block of a JD if one exists, else whole text. */
export function requirementsBlock(text = '') {
  const m = text.match(/(requirements?|qualifications?|what you(?:'ll)? (?:bring|need)|who you are|about you|you have|skills (?:and|&) experience)[\s\S]{0,2500}/i);
  return m ? m[0] : text.slice(0, 2500);
}

export function isHongKong(loc = '') {
  return /hong kong|\bhk\b|kowloon|wan chai|quarry bay|central|tsim sha tsui|kwun tong|sha tin|tsuen wan|causeway bay|cyberport|science park/i.test(loc);
}
