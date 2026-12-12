#!/bin/sh
# Push your latest local scan results (and config/manual jobs) to GitHub so the hosted dashboard updates.
# Personal files (CV, profile, statuses) are git-ignored and never pushed.
set -e
cd "$(dirname "$0")/.."
git add data/jobs.json data/manual-jobs.json data/*-cursor.json config/ 2>/dev/null || true
if git diff --cached --quiet; then echo "Nothing new to publish."; else git commit -m "Local scan results $(date '+%Y-%m-%d %H:%M')"; fi
git pull --rebase -X theirs origin main
git push origin main
echo "Pushed. The dashboard redeploys in about a minute."
