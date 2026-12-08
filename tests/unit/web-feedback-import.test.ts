import { resolveObjectURL } from 'node:buffer';
import { PNG } from 'pngjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { importFeedbackImage } from '../../src/tools/web-feedback/import-image';

function pngBytes(width = 3, height = 2) {
  return Uint8Array.from(PNG.sync.write(new PNG({ width, height })));
}

class DecodedPng {
  src = '';
  naturalWidth = 0;
  naturalHeight = 0;

  async decode() {
    const blob = resolveObjectURL(this.src);
    if (!blob || blob.type !== 'image/png') throw new Error('Unexpected image type.');
    const png = PNG.sync.read(Buffer.from(await blob.arrayBuffer()));
    this.naturalWidth = png.width;
    this.naturalHeight = png.height;
  }
}

describe('web feedback image import', () => {
  beforeEach(() => vi.stubGlobal('Image', DecodedPng));
  afterEach(() => vi.unstubAllGlobals());

  it.each(['image/png', '', 'application/octet-stream'])('decodes the same valid PNG with MIME %j', async (type) => {
    const file = new File([pngBytes()], 'feedback.PNG', { type });

    const decoded = await importFeedbackImage(file);

    expect([decoded.naturalWidth, decoded.naturalHeight]).toEqual([3, 2]);
    expect(resolveObjectURL(decoded.src)).toBeUndefined();
  });

  it('rejects unknown extensions when MIME is generic', async () => {
    const file = new File([pngBytes()], 'feedback.bin', { type: 'application/octet-stream' });
    await expect(importFeedbackImage(file)).rejects.toThrow('Unsupported feedback image.');
  });

  it('rejects a matching extension when the bytes are a different format', async () => {
    const file = new File(['GIF89a'], 'report.png');
    await expect(importFeedbackImage(file)).rejects.toThrow('Unsupported feedback image.');
  });

  it('requires a full decode after the header check and releases the object URL on failure', async () => {
    const file = new File([pngBytes().slice(0, 25)], 'damaged.png', { type: 'application/octet-stream' });
    const capture = vi.spyOn(URL, 'createObjectURL');
    try {
      await expect(importFeedbackImage(file)).rejects.toThrow();
      expect(capture).toHaveBeenCalledOnce();
      const url = capture.mock.results[0]?.value;
      expect(resolveObjectURL(url)).toBeUndefined();
    } finally {
      capture.mockRestore();
    }
  });

  it('rejects files above the byte limit before decoding', async () => {
    const file = new File([pngBytes(), new Uint8Array(16 * 1024 * 1024)], 'large.png');
    const createObjectURL = vi.spyOn(URL, 'createObjectURL');
    try {
      await expect(importFeedbackImage(file)).rejects.toThrow('Unsupported feedback image.');
      expect(createObjectURL).not.toHaveBeenCalled();
    } finally {
      createObjectURL.mockRestore();
    }
  });

  it('rejects a wide decoded PNG even when the encoded bytes fit', async () => {
    const file = new File([pngBytes(16_385, 1)], 'wide.png');
    await expect(importFeedbackImage(file)).rejects.toThrow('Image dimensions are outside the supported range.');
  });

  it('rejects decoded dimensions above the total pixel limit', async () => {
    vi.stubGlobal('Image', class extends DecodedPng {
      override async decode() {
        await super.decode();
        this.naturalWidth = 8192;
        this.naturalHeight = 4097;
      }
    });
    await expect(importFeedbackImage(new File([pngBytes()], 'large.png')))
      .rejects.toThrow('Image dimensions are outside the supported range.');
  });
});
