const rules = new Map();
let next = 1;

const allow = async (message, sender) => {
  const slicc = new URL(sender.origin ?? sender.url);
  const target = new URL(message.url);
  if (!['http:', 'https:'].includes(target.protocol)) throw new Error('not a web page');
  if (target.origin !== message.origin || target.origin === slicc.origin) {
    throw new Error('not a third-party page');
  }
  if (message.frameName !== `slicc-framebuster-${message.id}`) throw new Error('not a framebuster');
  const id = next;
  next += 1;
  await chrome.declarativeNetRequest.updateSessionRules({
    addRules: [
      {
        id,
        priority: 1,
        action: {
          type: 'modifyHeaders',
          responseHeaders: [
            { header: 'x-frame-options', operation: 'remove' },
            { header: 'content-security-policy', operation: 'remove' },
          ],
        },
        condition: {
          resourceTypes: ['sub_frame'],
          tabIds: [sender.tab.id],
          initiatorDomains: [slicc.hostname],
          requestDomains: [target.hostname],
          urlFilter: `|${target.href}|`,
        },
      },
    ],
  });
  rules.set(message.id, id);
  return { rule: id };
};

const release = async (message) => {
  const id = rules.get(message.id);
  rules.delete(message.id);
  if (id !== undefined)
    await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [id] });
  return {};
};

chrome.runtime.onMessageExternal.addListener((message, sender, reply) => {
  const handle = message?.type === 'allow' ? allow : message?.type === 'release' ? release : null;
  if (!handle || !sender.tab) {
    reply({ ok: false, error: 'unknown request' });
    return false;
  }
  handle(message, sender).then(
    (answer) => reply({ ok: true, ...answer }),
    (error) => reply({ ok: false, error: error.message })
  );
  return true;
});
