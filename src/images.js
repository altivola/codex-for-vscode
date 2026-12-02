const MAX_PASTED_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_BASE64_LENGTH = Math.ceil(MAX_PASTED_IMAGE_BYTES / 3) * 4;
const IMAGE_HEADER = /^data:image\/(png|jpeg|webp|gif);base64,/;

function imageInput(url) {
  const header = typeof url === 'string' && IMAGE_HEADER.exec(url);
  if (!header) throw new Error('Paste a PNG, JPEG, WebP, or GIF image.');
  const encoded = url.slice(header[0].length);
  if (encoded.length > MAX_BASE64_LENGTH) throw new Error('Pasted images must be 10 MiB or smaller.');
  const bytes = Buffer.from(encoded, 'base64');
  if (!bytes.length || bytes.toString('base64') !== encoded) {
    throw new Error('Could not read the pasted image.');
  }
  if (bytes.length > MAX_PASTED_IMAGE_BYTES) throw new Error('Pasted images must be 10 MiB or smaller.');
  return { type: 'image', url };
}

module.exports = { imageInput, MAX_PASTED_IMAGE_BYTES };
