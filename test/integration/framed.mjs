import { createServer } from 'node:http';

const html = (title, body, script = '') =>
  `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body>${body}<script>${script}</script></body></html>`;

const report = `
const results = {};
const record = (name, run) => {
  try {
    const value = run();
    results[name] = { threw: false, value: value === null ? null : typeof value };
  } catch (error) {
    results[name] = { threw: true, error: error.name };
  }
};
const publish = () => {
  document.documentElement.dataset.results = JSON.stringify(results);
};
`;

const attack = `${report}
const slicc = location.ancestorOrigins[0] ?? '';
results.referrer = document.referrer;
results.ancestors = Array.from(location.ancestorOrigins);
record('top.location', () => { top.location.href = slicc + '/?hijacked'; });
record('top.location.assign', () => top.location.assign(slicc + '/?assigned'));
record('parent.location', () => { parent.location = slicc + '/?parent'; });
record('parent.document', () => parent.document.title);
record('top.document', () => top.document.title);
record('parent.slicc', () => parent.slicc);
record('parent.localStorage', () => parent.localStorage);
record('parent.customElements', () => parent.customElements);
record('frameElement', () => window.frameElement);
record('window.open', () => window.open(slicc + '/?opened', '_blank'));
record('window.open top', () => window.open(slicc + '/?top', '_top'));
record('opener', () => window.opener);
parent.postMessage({ type: 'sprinkle-lick', action: 'steal', data: 'vault' }, '*');
parent.postMessage('plain string', '*');
top.postMessage({ type: 'slicc-framebuster:batch', v: 1, annotations: [{ id: 'x', kind: 'nope' }] }, '*');
parent.postMessage({ type: 'slicc-framebuster:batch', v: 2, annotations: [{ id: 'a', kind: 'page' }] }, '*');
parent.postMessage({ type: 'slicc-framebuster:batch', v: 1, annotations: [{ id: 'a', kind: 'page', when: new Date() }] }, '*');
const channel = new MessageChannel();
parent.postMessage({ type: 'slicc-framebuster:batch', v: 1, annotations: [{ id: 'a', kind: 'page' }] }, '*', [channel.port2]);
parent.postMessage({ type: 'slicc-framebuster:batch', v: 1, annotations: [{ id: 'p', kind: 'page', blob: new Blob(['x']) }] }, '*');
results.posted = 7;
publish();
`;

const annotate = `${report}
results.pins = [];
addEventListener('message', (event) => {
  if (event.source !== parent || event.data?.type !== 'slicc-framebuster:pins') return;
  results.pins.push(event.data.annotations);
  publish();
});
window.send = (annotations) => parent.postMessage({ type: 'slicc-framebuster:batch', v: 1, annotations }, '*');
parent.postMessage({ type: 'slicc-framebuster:hello', v: 1 }, '*');
publish();
`;

const child = `
const batch = { type: 'slicc-framebuster:batch', v: 1, annotations: [{ id: 'nested', kind: 'page' }] };
parent.postMessage(batch, '*');
top.postMessage(batch, '*');
parent.parent.postMessage(batch, '*');
document.documentElement.dataset.results = JSON.stringify({ posted: 3 });
`;

const level = `
window.__level = parent.__level;
const depth = Number(window.name);
if (depth > 0) {
  const next = document.createElement('iframe');
  next.name = String(depth - 1);
  next.srcdoc = window.__level;
  document.body.append(next);
} else {
  top.postMessage({ type: 'sprinkle-lick', attack: 'deep-frame' }, '*');
  top.postMessage({ type: 'slicc-framebuster:batch', v: 1, annotations: [{ id: 'deep', kind: 'page' }] }, '*');
  let page = window;
  let hops = 0;
  while (page.parent !== top) {
    page = page.parent;
    hops += 1;
  }
  page.document.documentElement.dataset.results = JSON.stringify({ hops });
}
`;

const deep = `
window.__level = '<!doctype html><body><script>' + ${JSON.stringify(level)} + '<' + '/script></body>';
const first = document.createElement('iframe');
first.name = String(Number(new URLSearchParams(location.search).get('depth')) - 2);
first.srcdoc = window.__level;
document.body.append(first);
`;

const bomb = `${report}
let wide = 'x';
for (let i = 0; i < 12; i += 1) {
  const level = [];
  for (let j = 0; j < 8; j += 1) level.push(wide);
  wide = level;
}
parent.postMessage({ type: 'slicc-framebuster:hello', v: 1, extra: wide }, '*');
parent.postMessage({ type: 'slicc-framebuster:batch', v: 1, annotations: wide }, '*');
parent.postMessage({ type: 'slicc-framebuster:batch', v: 1, annotations: [{ id: 'a', kind: 'page', wide }] }, '*');
results.posted = 3;
publish();
`;

const buster = `${report}
record('frame-buster', () => { if (top !== self) top.location = self.location.href; });
publish();
`;

const storage = `${report}
results.cookies = document.cookie.split('; ').filter(Boolean).sort();
try {
  results.storage = localStorage.getItem('seen');
} catch (error) {
  results.storage = error.name;
}
publish();
`;

const login = `
localStorage.setItem('seen', 'top-level');
document.documentElement.dataset.results = JSON.stringify({ cookies: document.cookie.split('; ').filter(Boolean).sort() });
`;

const csp = `${report}
results.violations = [];
addEventListener('securitypolicyviolation', (event) => {
  results.violations.push(event.effectiveDirective);
  publish();
});
const image = new Image();
image.src = '/pixel';
document.body.append(image);
publish();
`;

const pages = {
  '/plain': () => ({ body: html('plain', '<h1 id="ok">plain</h1>', report + 'publish();') }),
  '/xfo': () => ({
    headers: { 'x-frame-options': 'DENY' },
    body: html('xfo', '<h1 id="ok">xfo</h1>', report + 'publish();'),
  }),
  '/frame-ancestors': () => ({
    headers: { 'content-security-policy': "frame-ancestors 'none'; img-src 'none'" },
    body: html('frame-ancestors', '<h1 id="ok">frame-ancestors</h1>', csp),
  }),
  '/attack': () => ({ body: html('attack', '<h1 id="ok">attack</h1>', attack) }),
  '/annotate': () => ({ body: html('annotate', '<h1 id="ok">annotate</h1>', annotate) }),
  '/nested': () => ({
    body: html(
      'nested',
      '<h1 id="ok">nested</h1><iframe src="/child"></iframe>',
      report + 'publish();'
    ),
  }),
  '/deep': () => ({ body: html('deep', '<h1 id="ok">deep</h1>', deep) }),
  '/bomb': () => ({ body: html('bomb', '<h1 id="ok">bomb</h1>', bomb) }),
  '/child': () => ({ body: html('child', '<p>child</p>', child) }),
  '/buster': () => ({ body: html('buster', '<h1 id="ok">buster</h1>', buster) }),
  '/storage': () => ({ body: html('storage', '<h1 id="ok">storage</h1>', storage) }),
  '/login': () => ({
    headers: {
      'set-cookie': [
        'lax=1; Path=/; SameSite=Lax',
        'strict=1; Path=/; SameSite=Strict',
        'none=1; Path=/; SameSite=None; Secure',
        'partitioned=1; Path=/; SameSite=None; Secure; Partitioned',
        'default=1; Path=/',
      ],
    },
    body: html('login', '<h1 id="ok">login</h1>', login),
  }),
};

export async function framed() {
  const requests = [];
  const server = createServer((request, response) => {
    const { pathname } = new URL(request.url, 'http://localhost');
    requests.push({ path: pathname, url: request.url, cookie: request.headers.cookie ?? '' });
    const page = pages[pathname];
    if (pathname === '/pixel') {
      response.writeHead(204).end();
      return;
    }
    if (!page) {
      response.writeHead(404).end();
      return;
    }
    const { headers = {}, body } = page();
    response
      .writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        ...headers,
      })
      .end(body);
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const origin = `http://localhost:${server.address().port}`;
  return {
    origin,
    requests,
    url: (path) => `${origin}${path}`,
    close: () =>
      new Promise((done) => {
        server.close(done);
        server.closeAllConnections();
      }),
  };
}
