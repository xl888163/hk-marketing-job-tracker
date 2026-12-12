#!/bin/sh
# Builds the static dashboard (GitHub Pages) into _site/
set -e
rm -rf _site
mkdir -p _site/data _site/lib
cp -R public/. _site/
cp data/jobs.json _site/data/jobs.json
cp scraper/cvKeywords.js _site/lib/cvKeywords.js
touch _site/.nojekyll
echo "Built _site/ ($(du -sh _site | cut -f1))"
