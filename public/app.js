/* HK Marketing Job Tracker – dashboard logic (vanilla JS, no build step). */
(() => {
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const esc = (s = '') => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const store = {
    get: (k, d) => { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } },
    set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
  };

  const CATS = ['Tier 1 · B2B & critical-infra MNC', 'Tier 2 · HK B2B', 'Tier 3 · Large MNC', 'Unclassified', 'Recruiter listing'];
  const CAT_CLASS = { 'Tier 1 · B2B & critical-infra MNC': 'b1', 'Tier 2 · HK B2B': 'b2', 'Tier 3 · Large MNC': 'b3', Unclassified: 'b4', 'Recruiter listing': 'b5' };
  const LEVELS = ['Assistant Manager', 'Manager', 'Senior Manager', 'Director+', 'Specialist / Executive', 'Other'];
  const DEFAULTS = {
    q: '', cats: CATS.slice(0, 3), levels: ['Assistant Manager', 'Manager', 'Senior Manager'], posted: 0,
    rating: 3, ratingUnknown: true, industries: [], skills: [], status: 'active', sources: [], sort: 'date',
    minMatch: 0, cvOnly: false,
  };
  let F = { ...DEFAULTS, ...store.get('hkjt.filters', {}) };
  // migrate category labels renamed in Dec 2026
  const RENAMED = { 'Tier 1 · Western B2B MNC': CATS[0], 'Tier 3 · Western MNC': CATS[2] };
  F.cats = [...new Set((F.cats || []).map((c) => RENAMED[c] || c))];
  let DATA = { jobs: [], sources: [], techSkills: {} };
  let PROFILE = store.get('hkjt.profile', {});
  let skillRes = [];
  // STATIC = served from GitHub Pages (no local server): data comes from data/jobs.json,
  // tracking + CV live in this browser, scans run in GitHub Actions, auto-fill is local-only.
  let STATIC = false;
  const repoInfo = () => {
    const owner = location.hostname.endsWith('github.io') ? location.hostname.split('.')[0] : '';
    const repo = location.pathname.split('/').filter(Boolean)[0] || '';
    return owner && repo ? { owner, repo, url: `https://github.com/${owner}/${repo}` } : null;
  };

  // ---------- data ----------
  async function load() {
    try {
      const r = await fetch('/api/jobs', { cache: 'no-store' });
      if (!r.ok || !(r.headers.get('content-type') || '').includes('json')) throw new Error('no api');
      DATA = await r.json();
    } catch {
      STATIC = true;
      const d = await (await fetch('data/jobs.json', { cache: 'no-store' })).json();
      const user = store.get('hkjt.user', {});
      d.jobs = (d.jobs || []).filter((j) => !j.excluded).map((j) => ({ ...j, user: user[j.id] || {} }));
      DATA = d;
      applyStaticMode();
    }
    skillRes = Object.entries(DATA.techSkills || {}).map(([k, v]) => [k, new RegExp(v, 'i')]);
    $('#updated').textContent = DATA.updatedAt
      ? `${DATA.jobs.length} roles tracked · last scan ${new Date(DATA.updatedAt).toLocaleString()}`
      : 'No scan yet – click Quick scan to start';
    buildFacets();
    render();
    if (DATA.scanning) pollScan();
  }

  // ---------- CV matching ----------
  const STOP = new Set('with that this from have will your their they them into about which while where team role work able skills strong including across within experience years year must good excellent ability other more such also well related plus based using used high level working candidates candidate company business ensure support manage management managing provide develop development responsible requirements preferred'.split(' '));
  const terms = (t = '') => (t.toLowerCase().match(/[a-z][a-z+#.\-]{3,}/g) || []).filter((w) => !STOP.has(w));
  function matchInfo(job) {
    const cv = PROFILE.cvText || '';
    if (!cv) return null;
    const hit = [], miss = [];
    for (const s of job.skills || []) {
      const re = skillRes.find(([k]) => k === s)?.[1];
      (re && re.test(cv) ? hit : miss).push(s);
    }
    const jdTerms = [...new Set(terms(`${job.title} ${job.title} ${job.description || ''}`))];
    const cvSet = new Set(terms(cv));
    const overlap = jdTerms.length ? jdTerms.filter((t) => cvSet.has(t)).length / jdTerms.length : 0;
    const skillScore = hit.length + miss.length ? hit.length / (hit.length + miss.length) : 0.5;
    const titleBoost = /marketing/i.test(job.title) && /marketing/i.test(cv) ? 0.1 : 0;
    const score = Math.round(Math.min(1, skillScore * 0.55 + Math.min(1, overlap * 2.2) * 0.35 + titleBoost) * 100);
    return { score, hit, miss, hasJD: !!job.description };
  }

  // ---------- filtering ----------
  const daysAgo = (d) => (d ? (Date.now() - new Date(d).getTime()) / 864e5 : Infinity);
  const statusOf = (j) => j.user?.status || 'new';
  function filtered() {
    const q = F.q.trim().toLowerCase();
    const words = q ? q.split(/\s+/) : [];
    return DATA.jobs.filter((j) => {
      if (!F.cats.includes(j.category)) return false;
      if (!F.levels.includes(j.level)) return false;
      if (F.cvOnly && !j.cvQuery) return false;
      if (F.minMatch && (matchInfo(j)?.score ?? 0) < F.minMatch) return false;
      if (F.posted && daysAgo(j.postedDate) > F.posted) return false;
      if (F.rating) { if (j.glassdoor == null ? !F.ratingUnknown : j.glassdoor <= F.rating - (F.rating === 3 ? 0 : 0.0001)) return false; }
      if (F.industries.length && !F.industries.includes(j.industry || '—')) return false;
      if (F.skills.length && !F.skills.every((s) => (j.skills || []).includes(s))) return false;
      if (F.sources.length && !F.sources.some((s) => (j.sources || []).includes(s))) return false;
      const st = statusOf(j);
      if (F.status === 'active' && st === 'hidden') return false;
      if (F.status !== 'active' && st !== F.status) return false;
      if (words.length) {
        const hay = `${j.title} ${j.company} ${j.companyRaw || ''} ${j.industry} ${(j.skills || []).join(' ')} ${j.description || ''}`.toLowerCase();
        if (!words.every((w) => hay.includes(w))) return false;
      }
      return true;
    });
  }
  function sorted(list) {
    const by = {
      date: (a, b) => String(b.postedDate || '').localeCompare(String(a.postedDate || '')),
      match: (a, b) => (matchInfo(b)?.score ?? -1) - (matchInfo(a)?.score ?? -1),
      tier: (a, b) => (a.tier ?? 9) - (b.tier ?? 9) || by.date(a, b),
      rating: (a, b) => (b.glassdoor ?? 0) - (a.glassdoor ?? 0),
      company: (a, b) => a.company.localeCompare(b.company),
    };
    return list.slice().sort(by[F.sort] || by.date);
  }

  // ---------- facets ----------
  function checks(el, values, selected, counts, key) {
    el.innerHTML = values.map((v) => `<label><input type="checkbox" value="${esc(v)}" ${selected.includes(v) ? 'checked' : ''}/> <span>${esc(v)}</span><span class="n">${counts[v] || 0}</span></label>`).join('') || '<span class="hint">None yet</span>';
    el.onchange = () => { F[key] = $$('input:checked', el).map((i) => i.value); save(); render(); };
  }
  function count(fn) { return DATA.jobs.reduce((m, j) => { [].concat(fn(j)).forEach((k) => (m[k] = (m[k] || 0) + 1)); return m; }, {}); }
  function buildFacets() {
    checks($('#fCategory'), CATS, F.cats, count((j) => j.category), 'cats');
    checks($('#fLevel'), LEVELS, F.levels, count((j) => j.level), 'levels');
    const ic = count((j) => j.industry || '—');
    checks($('#fIndustry'), Object.keys(ic).sort(), F.industries, ic, 'industries');
    const sc = count((j) => j.skills || []);
    checks($('#fSkills'), Object.keys(sc).sort((a, b) => sc[b] - sc[a]), F.skills, sc, 'skills');
    const src = count((j) => j.sources || []);
    checks($('#fSource'), Object.keys(src), F.sources, src, 'sources');
    $('#q').value = F.q;
    $('#fRating').value = String(F.rating);
    $('#fMatch').value = String(F.minMatch || 0);
    $('#fCvOnly').checked = !!F.cvOnly;
    $('#fRatingUnknown').checked = F.ratingUnknown;
    $('#sort').value = F.sort;
    $$('#fPosted button').forEach((b) => b.classList.toggle('on', Number(b.dataset.v) === F.posted));
    $$('#fStatus button').forEach((b) => b.classList.toggle('on', b.dataset.v === F.status));
  }
  const save = () => store.set('hkjt.filters', F);

  // ---------- render ----------
  const fmtDate = (d) => (d ? new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : '—');
  function render() {
    const list = sorted(filtered());
    const all = DATA.jobs;
    const st = (s) => all.filter((j) => statusOf(j) === s).length;
    $('#stats').innerHTML = [
      ['Matching filters', list.length, () => {}],
      ['New this week', all.filter((j) => daysAgo(j.postedDate) <= 7 && F.cats.includes(j.category)).length, () => setPosted(7)],
      ['Tier 1 · B2B MNC', all.filter((j) => j.tier === 1).length, () => { F.cats = [CATS[0]]; save(); buildFacets(); render(); }],
      ['Saved', st('saved'), () => setStatus('saved')],
      ['Applied', st('applied'), () => setStatus('applied')],
    ].map(([l, v], i) => `<button class="stat" data-i="${i}"><div class="v">${v}</div><div class="l">${l}</div></button>`).join('');
    const handlers = [null, () => setPosted(7), () => { F.cats = [CATS[0]]; save(); buildFacets(); render(); }, () => setStatus('saved'), () => setStatus('applied')];
    $$('#stats .stat').forEach((b) => (b.onclick = () => handlers[b.dataset.i]?.()));

    $('#count').innerHTML = `<b>${list.length}</b> of ${all.length} roles`;
    $('#rows').innerHTML = list.map(rowHtml).join('');
    const empty = $('#empty');
    empty.hidden = list.length > 0;
    if (!list.length) empty.innerHTML = all.length
      ? '<h3>No roles match these filters</h3><p>Try widening company type or seniority, or reset filters.</p>'
      : '<h3>No jobs yet</h3><p>Run a <b>Quick scan</b> (top right) to search LinkedIn and the official career sites.</p>';
  }
  function rowHtml(j) {
    const m = matchInfo(j);
    const isNew = daysAgo(j.firstSeen) <= 2 && statusOf(j) === 'new';
    const r = j.glassdoor;
    const skills = (j.skills || []).filter((s) => !s.startsWith('Languages') && s !== 'Degree required');
    return `<tr data-id="${esc(j.id)}">
      <td class="date">${fmtDate(j.postedDate)}</td>
      <td><div class="role">${esc(j.title)}${isNew ? '<span class="new">NEW</span>' : ''}</div><div class="meta">${esc(j.level)}${j.yearsExp ? ' · ' + esc(j.yearsExp) : ''}${j.cvQuery ? ` · <span class="cvtag" title="Found by searching “${esc(j.cvQuery)}”">CV scan</span>` : ''}${j.poster ? ` · <span class="cvtag" title="Hiring post by ${esc(j.poster.name)}">Hiring post</span>` : ''}${j.newHkOffice ? ` · <span class="cvtag newhk" title="${esc(j.newHkOffice)}">New HK office</span>` : ''}</div></td>
      <td><div class="company">${esc(j.company)}</div><span class="badge ${CAT_CLASS[j.category] || 'b4'}">${esc(j.category)}</span></td>
      <td class="num">${r != null ? `<span class="rating ${r <= 3 ? 'low' : ''}">${r.toFixed(1)}<small>approx.</small></span>` : '<span class="hint">—</span>'}</td>
      <td class="ind">${esc(j.industry || '—')}${j.hq ? `<div class="meta">HQ ${esc(j.hq)}</div>` : ''}</td>
      <td><div class="chips">${skills.slice(0, 5).map((s) => `<span class="chip ${m ? (m.hit.includes(s) ? 'hit' : 'miss') : ''}">${esc(s)}</span>`).join('')}${skills.length > 5 ? `<span class="chip">+${skills.length - 5}</span>` : ''}${!j.description ? '<span class="hint">JD not loaded</span>' : ''}</div></td>
      <td class="num">${m ? `<span class="match ${m.score >= 70 ? 'hi' : m.score >= 45 ? 'mid' : 'lo'}">${m.score}%</span>` : '<span class="hint" title="Upload your CV to see match scores">—</span>'}</td>
      <td class="acts"><button class="icon ${statusOf(j) === 'saved' ? 'on' : ''}" data-act="save" title="Save">★</button></td>
    </tr>`;
  }
  function setPosted(v) { F.posted = v; save(); buildFacets(); render(); }
  function setStatus(v) { F.status = v; save(); buildFacets(); render(); }

  // ---------- detail drawer ----------
  let openId = null;
  function openJob(id) {
    const j = DATA.jobs.find((x) => x.id === id);
    if (!j) return;
    openId = id;
    const m = matchInfo(j);
    const st = statusOf(j);
    const apply = j.applyUrl || j.url || j.linkedinUrl;
    const gd = `https://www.glassdoor.com/Search/results.htm?keyword=${encodeURIComponent(j.company)}`;
    const notSeen = DATA.updatedAt && j.lastSeen && new Date(j.lastSeen) < new Date(DATA.updatedAt) - 36e5;
    $('#drawer').innerHTML = `
      <div class="d-head">
        <button class="x" data-close aria-label="Close">×</button>
        <h2>${esc(j.title)}</h2>
        <div class="meta" style="margin-top:4px">${esc(j.company)}${j.companyRaw && j.companyRaw !== j.company ? ` (${esc(j.companyRaw)})` : ''} · ${esc(j.location || 'Hong Kong')} · <span class="badge ${CAT_CLASS[j.category] || 'b4'}">${esc(j.category)}</span></div>
      </div>
      <div class="d-body">
        ${j.poster ? `<div class="poster"><span>Hiring post by</span> <a href="${esc(j.poster.url)}" target="_blank" rel="noopener"><b>${esc(j.poster.name)}</b></a>${j.poster.headline ? ` · ${esc(j.poster.headline)}` : ''}<div class="hint">Tip: comment or message the poster directly – mention the role and attach your CV.</div></div>` : ''}
        ${notSeen ? '<div class="warn-box">Not seen in the latest scan – the posting may have closed.</div>' : ''}
        <div class="kv">
          <div><span>Posted</span><b>${j.postedDate ? new Date(j.postedDate).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '—'}</b></div>
          <div><span>Seniority</span><b>${esc(j.level)}${j.seniority ? ` · ${esc(j.seniority)}` : ''}</b></div>
          <div><span>Experience</span><b>${esc(j.yearsExp || '—')}</b></div>
          <div><span>Industry</span><b>${esc(j.industry || '—')}</b></div>
          <div><span>HQ</span><b>${esc(j.hq || '—')}</b></div>
          <div><span>Glassdoor</span><b>${j.glassdoor != null ? j.glassdoor.toFixed(1) + ' (approx.)' : '—'}</b> <a href="${gd}" target="_blank" rel="noopener">verify</a></div>
        </div>
        <div class="links">
          <a class="btn primary" href="${esc(apply)}" target="_blank" rel="noopener">Apply ↗</a>
          ${STATIC ? '' : '<button class="btn" data-autofill>Auto-fill application</button>'}
          ${j.linkedinUrl ? `<a class="btn" href="${esc(j.linkedinUrl)}" target="_blank" rel="noopener">LinkedIn post ↗</a>` : ''}
          ${j.careersUrl ? `<a class="btn" href="${esc(j.careersUrl)}" target="_blank" rel="noopener">Company careers ↗</a>` : `<a class="btn" href="https://www.google.com/search?q=${encodeURIComponent(j.company + ' careers Hong Kong ' + j.title)}" target="_blank" rel="noopener">Find on company site ↗</a>`}
          <button class="btn" data-cover>Copy cover letter draft</button>
        </div>
        <div class="statusbar">${['new', 'saved', 'applied', 'interview', 'rejected', 'hidden'].map((s) => `<button class="btn sm ${st === s ? 'primary' : ''}" data-status="${s}">${s[0].toUpperCase() + s.slice(1)}</button>`).join('')}</div>
        <div class="sec"><h3>CV match</h3>${m ? `
          <p style="margin:0 0 8px"><span class="match ${m.score >= 70 ? 'hi' : m.score >= 45 ? 'mid' : 'lo'}" style="font-size:20px">${m.score}%</span> ${m.hasJD ? '' : '<span class="hint">(based on title only – load the JD for a better score)</span>'}</p>
          <div class="chips" style="max-width:none">${m.hit.map((s) => `<span class="chip hit">✓ ${esc(s)}</span>`).join('')}${m.miss.map((s) => `<span class="chip miss">✗ ${esc(s)}</span>`).join('')}</div>
          ${m.miss.length ? `<p class="hint" style="margin-top:8px">Missing from your CV: ${m.miss.map(esc).join(', ')} – mention these if you have the experience.</p>` : ''}`
          : '<p class="hint">Upload your CV (My CV, top right) to score this role and see skill gaps.</p>'}</div>
        <div class="sec"><h3>Technical requirements</h3><div class="chips" style="max-width:none">${(j.skills || []).map((s) => `<span class="chip">${esc(s)}</span>`).join('') || '<span class="hint">None detected yet</span>'}</div></div>
        <div class="sec"><h3>Job description</h3>${j.description ? `<div class="jd">${esc(j.description)}</div>` : `<p class="hint">Not loaded yet.</p>${j.linkedinId && !STATIC ? '<button class="btn" data-loadjd>Load JD from LinkedIn</button>' : j.linkedinUrl ? `<a class="btn" href="${esc(j.linkedinUrl)}" target="_blank" rel="noopener">Read JD on LinkedIn ↗</a>` : ''}`}</div>
        <div class="sec"><h3>My notes</h3><textarea rows="4" data-notes placeholder="Referral contacts, interview dates, salary info…">${esc(j.user?.notes || '')}</textarea></div>
        <p class="hint">Sources: ${(j.sources || []).join(', ')} · first seen ${fmtDate(j.firstSeen)} · id ${esc(j.id)}</p>
      </div>`;
    $('#drawer').hidden = false; $('#scrim').hidden = false;
  }
  function closeJob() { $('#drawer').hidden = true; $('#scrim').hidden = true; openId = null; }

  async function patchUser(id, body) {
    const j = DATA.jobs.find((x) => x.id === id);
    j.user = { ...(j.user || {}), ...body, updatedAt: new Date().toISOString() };
    if (STATIC) { const u = store.get('hkjt.user', {}); u[id] = j.user; store.set('hkjt.user', u); return; }
    await fetch(`/api/jobs/${encodeURIComponent(id)}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  }

  function coverLetter(j) {
    const m = matchInfo(j);
    const name = PROFILE.name || '[Your name]';
    const strengths = (m?.hit?.length ? m.hit : (j.skills || []).slice(0, 4)).filter((s) => !s.startsWith('Languages') && s !== 'Degree required').slice(0, 4);
    return `Dear Hiring Team at ${j.company},

I am writing to apply for the ${j.title} position in Hong Kong. With my background in B2B and digital marketing, I am excited by the opportunity to help ${j.company} grow its presence in the ${j.industry ? j.industry.toLowerCase() : 'Hong Kong'} market.

In my previous roles I have led integrated campaigns from strategy to execution${strengths.length ? `, with hands-on experience in ${strengths.join(', ').toLowerCase()}` : ''}. I focus on building measurable pipeline, aligning closely with sales teams, and translating complex solutions into clear value propositions for business decision-makers.

[Add 1–2 specific achievements with numbers, e.g. "grew marketing-sourced pipeline by 35% in 12 months".]

I would welcome the chance to discuss how I can contribute to ${j.company}'s marketing goals. Thank you for your time and consideration.

Yours sincerely,
${name}${PROFILE.phone ? '\n' + PROFILE.phone : ''}${PROFILE.email ? '\n' + PROFILE.email : ''}`;
  }

  $('#drawer').addEventListener('click', async (e) => {
    const t = e.target.closest('button');
    if (!t || !openId) return;
    const j = DATA.jobs.find((x) => x.id === openId);
    if (t.matches('[data-close]')) return closeJob();
    if (t.dataset.status) { await patchUser(openId, { status: t.dataset.status, ...(t.dataset.status === 'applied' ? { appliedAt: new Date().toISOString() } : {}) }); openJob(openId); render(); toast(`Marked as ${t.dataset.status}`); }
    if (t.matches('[data-cover]')) { await navigator.clipboard.writeText(coverLetter(j)).catch(() => {}); toast('Cover letter draft copied – personalise before sending'); }
    if (t.matches('[data-loadjd]')) {
      t.disabled = true; t.textContent = 'Loading…';
      const r = await fetch(`/api/jobs/${encodeURIComponent(openId)}/detail`, { method: 'POST' });
      const d = await r.json();
      if (!r.ok) { toast(d.error || 'Could not load'); t.disabled = false; t.textContent = 'Load JD from LinkedIn'; return; }
      Object.assign(j, d); openJob(openId); render();
    }
    if (t.matches('[data-autofill]')) {
      if (!PROFILE.name || !PROFILE.email) { toast('Add your name and email in My CV first'); return openCv(); }
      const r = await fetch(`/api/autofill/${encodeURIComponent(openId)}`, { method: 'POST' });
      const d = await r.json().catch(() => ({}));
      if (r.ok) { toast('Opening the application in a browser window – review every field, then submit yourself'); await patchUser(openId, { status: statusOf(j) === 'new' ? 'saved' : statusOf(j) }); }
      else toast(d.error || 'Auto-fill unavailable');
    }
  });
  $('#drawer').addEventListener('change', (e) => { if (e.target.matches('[data-notes]')) patchUser(openId, { notes: e.target.value }).then(() => toast('Notes saved')); });
  $('#scrim').onclick = closeJob;
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && openId) closeJob(); });

  $('#rows').addEventListener('click', async (e) => {
    const tr = e.target.closest('tr[data-id]');
    if (!tr) return;
    if (e.target.closest('[data-act=save]')) {
      const j = DATA.jobs.find((x) => x.id === tr.dataset.id);
      await patchUser(j.id, { status: statusOf(j) === 'saved' ? 'new' : 'saved' });
      return render();
    }
    openJob(tr.dataset.id);
  });

  // ---------- filters wiring ----------
  let qT;
  $('#q').addEventListener('input', (e) => { clearTimeout(qT); qT = setTimeout(() => { F.q = e.target.value; save(); render(); }, 150); });
  $('#fMatch').onchange = (e) => { F.minMatch = Number(e.target.value); save(); render(); if (F.minMatch && !PROFILE.cvText) toast('Upload your CV (My CV) to use match filtering'); };
  $('#fCvOnly').onchange = (e) => { F.cvOnly = e.target.checked; save(); render(); };
  $('#fRating').onchange = (e) => { F.rating = Number(e.target.value); save(); render(); };
  $('#fRatingUnknown').onchange = (e) => { F.ratingUnknown = e.target.checked; save(); render(); };
  $('#sort').onchange = (e) => { F.sort = e.target.value; save(); render(); };
  $('#fPosted').onclick = (e) => { const b = e.target.closest('button'); if (b) setPosted(Number(b.dataset.v)); };
  $('#fStatus').onclick = (e) => { const b = e.target.closest('button'); if (b) setStatus(b.dataset.v); };
  $('#btnReset').onclick = () => { F = { ...DEFAULTS }; save(); buildFacets(); render(); };
  $('#btnFilters').onclick = () => $('#filters').classList.toggle('open');

  $('#btnExport').onclick = () => {
    const cols = ['postedDate', 'title', 'company', 'category', 'glassdoor', 'industry', 'hq', 'level', 'yearsExp', 'skills', 'applyUrl', 'linkedinUrl', 'status', 'match'];
    const rows = sorted(filtered()).map((j) => cols.map((c) => {
      const v = c === 'skills' ? (j.skills || []).join('; ') : c === 'status' ? statusOf(j) : c === 'match' ? matchInfo(j)?.score ?? '' : c === 'applyUrl' ? j.applyUrl || j.url : j[c];
      return `"${String(v ?? '').replace(/"/g, '""')}"`;
    }).join(','));
    const blob = new Blob(['﻿' + [cols.join(','), ...rows].join('\n')], { type: 'text/csv' });
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: `hk-marketing-jobs-${new Date().toISOString().slice(0, 10)}.csv` });
    a.click();
  };

  // ---------- scanning ----------
  async function startScan(mode) {
    $('#scanMenu').hidden = true;
    if (STATIC) return;
    if (mode === 'posts') toast('A browser window will open – sign in to LinkedIn there if asked. Your password is never seen by the tracker.');
    if (mode === 'cv' && !(DATA.cvKeywords?.queries?.length)) { toast('Upload and save your CV first (My CV)'); return openCv(); }
    const r = await fetch('/api/scan', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode }) });
    if (r.status === 409) toast('A scan is already running');
    pollScan();
  }
  let pollT;
  async function pollScan() {
    clearTimeout(pollT);
    if (STATIC) return;
    const s = await (await fetch('/api/scan/status')).json();
    $('#scanbar').hidden = !s.running;
    $('#btnScan').disabled = !!s.running;
    $('#scanPhase').textContent = s.running ? `Scanning – ${s.phase}… ${s.log?.at(-1)?.slice(9) || ''}` : '';
    $('#logBody').textContent = (s.log || []).join('\n');
    if (s.running) pollT = setTimeout(pollScan, 3000);
    else if (s.finishedAt && s.finishedAt !== store.get('hkjt.lastScanSeen')) { store.set('hkjt.lastScanSeen', s.finishedAt); load(); toast('Scan finished – list updated'); }
  }
  $('#btnScan').onclick = () => (STATIC ? window.open(`${repoInfo()?.url || 'https://github.com'}/actions/workflows/scan.yml`, '_blank', 'noopener') : startScan('quick'));
  $('#btnScanMenu').onclick = (e) => { e.stopPropagation(); $('#scanMenu').hidden = !$('#scanMenu').hidden; };
  $('#scanMenu').onclick = (e) => { const b = e.target.closest('button'); if (b) startScan(b.dataset.mode); };
  document.addEventListener('click', () => ($('#scanMenu').hidden = true));
  $('#btnScanLog').onclick = () => $('#logDialog').showModal();

  $('#btnSources').onclick = () => {
    const s = DATA.sources || [];
    $('#srcBody').innerHTML = s.length ? `<table class="src-table"><thead><tr><th>Source</th><th>Type</th><th>Status</th><th>Roles</th></tr></thead><tbody>${s.map((x) => `<tr><td><a href="${esc(x.url)}" target="_blank" rel="noopener">${esc(x.name)}</a></td><td>${esc(x.type)}</td><td class="${x.status === 'ok' ? 'ok' : /rate|partial/.test(x.status) ? 'mid' : 'bad'}">${esc(x.status)}</td><td>${x.found}${x.excluded ? ` <span class="hint">(${x.excluded} excluded)</span>` : ''}</td></tr>`).join('')}</tbody></table>
      <p class="hint" style="margin-top:12px">Rate-limited sites are retried on the next scan. Add more companies or career-site adapters in <code>config/companies.json</code>.</p>` : '<p class="hint">Run a scan to see sources.</p>';
    $('#srcDialog').showModal();
  };

  // ---------- CV ----------
  function openCv() {
    $('#pName').value = PROFILE.name || ''; $('#pEmail').value = PROFILE.email || ''; $('#pPhone').value = PROFILE.phone || '';
    $('#pLinkedin').value = PROFILE.linkedin || ''; $('#pSalary').value = PROFILE.expectedSalary || ''; $('#pNotice').value = PROFILE.noticePeriod || '';
    $('#cvText').value = PROFILE.cvText || ''; $('#cvName').textContent = PROFILE.cvFileName || '';
    showCvSkills();
    showQueries();
    $('#cvDialog').showModal();
  }
  function showCvSkills() {
    const t = $('#cvText').value;
    const found = skillRes.filter(([, re]) => re.test(t)).map(([k]) => k);
    $('#cvSkills').textContent = t ? `Detected in your CV: ${found.join(', ') || 'no tracked skills yet'}` : '';
  }
  $('#cvText').addEventListener('input', showCvSkills);
  // CV search keywords (same generator the scanner uses, loaded as an ES module)
  let kwLib = null, queriesShown = '';
  const getKwLib = async () => (kwLib ||= await import(STATIC ? './lib/cvKeywords.js' : '/lib/cvKeywords.js').catch(() => null));
  async function showQueries() {
    const kw = DATA.cvKeywords;
    let qs = kw?.queries || [];
    if (STATIC && PROFILE.cvText) { const lib = await getKwLib(); if (lib) qs = store.get('hkjt.cvQueries', null) || lib.cvKeywords(PROFILE.cvText, DATA.techSkills || {}).queries; }
    queriesShown = qs.join('\n');
    $('#cvQueries').value = queriesShown;
    const ri = repoInfo();
    $('#cvQueriesHint').innerHTML = STATIC
      ? `Scans run on GitHub. To use these keywords there, paste them into <a href="${ri ? ri.url + '/edit/main/config/cv-keywords.json' : '#'}" target="_blank" rel="noopener">config/cv-keywords.json</a> as the "queries" list, then run the scan workflow. Only the keywords go to GitHub – never your CV.`
      : kw?.custom ? 'Using your edited keywords. Clear the box and save to go back to automatic keywords.' : 'Generated from your past titles, skills and industries.';
    $('#btnSaveScanCv').textContent = STATIC ? 'Save & copy keywords' : 'Save & scan for my CV';
  }
  $('#btnCv').onclick = openCv;
  let pendingFile = null;

  async function parseFile(file) {
    const buf = await file.arrayBuffer();
    if (/\.pdf$/i.test(file.name)) {
      if (!window.pdfjsLib) throw new Error('PDF reader failed to load (offline?). Paste your CV text instead.');
      pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
      const pdf = await pdfjsLib.getDocument({ data: buf.slice(0) }).promise;
      let text = '';
      for (let i = 1; i <= pdf.numPages; i++) text += (await (await pdf.getPage(i)).getTextContent()).items.map((it) => it.str + (it.hasEOL ? '\n' : ' ')).join('') + '\n';
      return { text, buf };
    }
    if (/\.docx$/i.test(file.name)) {
      if (!window.mammoth) throw new Error('DOCX reader failed to load (offline?). Paste your CV text instead.');
      return { text: (await mammoth.extractRawText({ arrayBuffer: buf.slice(0) })).value, buf };
    }
    return { text: new TextDecoder().decode(buf), buf };
  }
  async function handleFile(file) {
    try {
      const { text, buf } = await parseFile(file);
      pendingFile = { name: file.name, buf };
      $('#cvText').value = text.trim();
      $('#cvName').textContent = file.name;
      const email = text.match(/[\w.+-]+@[\w-]+\.[\w.]+/)?.[0];
      const phone = text.match(/(?:\+?852[\s-]?)?[5-9]\d{3}[\s-]?\d{4}/)?.[0];
      const li = text.match(/(?:https?:\/\/)?(?:[a-z]{2,3}\.)?linkedin\.com\/in\/[\w-]+/i)?.[0];
      const firstLine = text.trim().split('\n').map((l) => l.trim()).find((l) => /^[A-Za-z][A-Za-z .'-]{2,40}$/.test(l) && l.split(' ').length <= 5);
      if (email && !$('#pEmail').value) $('#pEmail').value = email;
      if (phone && !$('#pPhone').value) $('#pPhone').value = phone;
      if (li && !$('#pLinkedin').value) $('#pLinkedin').value = li.startsWith('http') ? li : 'https://' + li;
      if (firstLine && !$('#pName').value) $('#pName').value = firstLine;
      showCvSkills();
    } catch (err) { toast(err.message); }
  }
  $('#cvFile').onchange = (e) => e.target.files[0] && handleFile(e.target.files[0]);
  const drop = $('#drop');
  ['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('over'); }));
  drop.addEventListener('drop', (e) => e.dataTransfer.files[0] && handleFile(e.dataTransfer.files[0]));

  $('#btnSaveScanCv').onclick = async (e) => { e.preventDefault(); await saveProfile(true); };
  $('#btnSaveCv').onclick = async (e) => { e.preventDefault(); await saveProfile(false); };
  async function saveProfile(andScan) {
    PROFILE = { ...PROFILE, name: $('#pName').value.trim(), email: $('#pEmail').value.trim(), phone: $('#pPhone').value.trim(), linkedin: $('#pLinkedin').value.trim(), expectedSalary: $('#pSalary').value.trim(), noticePeriod: $('#pNotice').value.trim(), cvText: $('#cvText').value };
    const body = { ...PROFILE };
    if (pendingFile) {
      PROFILE.cvFileName = body.cvFileName = pendingFile.name;
      const bytes = new Uint8Array(pendingFile.buf); let bin = '';
      for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      body.cvBase64 = btoa(bin);
      pendingFile = null;
    }
    store.set('hkjt.profile', PROFILE);
    const edited = $('#cvQueries').value.trim() !== queriesShown.trim();
    const queries = $('#cvQueries').value.split('\n').map((q) => q.trim()).filter(Boolean);
    if (STATIC) {
      if (edited) store.set('hkjt.cvQueries', queries.length ? queries : null);
      if (andScan) {
        const lib = await getKwLib();
        const qs = queries.length ? queries : lib ? lib.cvKeywords(PROFILE.cvText, DATA.techSkills || {}).queries : [];
        await navigator.clipboard.writeText(JSON.stringify({ queries: qs, custom: true }, null, 2)).catch(() => {});
        toast('Keywords copied – paste into config/cv-keywords.json on GitHub, then run the scan');
      }
    } else {
      const r = await fetch('/api/profile', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then((x) => x.json()).catch(() => ({}));
      if (r.cvKeywords) DATA.cvKeywords = r.cvKeywords;
      if (edited) DATA.cvKeywords = await fetch('/api/cv-keywords', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ queries }) }).then((x) => x.json());
    }
    $('#cvDialog').close();
    toast(andScan && !STATIC ? 'Profile saved – scanning for jobs that fit your CV…' : 'Profile saved – match scores updated');
    render();
    if (andScan && !STATIC) { await startScan('cv'); F.sort = 'match'; save(); buildFacets(); render(); }
  }

  // ---------- export / import my tracking ----------
  $('#btnExportMine').onclick = () => {
    const user = Object.fromEntries(DATA.jobs.filter((j) => j.user && Object.keys(j.user).length).map((j) => [j.id, j.user]));
    const blob = new Blob([JSON.stringify({ exportedAt: new Date().toISOString(), user, profile: PROFILE, cvQueries: store.get('hkjt.cvQueries', null) }, null, 2)], { type: 'application/json' });
    Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: 'hk-job-tracking.json' }).click();
  };
  $('#importMine').onchange = async (e) => {
    const f = e.target.files[0]; if (!f) return;
    try {
      const d = JSON.parse(await f.text());
      for (const [id, u] of Object.entries(d.user || {})) if (DATA.jobs.some((j) => j.id === id)) await patchUser(id, u);
      if (d.profile?.cvText) { PROFILE = { ...PROFILE, ...d.profile }; store.set('hkjt.profile', PROFILE); }
      if (d.cvQueries) store.set('hkjt.cvQueries', d.cvQueries);
      toast(`Imported tracking for ${Object.keys(d.user || {}).length} jobs`); render();
    } catch { toast('Could not read that file'); }
    e.target.value = '';
  };

  function applyStaticMode() {
    document.body.classList.add('static');
    $('#btnScan').textContent = 'Run scan on GitHub ↗';
    $('#btnScan').title = 'Opens the GitHub Actions scan workflow – click "Run workflow"';
    $('#btnScanMenu').hidden = true;
    $('#scanbar').hidden = true;
  }

  // ---------- misc ----------
  let toastT;
  function toast(msg) { const t = $('#toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => (t.hidden = true), 3500); }

  // Load profile from server if browser storage is empty (e.g. new browser)
  if (!PROFILE.cvText && location.hostname.match(/^(localhost|127\.0\.0\.1)$/)) fetch('/api/profile').then((r) => r.json()).then((p) => { if (p.cvText) { PROFILE = p; store.set('hkjt.profile', p); render(); } }).catch(() => {});
  load();
})();
