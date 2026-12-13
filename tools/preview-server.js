// Serveur d'aperçu local sans cache : http://localhost:4173/apercu.html
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
const root = path.resolve('app');
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.json': 'application/json', '.webmanifest': 'application/manifest+json' };
http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p.endsWith('/')) p += 'index.html';
  const f = path.join(root, p);
  if (!f.startsWith(root) || !fs.existsSync(f)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'content-type': types[path.extname(f)] || 'text/plain', 'cache-control': 'no-store' });
  fs.createReadStream(f).pipe(res);
}).listen(4173, '127.0.0.1', () => console.log('Aperçu : http://localhost:4173/apercu.html'));
