#!/usr/bin/env node
// Preview the GitHub Pages build locally, exactly as it will be hosted (no API, static files only).
// Usage: node scripts/serve-static.js [dir=_preview] [port=4400]
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const dir = path.resolve(process.argv[2] || '_preview');
const port = Number(process.env.PORT || process.argv[3] || 4400);
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.json': 'application/json' };

http.createServer((req, res) => {
  let p = path.normalize(path.join(dir, decodeURIComponent(new URL(req.url, 'http://x').pathname)));
  if (!p.startsWith(dir)) { res.writeHead(403); return res.end(); }
  if (fs.existsSync(p) && fs.statSync(p).isDirectory()) p = path.join(p, 'index.html');
  if (!fs.existsSync(p)) { res.writeHead(404, { 'Content-Type': 'text/html' }); return res.end('<h1>404</h1>'); }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(p)] || 'application/octet-stream' });
  fs.createReadStream(p).pipe(res);
}).listen(port, () => console.log(`Static preview: http://localhost:${port}/`));
