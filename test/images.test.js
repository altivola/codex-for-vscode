const assert = require('node:assert/strict');
const { test } = require('node:test');
const { imageInput, MAX_PASTED_IMAGE_BYTES } = require('../src/images');

test('pasted images become inline Codex vision inputs', () => {
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jP2sAAAAASUVORK5CYII=';
  assert.deepEqual(imageInput(png), { type: 'image', url: png });
});

test('pasted images require a supported media type and valid bounded base64', () => {
  assert.throws(() => imageInput('file:///tmp/image.png'), /Paste a PNG/);
  assert.throws(() => imageInput('data:image/svg+xml;base64,AA=='), /Paste a PNG/);
  assert.throws(() => imageInput('data:image/png;base64,%%%'), /Could not read/);
  const encoded = Buffer.alloc(MAX_PASTED_IMAGE_BYTES + 1).toString('base64');
  assert.throws(() => imageInput('data:image/png;base64,' + encoded), /10 MiB/);
});
