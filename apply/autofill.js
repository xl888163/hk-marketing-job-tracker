#!/usr/bin/env node
// Apply assist: opens the job's application page in a visible Chromium window and keeps
// pre-filling standard fields (name, email, phone, LinkedIn, location, CV upload) as you move
// through the form. It NEVER clicks Submit - you review every page and submit yourself.
//
// Setup once:  npm install playwright && npx playwright install chromium
// Run:         node apply/autofill.js <jobId>      (or click "Auto-fill" in the dashboard)
//
// A persistent browser profile (data/browser-profile) keeps you signed in to Workday,
// SuccessFactors, LinkedIn etc. between runs. Sign-ins and CAPTCHAs are yours to complete.
import path from 'node:path';
import { DATA_DIR, readJSON } from '../scraper/util.js';

const id = process.argv[2];
if (!id) { console.error('Usage: node apply/autofill.js <jobId>'); process.exit(1); }
const { chromium } = await import('playwright');
// Test hooks: HKJT_TEST_URL + HKJT_TEST_PROFILE point at a local form/profile; HKJT_HEADLESS=1 runs without a window.
const TEST_URL = process.env.HKJT_TEST_URL;
const job = TEST_URL ? { title: 'Test form', company: 'local', url: TEST_URL } : readJSON(path.join(DATA_DIR, 'jobs.json'), { jobs: [] }).jobs.find((j) => j.id === id);
if (!job) { console.error('Job not found:', id); process.exit(1); }
const prof = readJSON(process.env.HKJT_TEST_PROFILE || path.join(DATA_DIR, 'profile.json'), {});
const [first = '', ...rest] = (prof.name || '').trim().split(/\s+/);
const last = rest.join(' ');

const FIELDS = [
  { key: 'first', re: /first.?name|given.?name|forename|名/i, val: prof.firstName || first },
  { key: 'last', re: /last.?name|family.?name|surname|姓/i, val: prof.lastName || last },
  { key: 'full', re: /^(?!.*(first|last|company|user)).*(full.?name|your name|^name$|legal name)/i, val: prof.name },
  { key: 'email', re: /e-?mail/i, val: prof.email },
  { key: 'phone', re: /phone|mobile|tel(?!l)/i, val: prof.phone },
  { key: 'linkedin', re: /linkedin/i, val: prof.linkedin },
  { key: 'website', re: /website|portfolio/i, val: prof.website },
  { key: 'city', re: /^(?!.*(email|name)).*(city|location|town)/i, val: prof.city || 'Hong Kong' },
  { key: 'salary', re: /expected.?salary|salary.?expect/i, val: prof.expectedSalary },
  { key: 'notice', re: /notice.?period|availability/i, val: prof.noticePeriod },
].filter((f) => f.val);

const target = job.applyUrl || job.url || job.linkedinUrl;
console.log(`\nApply assist → ${job.title} @ ${job.company}\n${target}\n`);
console.log('The browser stays open. Navigate/sign in as needed; fields are filled as they appear.');
console.log('Nothing is submitted automatically. Close the window when you are done.\n');

const HEADLESS = process.env.HKJT_HEADLESS === '1';
const ctx = await chromium.launchPersistentContext(path.join(DATA_DIR, HEADLESS ? 'browser-profile-test' : 'browser-profile'), { headless: HEADLESS, viewport: null });
const page = ctx.pages()[0] || (await ctx.newPage());
await page.goto(target, { waitUntil: 'domcontentloaded' }).catch(() => {});

// Try once to press an obvious "Apply" button on the job page (not a submit button).
try {
  const btn = page.getByRole('button', { name: /^(apply( now| for this job)?|i'm interested)$/i }).or(page.getByRole('link', { name: /^(apply( now| for this job)?)$/i })).first();
  if (await btn.isVisible({ timeout: 4000 })) await btn.click();
} catch {}

async function fillFrame(frame) {
  const n = await frame.evaluate((fields) => {
    let filled = 0;
    const labelOf = (el) => {
      const byFor = el.id && document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
      return [el.name, el.id, el.placeholder, el.getAttribute('aria-label'), el.getAttribute('autocomplete'), el.getAttribute('data-automation-id'), byFor?.innerText, el.closest('label')?.innerText].filter(Boolean).join(' ');
    };
    const setVal = (el, v) => {
      const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, v);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      el.dataset.hkAutofilled = '1';
    };
    for (const el of document.querySelectorAll('input:not([type=hidden]):not([type=file]):not([type=checkbox]):not([type=radio]):not([type=submit]), textarea')) {
      if (el.value || el.disabled || el.readOnly || el.dataset.hkAutofilled) continue;
      const lab = labelOf(el);
      if (!lab) continue;
      const f = fields.find((x) => new RegExp(x.re, 'i').test(lab));
      if (f) { setVal(el, f.val); filled++; }
    }
    return filled;
  }, FIELDS.map((f) => ({ re: f.re.source, val: f.val }))).catch(() => 0);
  if (n) console.log(`  filled ${n} field(s)`);

  if (prof.cvPath) {
    for (const input of await frame.$$('input[type=file]')) {
      if (await input.evaluate((el) => el.dataset.hkAutofilled === '1' || el.files.length > 0).catch(() => true)) continue;
      const lab = await input.evaluate((el) => [el.name, el.id, el.accept, el.getAttribute('aria-label'), el.closest('div,section,label')?.innerText?.slice(0, 200)].join(' ')).catch(() => '');
      if (/cover/i.test(lab) && !/resume|cv/i.test(lab)) continue;
      await input.setInputFiles(prof.cvPath).then(() => input.evaluate((el) => { el.dataset.hkAutofilled = '1'; })).then(() => console.log('  attached CV')).catch(() => {});
    }
  }
}

const tick = async () => {
  for (const p of ctx.pages()) for (const fr of p.frames()) await fillFrame(fr);
};
const timer = setInterval(() => tick().catch(() => {}), 2000);
ctx.on('close', () => { clearInterval(timer); process.exit(0); });
if (HEADLESS) setTimeout(async () => {
  const p = ctx.pages()[0];
  console.log('RESULT', JSON.stringify(await p.evaluate(() => Object.fromEntries([...document.querySelectorAll('input')].map((i) => [i.name, i.type === 'file' ? [...i.files].map((f) => f.name).join(',') : i.value])))));
  await ctx.close();
}, 7000);
