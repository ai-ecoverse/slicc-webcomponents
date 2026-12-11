import { launch as start } from '@ai-ecoverse/slicc-shared-web/harness';

export const launch = (options = {}) =>
  start({
    roots: [
      ['/src/', 'src/'],
      ['/', 'test/integration/page/'],
    ],
    coverage: ['/src/'],
    ...options,
  });

export const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

export async function eventually(probe, ms = 10000) {
  const deadline = Date.now() + ms;
  let last;
  while (Date.now() < deadline) {
    last = await probe();
    if (last) return last;
    await sleep(50);
  }
  throw new Error(`timed out after ${ms} ms, last ${JSON.stringify(last)}`);
}

export async function frameTargets(chrome, url) {
  const { targetInfos } = await chrome.cdp.send('Target.getTargets');
  return targetInfos.filter((target) => target.type === 'iframe' && target.url === url);
}

export async function inFrame(chrome, url, fn, ...args) {
  const [target] = await frameTargets(chrome, url);
  if (!target) return undefined;
  const { sessionId } = await chrome.cdp.send('Target.attachToTarget', {
    targetId: target.targetId,
    flatten: true,
  });
  try {
    const { result, exceptionDetails } = await chrome.cdp.send(
      'Runtime.evaluate',
      {
        expression: `(${fn})(...${JSON.stringify(args)})`,
        awaitPromise: true,
        returnByValue: true,
      },
      sessionId
    );
    if (exceptionDetails) {
      throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    }
    return result.value;
  } finally {
    await chrome.cdp.send('Target.detachFromTarget', { sessionId }).catch(() => {});
  }
}

export const results = (chrome, url, ms) =>
  eventually(
    () =>
      inFrame(chrome, url, () => {
        const text = document.documentElement.dataset.results;
        return text ? JSON.parse(text) : null;
      }),
    ms
  );

export async function pages(chrome) {
  const { targetInfos } = await chrome.cdp.send('Target.getTargets');
  return targetInfos.filter((target) => target.type === 'page').map((target) => target.url);
}

export async function slicc(chrome, t) {
  const page = await chrome.page(t);
  await page.goto('/');
  await page.until(() => window.ready === true);
  return page;
}

export const loaded = (page, url) =>
  page.until(
    (wanted) =>
      window.events.find(
        (event) => event.type === 'slicc-framebuster-load' && event.detail.url === wanted
      ),
    url
  );

const iframes = (node) =>
  (node.nodeName === 'IFRAME' ? 1 : 0) +
  [...(node.children ?? []), ...(node.shadowRoots ?? [])].reduce(
    (sum, child) => sum + iframes(child),
    0
  );

export async function childFrames(page) {
  const { root } = await page.send('DOM.getDocument', { depth: -1, pierce: true });
  return iframes(root);
}

const shadowFrames = (node) => [
  ...(node.nodeName === 'IFRAME' ? [node.attributes] : []),
  ...[...(node.children ?? []), ...(node.shadowRoots ?? [])].flatMap(shadowFrames),
];

export async function frameAttributes(page) {
  const { root } = await page.send('DOM.getDocument', { depth: -1, pierce: true });
  return shadowFrames(root).map((flat) => {
    const pairs = [];
    for (let i = 0; i < flat.length; i += 2) pairs.push([flat[i], flat[i + 1]]);
    return pairs;
  });
}

export const rendered = (chrome, url, ms = 3000) =>
  eventually(
    () => inFrame(chrome, url, () => document.getElementById('ok')?.textContent ?? null),
    ms
  ).catch(() => null);
