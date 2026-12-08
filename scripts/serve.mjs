// Zero-dependency local web server: node scripts/serve.mjs [port]
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.argv[2]) || 5199;
const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
};

http
  .createServer((request, response) => {
    let url = decodeURIComponent(request.url.split('?')[0]);
    if (url === '/') url = '/index.html';
    const file = path.join(root, url);
    const missing = () => {
      response.writeHead(404);
      response.end('Not found');
    };
    if (!file.startsWith(root + path.sep)) return missing(); // stay inside the project
    fs.readFile(file, (error, data) => {
      if (error) return missing();
      response.writeHead(200, {
        'content-type': types[path.extname(file)] || 'application/octet-stream',
        'cache-control': 'no-store',
      });
      response.end(data);
    });
  })
  .listen(port, '127.0.0.1', () => console.log(`Maldives 3D Map: http://localhost:${port}/`));
