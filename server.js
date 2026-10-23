'use strict';
// Local preview server for the CRM front end (production runs on Vercel).
//   npm run dev       -> uses public/config.js (built from .env by scripts/build-config.js)
//   npm run dev:mock  -> in-browser demo data, no Supabase needed

const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.PORT) || 4300;
const MOCK = process.argv.includes('--mock');
const PUBLIC_DIR = path.join(__dirname, 'public');

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.webp': 'image/webp', '.webmanifest': 'application/manifest+json',
};

http.createServer((req, res) => {
  const { pathname } = new URL(req.url, 'http://localhost');
  // API functions (Vercel runs these in production): /api/<name> -> api/<name>.js
  const api = pathname.match(/^\/api\/([a-z-]+)$/);
  if (api && !MOCK && fs.existsSync(path.join(__dirname, 'api', `${api[1]}.js`))) {
    return require(`./api/${api[1]}.js`)(req, res).catch(err => { res.statusCode = 500; res.end(JSON.stringify({ error: err.message })); });
  }
  if (MOCK && pathname === '/config.js') {
    res.writeHead(200, { 'Content-Type': MIME['.js'], 'Cache-Control': 'no-cache' });
    return res.end('window.CRM_CONFIG = { mock: true };\n' + fs.readFileSync(path.join(__dirname, 'tools', 'mock-backend.js'), 'utf8'));
  }
  const rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^\/+/, '');
  const file = path.resolve(PUBLIC_DIR, rel);
  if (!file.startsWith(PUBLIC_DIR + path.sep)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(buf);
  });
}).listen(PORT, '127.0.0.1', () => {
  console.log(`Partner CRM ${MOCK ? '(mock data) ' : ''}at http://localhost:${PORT}`);
});
