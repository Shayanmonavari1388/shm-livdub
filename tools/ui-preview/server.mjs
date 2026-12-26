/**
 * Static file server for UI preview only.
 * It serves extension/ over HTTP, and two /preview/* routes that inject the
 * chrome API mock so the pages can be reviewed without Chrome. This file is
 * not part of the extension.
 */
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, extname, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..', 'extension');
const port = Number(process.env.PORT || 3000);

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
};

function send(response, status, body, type = 'text/plain; charset=utf-8') {
  response.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  response.end(body);
}

async function previewPage(response, page) {
  const [folder, file] = page.split('/');
  try {
    const html = await readFile(join(root, folder, file), 'utf8');
    const injected = html
      .replace('<head>', `<head>\n    <base href="/${folder}/" />`)
      .replace(
        '<script type="module"',
        '<script type="module" src="/mock-chrome.js"></script>\n    <script type="module"',
      );
    send(response, 200, injected, TYPES['.html']);
  } catch {
    send(response, 404, 'page not found');
  }
}

const server = createServer(async (request, response) => {
  const url = new URL(request.url, 'http://localhost');
  let pathname = decodeURIComponent(url.pathname);

  if (pathname === '/') pathname = '/preview/popup';
  if (pathname === '/preview/popup') return previewPage(response, 'popup/popup.html');
  if (pathname === '/preview/options') return previewPage(response, 'options/options.html');
  if (pathname === '/mock-chrome.js' || pathname === '/engine-fixture.js') {
    try {
      const body = await readFile(join(here, pathname.slice(1)));
      return send(response, 200, body, TYPES['.js']);
    } catch {
      return send(response, 404, 'mock not found');
    }
  }

  const safe = normalize(pathname).replace(/^(\.\.[/\\])+/, '');
  const file = join(root, safe);
  try {
    const data = await readFile(file);
    send(response, 200, data, TYPES[extname(file)] || 'application/octet-stream');
  } catch {
    send(response, 404, 'not found');
  }
});

server.listen(port, '0.0.0.0', () => {
  console.log(`UI preview on http://0.0.0.0:${port}/preview/popup`);
});
