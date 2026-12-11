import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { EXTENSION_ID } from '@ai-ecoverse/slicc-shared-web/harness';
import { framed } from './framed.mjs';
import { eventually, launch, loaded, results, rendered as shown, slicc } from './frames.mjs';

const chrome = await launch({
  extensions: [fileURLToPath(new URL('./extension/', import.meta.url))],
});
const site = await framed();
after(() => Promise.all([chrome.close(), site.close()]));

const rendered = (url) => shown(chrome, url);

const worker = async () => {
  const { targetInfos } = await chrome.cdp.send('Target.getTargets');
  return targetInfos.find(
    (target) =>
      target.type === 'service_worker' &&
      target.url.endsWith('/worker.js') &&
      !target.url.includes(EXTENSION_ID)
  );
};

const extension = async () => new URL((await eventually(worker)).url).host;

const sessionRules = async () => {
  const { targetId } = await eventually(worker);
  const { sessionId } = await chrome.cdp.send('Target.attachToTarget', { targetId, flatten: true });
  try {
    const { result } = await chrome.cdp.send(
      'Runtime.evaluate',
      {
        expression: 'chrome.declarativeNetRequest.getSessionRules()',
        awaitPromise: true,
        returnByValue: true,
      },
      sessionId
    );
    return result.value;
  } finally {
    await chrome.cdp.send('Target.detachFromTarget', { sessionId }).catch(() => {});
  }
};

test('in extension mode, pages that refuse framing render in a framebuster frame', async (t) => {
  const page = await slicc(chrome, t);
  const id = await extension();
  for (const path of ['/xfo', '/frame-ancestors']) {
    const url = site.url(`${path}?extension`);
    await page.evaluate(
      (src, ext) => {
        window.frame(src, window.extensionHost(ext));
      },
      url,
      id
    );
    await loaded(page, url);
    assert.equal(await rendered(url), path.slice(1), path);
  }
  const rules = await sessionRules();
  assert.equal(rules.length, 2);
  for (const rule of rules) {
    assert.deepEqual(rule.condition.resourceTypes, ['sub_frame']);
    assert.deepEqual(rule.condition.initiatorDomains, ['127.0.0.1']);
    assert.deepEqual(rule.condition.requestDomains, ['localhost']);
    assert.equal(rule.condition.tabIds.length, 1);
  }
  await page.evaluate(() => {
    for (const element of document.querySelectorAll('slicc-framebuster')) element.remove();
  });
  await eventually(async () => (await sessionRules()).length === 0);
});

test('in extension mode, a frame removed while allow is pending leaves no rule', async (t) => {
  const page = await slicc(chrome, t);
  const id = await extension();
  await page.evaluate(
    (src, ext) => {
      window.frame(src, window.extensionHost(ext)).remove();
    },
    site.url('/xfo?removed'),
    id
  );
  await page.until(() => window.calls.some((call) => call.type === 'release'));
  await page.evaluate(() => new Promise((done) => setTimeout(done, 500)));
  assert.deepEqual(await sessionRules(), []);
});

test('in extension mode, plain iframes stay refused, on SLICC and elsewhere', async (t) => {
  const page = await slicc(chrome, t);
  const id = await extension();
  const url = site.url('/xfo?framebuster');
  await page.evaluate((src, ext) => window.frame(src, window.extensionHost(ext)), url, id);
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
    url
  );
  const frames = await chrome.cdp.send('Target.getTargets');
  const shown = frames.targetInfos.filter(
    (target) => target.type === 'iframe' && target.url === url
  );
  assert.equal(shown.length, 2);
  const texts = [];
  for (const target of shown) {
    const { sessionId } = await chrome.cdp.send('Target.attachToTarget', {
      targetId: target.targetId,
      flatten: true,
    });
    const { result } = await chrome.cdp.send(
      'Runtime.evaluate',
      { expression: "document.getElementById('ok')?.textContent ?? null", returnByValue: true },
      sessionId
    );
    texts.push(result.value);
    await chrome.cdp.send('Target.detachFromTarget', { sessionId });
  }
  assert.deepEqual(texts.sort(), ['xfo', null].sort());
});

test('in extension mode, the host refuses SLICC origin and non-framebuster requests', async (t) => {
  const page = await slicc(chrome, t);
  const id = await extension();
  const answers = await page.evaluate(async (ext) => {
    const ask = (message) =>
      new Promise((done) => chrome.runtime.sendMessage(ext, message, (answer) => done(answer)));
    return [
      await ask({
        type: 'allow',
        id: 'a',
        frameName: 'slicc-framebuster-a',
        url: `${location.origin}/`,
        origin: location.origin,
      }),
      await ask({
        type: 'allow',
        id: 'b',
        frameName: 'other',
        url: 'http://localhost/',
        origin: 'http://localhost',
      }),
      await ask({
        type: 'allow',
        id: 'c',
        frameName: 'slicc-framebuster-c',
        url: 'file:///etc/passwd',
        origin: 'null',
      }),
      await ask({ type: 'nope' }),
    ];
  }, id);
  assert.deepEqual(
    answers.map((answer) => answer.ok),
    [false, false, false, false]
  );
});

test('cookies and storage in a framebuster frame, default profile (measured)', async (t) => {
  const page = await slicc(chrome, t);
  const login = await page.tab();
  await login.goto(site.url('/login'));
  const top = await login.evaluate(() => JSON.parse(document.documentElement.dataset.results));
  const url = site.url('/storage?default');
  await page.evaluate((src) => window.frame(src), url);
  const inside = await results(chrome, url);
  const sent = site.requests.find((request) => request.url === '/storage?default').cookie;
  t.diagnostic(JSON.stringify({ top, inside, sent }));
  assert.deepEqual(top.cookies, ['default=1', 'lax=1', 'none=1', 'partitioned=1', 'strict=1']);
  assert.deepEqual(inside.cookies, ['none=1']);
  assert.equal(sent, 'none=1');
  assert.equal(inside.storage, null);
});
