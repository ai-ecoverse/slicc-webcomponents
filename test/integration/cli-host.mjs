const lifted = (value) =>
  value
    .split(',')
    .map((policy) =>
      policy
        .split(';')
        .filter((directive) => directive.trim().split(/\s+/)[0].toLowerCase() !== 'frame-ancestors')
        .join(';')
    )
    .filter((policy) => policy.trim() !== '')
    .join(',');

export function liftFraming(headers) {
  const kept = [];
  for (const { name, value } of headers) {
    const lower = name.toLowerCase();
    if (lower === 'x-frame-options') continue;
    if (lower === 'content-security-policy') {
      const policy = lifted(value);
      if (policy) kept.push({ name, value: policy });
      continue;
    }
    kept.push({ name, value });
  }
  return kept;
}

const refetched = new Set(['content-encoding', 'content-length', 'transfer-encoding']);

const find = (node, frameId) => {
  if (node.nodeName === 'IFRAME' && node.frameId === frameId) return node;
  for (const child of [...(node.children ?? []), ...(node.shadowRoots ?? [])]) {
    const found = find(child, frameId);
    if (found) return found;
  }
  return null;
};

const attribute = (node, wanted) => {
  const list = node?.attributes ?? [];
  for (let i = 0; i < list.length; i += 2) if (list[i] === wanted) return list[i + 1];
  return undefined;
};

export async function cliHost(chrome, page) {
  const allowed = new Map();
  const lifts = [];
  const slicc = await page.evaluate(() => location.origin);
  await page.expose('framebusterCli', async (message) => {
    if (message.type === 'allow') {
      const target = new URL(message.url);
      const ok =
        ['http:', 'https:'].includes(target.protocol) &&
        target.origin === message.origin &&
        message.origin !== slicc &&
        message.frameName === `slicc-framebuster-${message.id}`;
      if (ok) allowed.set(message.frameName, message.origin);
      await page.evaluate((id, answer) => window.answer(id, answer), message.id, ok);
    } else {
      allowed.delete(message.frameName);
    }
  });
  await page.send('Fetch.enable', {
    patterns: [{ resourceType: 'Document', requestStage: 'Response' }],
  });
  const off = chrome.cdp.on(async ({ method, params, sessionId }) => {
    if (method !== 'Fetch.requestPaused') return;
    const { requestId, frameId, request, responseHeaders = [], responseStatusCode } = params;
    let name;
    try {
      const { root } = await chrome.cdp.send(
        'DOM.getDocument',
        { depth: -1, pierce: true },
        sessionId
      );
      name = attribute(find(root, frameId), 'name');
    } catch {
      name = undefined;
    }
    const origin = new URL(request.url).origin;
    const lift = name !== undefined && allowed.get(name) === origin && origin !== slicc;
    if (lift) lifts.push({ url: request.url, frameName: name });
    try {
      if (!lift) throw new Error('unchanged');
      const { body, base64Encoded } = await chrome.cdp.send(
        'Fetch.getResponseBody',
        { requestId },
        sessionId
      );
      await chrome.cdp.send(
        'Fetch.fulfillRequest',
        {
          requestId,
          responseCode: responseStatusCode,
          responseHeaders: liftFraming(responseHeaders).filter(
            ({ name }) => !refetched.has(name.toLowerCase())
          ),
          body: base64Encoded ? body : Buffer.from(body).toString('base64'),
        },
        sessionId
      );
    } catch {
      await chrome.cdp.send('Fetch.continueResponse', { requestId }, sessionId).catch(() => {});
    }
  });
  return { allowed, lifts, close: off };
}
