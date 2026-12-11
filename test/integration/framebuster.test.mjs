import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { framed } from './framed.mjs';
import {
  childFrames,
  eventually,
  frameAttributes,
  frameTargets,
  inFrame,
  launch,
  loaded,
  pages,
  results,
  rendered as shown,
  slicc,
} from './frames.mjs';

const chrome = await launch();
const site = await framed();
after(() => Promise.all([chrome.close(), site.close()]));

test('the frame gets a fixed sandbox, no referrer and a name for the host', async (t) => {
  const page = await slicc(chrome, t);
  const url = site.url('/plain');
  const shape = await page.evaluate(async (src) => {
    const element = window.frame(src);
    await new Promise((done) => element.addEventListener('slicc-framebuster-load', done));
    return {
      frameId: element.frameId,
      frameName: element.frameName,
      assisted: element.assisted,
      shadow: element.shadowRoot,
      indexed: window.frames.length,
    };
  }, url);
  assert.match(shape.frameId, /^[0-9a-f-]{36}$/);
  assert.equal(shape.frameName, `slicc-framebuster-${shape.frameId}`);
  assert.equal(shape.assisted, false);
  assert.equal(shape.shadow, null);
  assert.equal(shape.indexed, 0);
  assert.equal(await childFrames(page), 1);
  const inside = await eventually(() =>
    inFrame(chrome, url, () => ({ name: window.name, referrer: document.referrer }))
  );
  assert.deepEqual(inside, { name: shape.frameName, referrer: '' });
  const [event] = await page.evaluate(() => window.events);
  assert.deepEqual(event, {
    type: 'slicc-framebuster-load',
    detail: {
      id: shape.frameId,
      frameName: shape.frameName,
      url,
      origin: site.origin,
      assisted: false,
    },
  });
});

test('the page cannot navigate, open, read or message SLICC', async (t) => {
  const page = await slicc(chrome, t);
  const before = await page.evaluate(() => location.href);
  const url = site.url('/attack');
  await page.evaluate((src) => {
    window.attacked = window.frame(src);
  }, url);
  const found = await results(chrome, url);
  assert.equal(found.posted, 7);
  for (const name of [
    'top.location',
    'top.location.assign',
    'parent.location',
    'parent.document',
    'top.document',
    'parent.slicc',
    'parent.localStorage',
    'parent.customElements',
  ]) {
    assert.deepEqual(found[name], { threw: true, error: 'SecurityError' }, name);
  }
  assert.deepEqual(found.frameElement, { threw: false, value: null });
  assert.deepEqual(found['window.open'], { threw: false, value: null });
  assert.deepEqual(found['window.open top'], { threw: false, value: null });
  assert.deepEqual(found.opener, { threw: false, value: null });
  assert.equal(found.referrer, '');
  await page.until(() => window.attacked.dropped >= 7);
  const state = await page.evaluate(() => ({
    href: location.href,
    leaked: window.leaked,
    annotations: window.events.filter((event) => event.type === 'slicc-framebuster-annotations'),
    vault: window.slicc.vault,
  }));
  assert.equal(state.href, before);
  assert.deepEqual(state.leaked, []);
  assert.deepEqual(state.annotations, []);
  assert.equal(state.vault, 'secret');
  assert.equal(await childFrames(page), 1);
  const open = await pages(chrome);
  assert.equal(
    open.some((href) => /[?](hijacked|assigned|parent|opened|top)$/.test(href)),
    false,
    open.join('\n')
  );
});

test('a script frame-buster cannot move SLICC and the page still renders', async (t) => {
  const page = await slicc(chrome, t);
  const before = await page.evaluate(() => location.href);
  const url = site.url('/buster');
  await page.evaluate((src) => window.frame(src), url);
  const found = await results(chrome, url);
  assert.equal(found['frame-buster'].threw, true);
  assert.equal(
    await inFrame(chrome, url, () => document.getElementById('ok')?.textContent),
    'buster'
  );
  assert.equal(await page.evaluate(() => location.href), before);
});

test('only valid batches from the frame itself become annotation events', async (t) => {
  const page = await slicc(chrome, t);
  const url = site.url('/annotate');
  await page.evaluate((src) => {
    window.reviewed = window.frame(src);
    window.reviewed.show([{ id: 'pin-1', kind: 'element', comment: 'existing' }]);
  }, url);
  await loaded(page, url);
  const pins = await eventually(async () => {
    const found = await results(chrome, url);
    return found.pins.length > 0 && found.pins;
  });
  assert.deepEqual(pins.at(-1), [{ id: 'pin-1', kind: 'element', comment: 'existing' }]);
  const batch = [
    { id: 'a-1', kind: 'text', comment: 'Typo', target: { text: 'teh' }, url },
    { id: 'a-2', kind: 'page', comment: 'Looks good' },
  ];
  await inFrame(chrome, url, (annotations) => window.send(annotations), batch);
  const event = await page.until(() =>
    window.events.find((entry) => entry.type === 'slicc-framebuster-annotations')
  );
  const id = await page.evaluate(() => window.reviewed.frameId);
  assert.deepEqual(event.detail, {
    id,
    frameName: `slicc-framebuster-${id}`,
    url,
    origin: site.origin,
    annotations: batch,
  });
  await inFrame(chrome, url, () => window.send([{ id: 'fast', kind: 'page' }]));
  await page.until(() => window.reviewed.dropped >= 1);
  await inFrame(chrome, url, () => {
    window.send([]);
    window.send([{ id: '', kind: 'page' }]);
    window.send([{ id: 'x'.repeat(65), kind: 'page' }]);
    window.send([{ id: 'big', kind: 'page', comment: 'x'.repeat(70000) }]);
    window.send(Array.from({ length: 201 }, (_, i) => ({ id: `n${i}`, kind: 'page' })));
  });
  await page.until(() => window.reviewed.dropped >= 6);
  const state = await page.evaluate(() => ({
    leaked: window.leaked,
    count: window.events.filter((entry) => entry.type === 'slicc-framebuster-annotations').length,
  }));
  assert.deepEqual(state, { leaked: [], count: 1 });
});

test('pins go only to the page origin and are validated', async (t) => {
  const page = await slicc(chrome, t);
  const outcome = await page.evaluate(() => {
    const element = document.createElement('slicc-framebuster');
    const errors = [];
    for (const bad of [null, [{ id: 'x' }], [{ id: 'x', kind: 'page', f: () => 1 }], 'pins']) {
      try {
        element.show(bad);
      } catch (error) {
        errors.push(error.name);
      }
    }
    element.show([{ id: 'ok', kind: 'page' }]);
    const copy = element.annotations;
    copy.push({ id: 'mutated', kind: 'page' });
    return { errors, annotations: element.annotations };
  });
  assert.deepEqual(outcome, {
    errors: ['TypeError', 'TypeError', 'TypeError', 'TypeError'],
    annotations: [{ id: 'ok', kind: 'page' }],
  });
});

test('messages from frames nested in the page are stopped and dropped', async (t) => {
  const page = await slicc(chrome, t);
  const url = site.url('/nested');
  await page.evaluate((src) => {
    window.nested = window.frame(src);
  }, url);
  await page.until(() => window.nested.dropped >= 2);
  const state = await page.evaluate(() => ({
    leaked: window.leaked,
    annotations: window.events.filter((entry) => entry.type === 'slicc-framebuster-annotations'),
  }));
  assert.deepEqual(state, { leaked: [], annotations: [] });
});

test('messages from frames nested deeper than 64 levels are stopped too', async (t) => {
  const page = await slicc(chrome, t);
  const url = site.url('/deep?depth=70');
  await page.evaluate((src) => {
    window.deep = window.frame(src);
  }, url);
  const found = await results(chrome, url, 20000);
  assert.equal(found.hops, 69);
  await page.until(() => window.deep.dropped >= 2);
  const state = await page.evaluate(() => ({
    leaked: window.leaked,
    annotations: window.events.filter((entry) => entry.type === 'slicc-framebuster-annotations'),
  }));
  assert.deepEqual(state, { leaked: [], annotations: [] });
});

test('a payload with shared references neither hangs SLICC nor gets through', async (t) => {
  const page = await slicc(chrome, t);
  const url = site.url('/bomb');
  await page.evaluate((src) => {
    window.bombed = window.frame(src);
  }, url);
  const found = await results(chrome, url);
  assert.equal(found.posted, 3);
  await page.within(5000, () => window.bombed.dropped >= 2);
  const state = await page.evaluate(() => ({
    leaked: window.leaked,
    annotations: window.events.filter((entry) => entry.type === 'slicc-framebuster-annotations'),
  }));
  assert.deepEqual(state, { leaked: [], annotations: [] });
});

test('SLICC still hears its own messages', async (t) => {
  const page = await slicc(chrome, t);
  const leaked = await page.evaluate(async () => {
    window.postMessage({ own: true }, location.origin);
    await new Promise((done) => setTimeout(done, 100));
    return window.leaked.map((entry) => entry.phase).sort();
  });
  assert.deepEqual(leaked, ['bubble', 'capture']);
});

test('unsafe sources are refused before anything loads', async (t) => {
  const page = await slicc(chrome, t);
  const refused = await page.evaluate(async () => {
    const reasons = [];
    for (const src of [
      'javascript:alert(1)',
      'data:text/html,hi',
      'http://user:pass@localhost/',
      'about:blank',
      'http://[',
      location.origin + '/same.html',
      '/same.html',
    ]) {
      const element = window.frame(src);
      reasons.push(element.shadowRoot === null && window.events.at(-1).detail.reason);
      element.remove();
    }
    return { reasons };
  });
  assert.deepEqual(refused, {
    reasons: [
      'invalid-url',
      'invalid-url',
      'invalid-url',
      'invalid-url',
      'invalid-url',
      'same-origin',
      'same-origin',
    ],
  });
  assert.equal(await childFrames(page), 0);
});

test('a frame that navigates to SLICC origin is torn down', async (t) => {
  const page = await slicc(chrome, t);
  const url = site.url('/plain');
  await page.evaluate((src) => {
    window.moving = window.frame(src);
  }, url);
  await loaded(page, url);
  const origin = await page.evaluate(() => location.origin);
  await inFrame(
    chrome,
    url,
    (target) => {
      location.href = `${target}/same.html`;
    },
    origin
  );
  const event = await page.until(() =>
    window.events.find((entry) => entry.type === 'slicc-framebuster-refused')
  );
  assert.equal(event.detail.reason, 'same-origin-document');
  assert.equal(await childFrames(page), 0);
});

test('a host is asked before the frame loads and released after', async (t) => {
  const page = await slicc(chrome, t);
  const url = site.url('/plain?hosted');
  const asked = await page.evaluate(async (src) => {
    window.log = [];
    const host = {
      allow: (request) => {
        window.log.push(['allow', request.frameName === `slicc-framebuster-${request.id}`]);
        return new Promise((done) => {
          window.allow = done;
        });
      },
      release: (request) => window.log.push(['release', request.url]),
    };
    window.hosted = window.frame(src, host);
    await new Promise((done) => setTimeout(done, 0));
    return window.log;
  }, url);
  assert.deepEqual(asked, [['allow', true]]);
  await page.evaluate(() => new Promise((done) => setTimeout(done, 100)));
  assert.equal(await childFrames(page), 0);
  assert.equal(
    site.requests.some((request) => request.url === '/plain?hosted'),
    false
  );
  await page.evaluate(() => window.allow());
  await loaded(page, url);
  assert.equal(await page.evaluate(() => window.hosted.assisted), true);
  assert.equal(await childFrames(page), 1);
  const log = await page.evaluate(async () => {
    window.hosted.remove();
    await new Promise((done) => setTimeout(done, 0));
    return { log: window.log, id: window.hosted.frameId };
  });
  assert.deepEqual(log, {
    log: [
      ['allow', true],
      ['release', url],
    ],
    id: '',
  });
  assert.equal(await childFrames(page), 0);
});

test('a host that refuses keeps the page out', async (t) => {
  const page = await slicc(chrome, t);
  const url = site.url('/plain');
  const outcome = await page.evaluate(async (src) => {
    const released = [];
    const element = window.frame(src, {
      allow: () => Promise.reject(new Error('no')),
      release: (request) => released.push(request.id),
    });
    const event = await new Promise((done) =>
      element.addEventListener('slicc-framebuster-refused', (e) => done(e.detail))
    );
    await new Promise((done) => setTimeout(done, 0));
    return { reason: event.reason, released: released.length };
  }, url);
  assert.deepEqual(outcome, { reason: 'host-refused', released: 1 });
  assert.equal(await childFrames(page), 0);
});

test('the frame loads the src the host resolves and takes its attributes', async (t) => {
  const page = await slicc(chrome, t);
  const url = site.url('/plain?asked');
  const marked = site.url('/plain?asked&marked');
  await page.evaluate(
    (src, resolved) => {
      window.frame(src, {
        allow: () =>
          Promise.resolve({
            src: resolved,
            attributes: {
              credentialless: '',
              Loading: 'lazy',
              sandbox: 'allow-top-navigation',
              allow: 'camera',
              onload: 'window.top.leaked = 1',
              style: 'display:none',
              name: 'other',
              'data-slicc-framebuster': 'forged',
              'bad name': 'x',
              count: 3,
            },
          }),
      });
    },
    url,
    marked
  );
  await loaded(page, url);
  assert.deepEqual(
    site.requests.filter((request) => request.url.startsWith('/plain?asked')).map((r) => r.url),
    ['/plain?asked&marked']
  );
  assert.equal(await inFrame(chrome, marked, () => document.location.search), '?asked&marked');
  const [attributes] = await frameAttributes(page);
  const names = attributes.map(([name]) => name);
  assert.equal(names.at(-1), 'src');
  assert.ok(names.indexOf('data-slicc-framebuster') < names.indexOf('src'));
  const map = Object.fromEntries(attributes);
  assert.equal(map['data-slicc-framebuster'], '');
  assert.equal(map.credentialless, '');
  assert.equal(map.loading, 'lazy');
  assert.equal(map.sandbox, 'allow-scripts allow-same-origin allow-forms');
  assert.match(map.name, /^slicc-framebuster-/);
  assert.equal(map.src, marked);
  for (const dropped of ['allow', 'onload', 'style', 'bad name', 'count'])
    assert.equal(dropped in map, false, dropped);
  assert.equal(await page.evaluate(() => window.leaked.length), 0);
});

test('a host that resolves with nothing leaves the src and still marks the frame', async (t) => {
  const page = await slicc(chrome, t);
  const url = site.url('/plain?bare');
  await page.evaluate((src) => window.frame(src, { allow: () => undefined }), url);
  await loaded(page, url);
  const [attributes] = await frameAttributes(page);
  const map = Object.fromEntries(attributes);
  assert.equal(map.src, url);
  assert.equal(map['data-slicc-framebuster'], '');
  assert.equal('credentialless' in map, false);
});

test('a resolved src on another origin or another scheme is refused', async (t) => {
  const page = await slicc(chrome, t);
  const url = site.url('/plain?redirected');
  for (const resolved of [
    'http://127.0.0.1/elsewhere',
    'javascript:alert(1)',
    'http://user:pass@localhost/',
    7,
  ]) {
    const outcome = await page.evaluate(
      async (src, answer) => {
        const released = [];
        const element = window.frame(src, {
          allow: () => ({ src: answer }),
          release: (request) => released.push(request.id),
        });
        const event = await new Promise((done) =>
          element.addEventListener('slicc-framebuster-refused', (e) => done(e.detail))
        );
        await new Promise((done) => setTimeout(done, 0));
        return { reason: event.reason, released: released.length, assisted: element.assisted };
      },
      url,
      resolved
    );
    assert.deepEqual(outcome, { reason: 'host-refused', released: 1, assisted: false }, resolved);
  }
  assert.equal(await childFrames(page), 0);
  assert.equal(
    site.requests.some((request) => request.url.startsWith('/plain?redirected')),
    false
  );
});

test('without a host the frame is not marked', async (t) => {
  const page = await slicc(chrome, t);
  const url = site.url('/plain?unmarked');
  await page.evaluate((src) => window.frame(src), url);
  await loaded(page, url);
  const [attributes] = await frameAttributes(page);
  assert.equal(
    attributes.some(([name]) => name === 'data-slicc-framebuster'),
    false
  );
});

test('changing src replaces the frame and its id', async (t) => {
  const page = await slicc(chrome, t);
  const first = site.url('/plain');
  const second = site.url('/annotate');
  const ids = await page.evaluate(
    async (a, b) => {
      const element = window.frame(a);
      await new Promise((done) =>
        element.addEventListener('slicc-framebuster-load', done, { once: true })
      );
      const one = element.frameId;
      element.src = b;
      element.label = 'Second';
      await new Promise((done) =>
        element.addEventListener('slicc-framebuster-load', done, { once: true })
      );
      return { one, two: element.frameId, label: element.label };
    },
    first,
    second
  );
  assert.notEqual(ids.one, ids.two);
  assert.equal(await childFrames(page), 1);
  assert.equal(ids.label, 'Second');
  assert.deepEqual(await frameTargets(chrome, first), []);
});

const rendered = (url) => shown(chrome, url);

test('without a host, a page that refuses framing stays refused', async (t) => {
  const page = await slicc(chrome, t);
  for (const path of ['/xfo', '/frame-ancestors']) {
    const url = site.url(path);
    await page.evaluate((src) => window.frame(src), url);
    await loaded(page, url);
    assert.equal(await rendered(url), null, path);
  }
});
