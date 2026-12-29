import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { watch } from 'node:fs';

const types = { html: 'text/html', css: 'text/css', js: 'text/javascript', woff2: 'font/woff2' };
const open = new Set();
let timer;
watch(new URL('src/', import.meta.url), () => {
  clearTimeout(timer);
  timer = setTimeout(() => { for (const page of open) page.write('data: reload\n\n'); }, 120);
});

createServer(async (req, res) => {
  const { pathname } = new URL(req.url, 'http://localhost');
  if (pathname === '/changes') {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    open.add(res);
    req.on('close', () => open.delete(res));
    return;
  }
  const name = pathname === '/' ? 'index.html' : pathname.slice(1);
  try {
    const body = await readFile(new URL(name, import.meta.url));
    res.writeHead(200, { 'content-type': types[name.split('.').pop()] ?? 'text/plain', 'cache-control': 'no-store' });
    res.end(body);
  } catch {
    res.writeHead(404).end();
  }
}).listen(Number(process.env.PORT ?? 3000), 'localhost');
