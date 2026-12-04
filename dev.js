'use strict';
// Server locale per provare tutto senza Vercel:  node dev.js  →  http://localhost:3000
const http = require('http');
const fs = require('fs');
const path = require('path');

const mockup = require('./api/mockup');
const config = require('./api/config');
const PORT = process.env.PORT || 3000;

http.createServer((req, res) => {
  const url = req.url.split('?')[0];
  if (url === '/api/mockup') return mockup(req, res);
  if (url === '/api/config') return config(req, res);
  const file = path.join(__dirname, 'public', url === '/' ? 'index.html' : url);
  if (!file.startsWith(path.join(__dirname, 'public')) || !fs.existsSync(file)) { res.statusCode = 404; return res.end('Non trovato'); }
  res.setHeader('Content-Type', file.endsWith('.html') ? 'text/html; charset=utf-8' : 'application/octet-stream');
  fs.createReadStream(file).pipe(res);
}).listen(PORT, () => console.log('http://localhost:' + PORT));
