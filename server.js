#!/usr/bin/env node
// Zero-dependency local server for the HK Marketing Job Tracker dashboard.
// npm start  ->  http://localhost:4321
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { ROOT, DATA_DIR, readJSON, writeJSON } from './scraper/util.js';
import { fetchLinkedInDetail } from './scraper/sources/linkedin.js';
import { loadConfig, classifyCompany, extractRequirements, requirementsBlock, levelOf } from './scraper/classify.js';
import { cvKeywords } from './scraper/cvKeywords.js';

const PORT = Number(process.env.PORT || 4321);
const SCAN_EVERY_HOURS = Number(process.env.SCAN_EVERY_HOURS ?? 12); // 0 disables auto-scan
const PUBLIC = path.join(ROOT, 'public');
const F = {
  jobs: path.join(DATA_DIR, 'jobs.json'),
  user: path.join(DATA_DIR, 'user.json'),
  status: path.join(DATA_DIR, 'scrape-status.json'),
  profile: path.join(DATA_DIR, 'profile.json'),
  cvKw: path.join(ROOT, 'config', 'cv-keywords.json'),
};
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };

let scanProc = null;
function startScan(mode = 'quick') {
  if (scanProc) return false;
  const args = ['scraper/run.js', ...(mode === 'quick' ? ['--quick'] : []), ...(mode === 'linkedin' ? ['--no-official'] : []), ...(mode === 'cv' ? ['--cv', '--no-official'] : []), ...(mode === 'posts' ? ['--posts'] : [])];
  scanProc = spawn(process.execPath, args, { cwd: ROOT, stdio: 'inherit' });
  scanProc.on('exit', () => { scanProc = null; });
  return true;
}

const send = (res, code, body, type = 'application/json') => {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
};
const readBody = (req, limit = 15e6) => new Promise((resolve, reject) => {
  let size = 0; const chunks = [];
  req.on('data', (c) => { size += c.length; if (size > limit) { reject(new Error('too large')); req.destroy(); } else chunks.push(c); });
  req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {}); } catch (e) { reject(e); } });
});

function jobsWithUser() {
  const data = readJSON(F.jobs, { jobs: [], sources: [], stats: {} });
  const user = readJSON(F.user, {});
  data.jobs = data.jobs.filter((j) => !j.excluded).map((j) => ({ ...j, user: user[j.id] || {} }));
  const st = readJSON(F.status, {});
  data.scanning = !!scanProc || (!!st.running && fs.existsSync(F.status) && Date.now() - fs.statSync(F.status).mtimeMs < 180e3);
  data.techSkills = readJSON(path.join(ROOT, 'config', 'search.json'), {}).techSkills || {};
  data.cvKeywords = readJSON(F.cvKw, null);
  return data;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const p = url.pathname;
  try {
    if (p === '/api/jobs' && req.method === 'GET') return send(res, 200, jobsWithUser());

    let m;
    if ((m = p.match(/^\/api\/jobs\/([^/]+)$/)) && req.method === 'PATCH') {
      const id = decodeURIComponent(m[1]);
      const body = await readBody(req);
      const user = readJSON(F.user, {});
      user[id] = { ...(user[id] || {}), ...body, updatedAt: new Date().toISOString() };
      writeJSON(F.user, user);
      return send(res, 200, user[id]);
    }

    // On-demand JD fetch for a LinkedIn job that has no description yet
    if ((m = p.match(/^\/api\/jobs\/([^/]+)\/detail$/)) && req.method === 'POST') {
      const id = decodeURIComponent(m[1]);
      const data = readJSON(F.jobs, { jobs: [] });
      const job = data.jobs.find((j) => j.id === id);
      if (!job) return send(res, 404, { error: 'not found' });
      if (job.description) return send(res, 200, job);
      if (!job.linkedinId) return send(res, 400, { error: 'No description source' });
      const d = await fetchLinkedInDetail(job.linkedinId);
      if (d.error) return send(res, 502, { error: d.error === 429 ? 'LinkedIn is rate-limiting right now - try again in a few minutes, or open the posting.' : `LinkedIn returned ${d.error}` });
      const cfg = loadConfig();
      Object.assign(job, Object.fromEntries(Object.entries(d).filter(([, v]) => v)), { detailTried: true });
      const cls = classifyCompany(cfg, job.companyRaw || job.company, job.linkedinIndustry);
      const req2 = extractRequirements(cfg, requirementsBlock(job.description) + '\n' + job.title + '\n' + job.description);
      Object.assign(job, { skills: req2.skills, yearsExp: req2.years, level: levelOf(cfg, job.title), excluded: !!cls.excluded, excludeReason: cls.reason || '' });
      if (!cls.company && job.linkedinIndustry) job.industry = job.linkedinIndustry;
      writeJSON(F.jobs, data);
      return send(res, 200, job);
    }

    if (p === '/api/scan' && req.method === 'POST') {
      const { mode = 'quick' } = await readBody(req);
      return send(res, startScan(mode) ? 202 : 409, { started: !!scanProc });
    }
    if (p === '/api/scan/status') {
      const st = readJSON(F.status, {});
      // also reflect a scan started from the terminal (npm run scrape) while it is still writing progress
      const fresh = fs.existsSync(F.status) && Date.now() - fs.statSync(F.status).mtimeMs < 180e3;
      return send(res, 200, { ...st, running: !!scanProc || (!!st.running && fresh) });
    }

    if (p === '/api/profile' && req.method === 'GET') {
      const prof = readJSON(F.profile, {});
      return send(res, 200, { ...prof, cvBase64: undefined, hasCvFile: !!prof.cvPath && fs.existsSync(prof.cvPath) });
    }
    if (p === '/api/profile' && req.method === 'POST') {
      const body = await readBody(req);
      const prof = readJSON(F.profile, {});
      if (body.cvBase64 && body.cvFileName) {
        const dir = path.join(DATA_DIR, 'cv');
        fs.mkdirSync(dir, { recursive: true });
        const safe = path.basename(body.cvFileName).replace(/[^\w.\- ]/g, '_');
        prof.cvPath = path.join(dir, safe);
        fs.writeFileSync(prof.cvPath, Buffer.from(body.cvBase64, 'base64'));
      }
      delete body.cvBase64;
      Object.assign(prof, body, { updatedAt: new Date().toISOString() });
      writeJSON(F.profile, prof);
      let kw = readJSON(F.cvKw, null);
      if (prof.cvText) {
        const fresh = cvKeywords(prof.cvText, readJSON(path.join(ROOT, 'config', 'search.json'), {}).techSkills || {});
        kw = { ...fresh, ...(kw?.custom ? { queries: kw.queries, custom: true } : { custom: false }), updatedAt: new Date().toISOString() };
        writeJSON(F.cvKw, kw);
      }
      return send(res, 200, { ok: true, hasCvFile: !!prof.cvPath, cvKeywords: kw });
    }

    // Edit the CV search keywords by hand (empty list = go back to automatic)
    if (p === '/api/cv-keywords' && req.method === 'POST') {
      const { queries = [] } = await readBody(req);
      const kw = readJSON(F.cvKw, {});
      const prof = readJSON(F.profile, {});
      const auto = prof.cvText ? cvKeywords(prof.cvText, readJSON(path.join(ROOT, 'config', 'search.json'), {}).techSkills || {}).queries : kw.queries || [];
      const clean = queries.map((q) => String(q).trim()).filter(Boolean).slice(0, 15);
      const next = { ...kw, queries: clean.length ? clean : auto, custom: clean.length > 0, updatedAt: new Date().toISOString() };
      writeJSON(F.cvKw, next);
      return send(res, 200, next);
    }

    // Apply assist: open the application page in a real browser and pre-fill it (never submits).
    if ((m = p.match(/^\/api\/autofill\/([^/]+)$/)) && req.method === 'POST') {
      const id = decodeURIComponent(m[1]);
      if (!readJSON(F.jobs, { jobs: [] }).jobs.some((j) => j.id === id)) return send(res, 404, { error: 'Job not found' });
      const prof = readJSON(F.profile, {});
      if (!prof.name || !prof.email) return send(res, 400, { error: 'Save your name and email in My CV first' });
      try { await import('playwright'); } catch {
        return send(res, 501, { error: 'Playwright is not installed. Run:  npm install playwright && npx playwright install chromium  then restart the server.' });
      }
      const child = spawn(process.execPath, ['apply/autofill.js', id], { cwd: ROOT, stdio: 'inherit', detached: true });
      child.unref();
      return send(res, 202, { started: true });
    }

    // Shared keyword generator for the browser (same code the scanner uses)
    if (p === '/lib/cvKeywords.js') return send(res, 200, fs.readFileSync(path.join(ROOT, 'scraper', 'cvKeywords.js')), MIME['.js']);

    // Static files
    const file = path.normalize(path.join(PUBLIC, p === '/' ? 'index.html' : p));
    if (!file.startsWith(PUBLIC)) return send(res, 403, 'forbidden', 'text/plain');
    if (fs.existsSync(file) && fs.statSync(file).isFile()) return send(res, 200, fs.readFileSync(file), MIME[path.extname(file)] || 'application/octet-stream');
    return send(res, 404, 'not found', 'text/plain');
  } catch (e) {
    return send(res, 500, { error: e.message });
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`HK Marketing Job Tracker running at http://localhost:${PORT}`);
  if (SCAN_EVERY_HOURS > 0) {
    setInterval(() => startScan('quick'), SCAN_EVERY_HOURS * 3600e3);
    console.log(`Auto quick-scan every ${SCAN_EVERY_HOURS}h while the server runs (SCAN_EVERY_HOURS=0 to disable).`);
  }
});
