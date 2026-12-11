import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { cliHost, liftFraming } from './cli-host.mjs';
import { framed } from './framed.mjs';
import { inFrame, launch, loaded, results, rendered as shown, slicc } from './frames.mjs';

const chrome = await launch();
const site = await framed();
after(() => Promise.all([chrome.close(), site.close()]));

const rendered = (url) => shown(chrome, url);

test('the CLI host lifts only frame-ancestors and X-Frame-Options', () => {
  assert.deepEqual(
    liftFraming([
      { name: 'X-Frame-Options', value: 'DENY' },
      { name: 'Content-Security-Policy', value: "frame-ancestors 'none'; img-src 'none'" },
      { name: 'content-security-policy', value: "FRAME-ANCESTORS 'self'" },
      { name: 'Content-Security-Policy', value: "default-src 'self', frame-ancestors 'none'" },
      { name: 'Content-Type', value: 'text/html' },
    ]),
    [
      { name: 'Content-Security-Policy', value: " img-src 'none'" },
      { name: 'Content-Security-Policy', value: "default-src 'self'" },
      { name: 'Content-Type', value: 'text/html' },
    ]
  );
});

test('in CLI mode, pages that refuse framing render in a framebuster frame', async (t) => {
  const page = await slicc(chrome, t);
  const host = await cliHost(chrome, page);
  t.after(host.close);
  for (const path of ['/xfo', '/frame-ancestors']) {
    const url = site.url(`${path}?cli`);
    await page.evaluate((src) => {
      window.frame(src, window.cliHost());
    }, url);
    await loaded(page, url);
    assert.equal(await rendered(url), path.slice(1), path);
  }
  assert.deepEqual(
    host.lifts.map((lift) => lift.url),
    [site.url('/xfo?cli'), site.url('/frame-ancestors?cli')]
  );
  const csp = await results(chrome, site.url('/frame-ancestors?cli'));
  const violations = await inFrame(
    chrome,
    site.url('/frame-ancestors?cli'),
    () =>
      new Promise((done) => {
        const check = () => {
          const found = JSON.parse(document.documentElement.dataset.results).violations;
          if (found.length > 0) done(found);
          else setTimeout(check, 50);
        };
        check();
      })
  );
  assert.ok(csp);
  assert.deepEqual(violations, ['img-src']);
});

test('in CLI mode, plain iframes stay refused, on SLICC and elsewhere', async (t) => {
  const page = await slicc(chrome, t);
  const host = await cliHost(chrome, page);
  t.after(host.close);
  const url = site.url('/xfo?plain');
  await page.evaluate((src) => window.frame(src, window.cliHost()), url);
  await loaded(page, url);
  assert.equal(await rendered(url), 'xfo');
  const plain = site.url('/frame-ancestors?plain');
  await page.evaluate(
    (src) =>
      new Promise((done) => {
        window.plainFrame(src).addEventListener('load', done);
      }),
    plain
  );
  assert.equal(await rendered(plain), null);
  assert.equal(host.lifts.length, 1);
  const other = await page.tab();
  await other.goto(site.url('/plain?other'));
  await other.evaluate(
    (src) =>
      new Promise((done) => {
        const frame = document.createElement('iframe');
        frame.src = src;
        frame.addEventListener('load', done);
        document.body.append(frame);
      }),
    site.url('/xfo')
  );
  assert.equal(await rendered(site.url('/xfo')), null);
  assert.equal(host.lifts.length, 1);
});

test('in CLI mode, the host binding does not reach the framed page', async (t) => {
  const page = await slicc(chrome, t);
  const host = await cliHost(chrome, page);
  t.after(host.close);
  const url = site.url('/plain?binding');
  await page.evaluate((src) => window.frame(src, window.cliHost()), url);
  await loaded(page, url);
  assert.equal(await inFrame(chrome, url, () => typeof window.framebusterCli), 'undefined');
  assert.equal(await page.evaluate(() => typeof window.framebusterCli), 'function');
});

test('cookies and storage in a framebuster frame, off the record (measured)', async (t) => {
  const page = await slicc(chrome, t);
  const login = await page.tab();
  await login.goto(site.url('/login'));
  const top = await login.evaluate(() => JSON.parse(document.documentElement.dataset.results));
  const url = site.url('/storage?otr');
  await page.evaluate((src) => window.frame(src), url);
  const inside = await results(chrome, url);
  const sent = site.requests.find((request) => request.url === '/storage?otr').cookie;
  t.diagnostic(JSON.stringify({ top, inside, sent }));
  assert.deepEqual(top.cookies, ['default=1', 'lax=1', 'none=1', 'partitioned=1', 'strict=1']);
  assert.deepEqual(inside.cookies, ['none=1']);
  assert.equal(sent, 'none=1');
  assert.equal(inside.storage, null);
});
