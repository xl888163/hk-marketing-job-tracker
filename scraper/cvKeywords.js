// Turns CV text into job-search queries: your past/target titles, your strongest skills and your industries.
// Only these derived queries are stored (config/cv-keywords.json) – never the CV itself.

const TITLE_RE = /\b((?:senior |sr\.? |assistant |asst\.? |associate |regional |group |head of )?(?:(?:digital|b2b|product|brand|field|regional|growth|content|integrated|corporate|crm|partner|channel|trade|performance|event|events|customer|lifecycle|demand generation|marketing communications|marcom)\s+)*(?:marketing(?: (?:and|&) communications)?|brand|marcom|communications)\s+(?:manager|lead|specialist|executive|director|officer))\b/gi;

const SKILL_QUERIES = {
  'ABM / demand gen': 'demand generation marketing manager',
  'Marketing automation': 'marketing automation manager',
  'SEO / SEM': 'SEO SEM marketing manager',
  'Paid social': 'performance marketing manager',
  'Events / trade shows': 'event marketing manager',
  'PR / comms': 'marketing communications manager',
  CRM: 'CRM marketing manager',
  'E-commerce': 'ecommerce marketing manager',
  'Social media': 'social media marketing manager',
  Analytics: 'marketing analytics manager',
  'CMS / web': 'digital marketing manager website',
};

const INDUSTRIES = [
  ['security', /\bsecurity\b|surveillance|guarding/i],
  ['facility management', /facilit(y|ies) management|hygiene|pest control|cleaning services/i],
  ['engineering', /engineering|infrastructure|construction|consultancy/i],
  ['SaaS', /\bsaas\b|software|cloud/i],
  ['technology', /\btechnology\b|\bIT services\b|\bICT\b/i],
  ['logistics', /logistics|supply chain|freight/i],
  ['insurance', /insurance|broker/i],
  ['real estate', /real estate|property|properties/i],
  ['fintech', /fintech|payments?\b/i],
  ['healthcare', /healthcare|medical|pharma/i],
  ['professional services', /professional services|advisory|consulting/i],
];

const tidy = (t) => t.toLowerCase().replace(/\s+/g, ' ').replace(/^sr\.? /, 'senior ').replace(/^asst\.? /, 'assistant ').trim();

export function cvKeywords(cvText = '', techSkills = {}) {
  const text = cvText || '';
  const counts = {};
  for (const m of text.matchAll(TITLE_RE)) {
    const t = tidy(m[1]);
    if (/executive|officer/.test(t) && !/manager/.test(t)) continue; // too junior as a target
    counts[t] = (counts[t] || 0) + 1;
  }
  const titles = Object.entries(counts).sort((a, b) => b[1] - a[1]).map(([t]) => t).slice(0, 5);

  const skills = Object.entries(techSkills)
    .filter(([k, re]) => !k.startsWith('Languages') && k !== 'Degree required' && new RegExp(re, 'i').test(text))
    .map(([k]) => k);
  const industries = INDUSTRIES.filter(([, re]) => re.test(text)).map(([n]) => n).slice(0, 4);

  const queries = [];
  const add = (q) => { q = q.trim(); if (q && !queries.includes(q)) queries.push(q); };
  titles.forEach(add);
  // A marketing-manager-level fallback so there is always something to search for.
  if (!titles.length) add('marketing manager');
  industries.forEach((i) => add(`${i} marketing manager`));
  skills.map((s) => SKILL_QUERIES[s]).filter(Boolean).forEach(add);
  return { titles, skills, industries, queries: queries.slice(0, 12) };
}
