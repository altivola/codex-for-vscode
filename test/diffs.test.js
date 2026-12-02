const assert = require('node:assert/strict');
const { test } = require('node:test');
const { patchSides } = require('../src/diffs');

test('the diff editor shows context, deletions and additions on the right sides', () => {
  const header = '@@ -2,2 +2,2 @@';
  assert.deepEqual(patchSides(`--- a/file\n+++ b/file\n${header}\n shared\n-old\n+new\n`), {
    before: `${header}\nshared\nold`,
    after: `${header}\nshared\nnew`,
  });
});

test('truncated and binary patches use the raw patch fallback', () => {
  assert.equal(patchSides('@@ -1,2 +1,2 @@\n-old\n+new\n'), undefined);
  assert.equal(patchSides('Binary files differ'), undefined);
});
