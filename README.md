# HK Marketing Job Tracker

A local dashboard that finds **Marketing Manager / Digital Marketing Manager / Assistant Marketing Manager** roles in **Hong Kong**, prioritises western-HQ **B2B MNCs**, and helps you apply.

```
npm start            # dashboard at http://localhost:4321
npm run scrape       # full scan from the terminal
npm run scrape:quick # quick scan
npm run scrape:cv    # search with keywords generated from your saved CV
npm run publish      # push local scan results to GitHub (updates the hosted dashboard)
```

No dependencies are needed for the dashboard and scanner (Node 18+). Auto-fill needs Playwright (see below).

## What it does

| Part | How |
|---|---|
| **Discovery** | LinkedIn public job search (no login) with 15 keywords incl. "join us marketing", "we are hiring marketing manager". Keywords rotate between scans. |
| **Official career sites** | Adapters for Workday, Greenhouse and SmartRecruiters read the company's own job feed. 24 companies configured (Salesforce, Adobe, S&P Global, LSEG, Mastercard, PwC, Manulife, Sun Life, MongoDB, Stripe, SGS…). |
| **Other boards** | `data/manual-jobs.json`: paste jobs found elsewhere (Indeed, JobsDB, referrals). Seeded with 7 Indeed roles incl. AECOM Marketing Manager. |
| **Classification** | `config/companies.json`: about 530 companies in tiers. **Tier 1**: B2B and critical-infrastructure MNCs. This covers B2B services (Rentokil Initial, Securitas, Gallagher), data centres and digital infrastructure (Equinix, Digital Realty, Global Switch, DayOne, NTT, AirTrunk, STT GDC), power and cooling (Vertiv, Schneider, Eaton), engineering and design (AECOM, Arup, WSP, Buro Happold, Gensler), consulting, legal, TIC, enterprise software and security, and logistics. **Tier 2**: large HK-HQ B2B (PCCW/HKT, MTR, Aedas, Gammon, CLP…). **Tier 3**: other large MNCs with in-house marketing (banks, insurers, pharma, luxury, auto, travel). Companies opening or upgrading a Hong Kong office carry `hkNew`, and job ads mentioning a new HK office are tagged **New HK office**. Glassdoor is `null` (unrated) for new entries until checked. |
| **Exclusions** | `config/search.json`: marketing/PR/media agencies, FMCG, mainland-China-HQ companies. Recruiter postings are tagged so you can hide or show them. Companies the tool doesn't recognise appear as *Unclassified* (hidden by default). |
| **Per job** | Publish date, role, seniority, company, tier, Glassdoor rating (approx.), industry, HQ, extracted tech requirements (CRM, marketing automation, GA4, SEO/SEM, ABM, CMS, languages, years), full JD, apply link, LinkedIn link, company careers link. |
| **Dashboard** | Search box, filters (company type, seniority, posted date, Glassdoor >3, industry, skills, source, status), sort, CSV export, saved/applied/interview tracking, notes. |
| **CV** | Upload PDF/DOCX/TXT → parsed in the browser → match score per job + missing-skill list + a cover-letter draft. |
| **CV-tailored scan** | *My CV → Save & scan for my CV* turns your past titles, top skills and industries into LinkedIn searches (editable). Matches are tagged "CV scan" and the list sorts by CV match. Use the *CV match* filter (40/55/70%+) and *found by CV scan*. |
| **Auto-fill** | Opens the application page in a real Chromium window and fills name, email, phone, LinkedIn, location, salary and notice period, and attaches your CV. **It never submits.** You review and click Submit. |

## Enable auto-fill (one time)

```bash
npm install playwright
npx playwright install chromium
```

Then restart `npm start`. A separate browser profile in `data/browser-profile` keeps you signed in to Workday, SuccessFactors and LinkedIn between runs. You handle sign-ins and CAPTCHAs yourself.

## Hosted version (any browser): GitHub Pages

The repo includes `.github/workflows/scan.yml`, which:
1. **scans** at 08:00 and 16:00 HK time (and when you click *Run workflow* on the Actions tab; choose quick, full or cv),
2. commits `data/jobs.json` back to the repo,
3. **deploys** the dashboard to `https://<github-user>.github.io/<repo>/`.

On the hosted page:
* jobs, filters, search, JD, CV upload, match scores and cover letters all work in the browser;
* your saved/applied status, notes and CV stay **in that browser** (localStorage). Use *Sources → Export/Import my tracking* to move them between computers;
* **auto-fill and on-demand JD loading need the local app** (`npm start`) because they use your computer's browser automation;
* the *Run scan on GitHub* button opens the workflow page. GitHub's servers get rate-limited by LinkedIn and Workday more often than a home connection, so scanning locally and running `npm run publish` usually gets more results.
* CV keywords for hosted scans come from `config/cv-keywords.json`. Only the search phrases are stored there, never your CV. The local app writes this file when you save your CV; `npm run publish` uploads it.

**Privacy:** GitHub Pages on a free account requires a **public** repo. Job data and config are public; your CV, profile, statuses and notes are git-ignored and never pushed.

Preview the hosted build locally: `npm run build:site && node scripts/serve-static.js _site 4400`.

## Rate limits: please read

* **Workday** and **LinkedIn** throttle automated requests (HTTP 429). The scanner identifies itself, waits, backs off and then **skips** instead of working around the limits. Each scan picks up where the last one stopped, so coverage builds up over several scans. Running a quick scan 2–3 times a day works well. The server runs one every 12 h while it's running; set `SCAN_EVERY_HOURS=0` to turn that off.
* **JobsDB** blocks automated access, so it isn't scraped. Add good JobsDB finds to `data/manual-jobs.json`.
* **Glassdoor** can't be scraped. Ratings in `config/companies.json` are **approximate, last-known values**. Every job has a *verify* link, so correct the number in the config if it's off.

## Customise

* **Add a company:** add an entry to `config/companies.json` (`tier`, `industry`, `hq`, `glassdoor`). If it uses Workday, Greenhouse or SmartRecruiters, add an `ats` block. Examples:
  * `{"type":"workday","host":"x.wd3.myworkdayjobs.com","tenant":"x","site":"External"}`: copy these from the company's careers URL `https://x.wd3.myworkdayjobs.com/External`
  * `{"type":"greenhouse","board":"companyname"}`
  * `{"type":"smartrecruiters","id":"CompanyId"}`
* **Keywords / role filters / skills:** edit `config/search.json`.
* **Your statuses and notes** are in `data/user.json`, your profile and CV in `data/profile.json` and `data/cv/`. All of it stays on your machine.

## Related open-source projects

* **JobSpy** (`speedyapply/JobSpy`): Python scraper for LinkedIn, Indeed, Glassdoor and Google Jobs. This tool's LinkedIn approach follows the same public endpoints. Use it if you want Indeed/Glassdoor in bulk: `pip install python-jobspy`.
* **AIHawk** (`feder-cr/Jobs_Applier_AI_Agent_AIHawk`): LLM-generated tailored CVs and cover letters.
* **Simplify Copilot** (browser extension): autofill for Workday, Greenhouse, Lever and others. It works alongside this tool's Apply links.
* **career-ops / resume-matcher** style projects: ATS keyword matching. The match score here is a lightweight version of the same idea.

## Files

```
server.js                 local web server + API
scraper/run.js            scan orchestrator
scraper/sources/*.js      linkedin, workday/greenhouse/smartrecruiters adapters
scraper/classify.js       role/seniority/company-tier/exclusion/skills logic
scraper/cvKeywords.js     CV -> search keywords (also used in the browser)
.github/workflows/scan.yml scheduled scan + GitHub Pages deploy
scripts/                  build-site, publish, serve-static
apply/autofill.js         Playwright apply assist (never submits)
config/companies.json     company registry (tiers, ratings, career-site adapters)
config/search.json        keywords, exclusions, skills dictionary
data/jobs.json            scan output
data/manual-jobs.json     jobs you add by hand
public/                   dashboard (HTML/CSS/JS)
```
