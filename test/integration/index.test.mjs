import assert from 'node:assert/strict';
import { test } from 'node:test';

test('the package entry exports the framebuster without a DOM', async () => {
  const entry = await import('@ai-ecoverse/slicc-webcomponents');
  const direct = await import('@ai-ecoverse/slicc-webcomponents/framebuster');
  assert.equal(entry.SliccFramebuster, direct.SliccFramebuster);
  assert.equal(entry.TAG, 'slicc-framebuster');
  assert.equal(entry.SANDBOX, 'allow-scripts allow-same-origin allow-forms');
  assert.deepEqual(Object.keys(entry).sort(), [
    'EVENTS',
    'FIXED',
    'LIMITS',
    'MARK',
    'MESSAGES',
    'NAME_PREFIX',
    'SANDBOX',
    'SliccFramebuster',
    'TAG',
    'acceptAnnotation',
    'acceptAnnotations',
    'acceptMessage',
    'guard',
    'own',
    'ownerOf',
    'parseSource',
    'plain',
    'resolveAllowed',
  ]);
});
