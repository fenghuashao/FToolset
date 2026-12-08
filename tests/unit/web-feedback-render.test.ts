import { afterEach, describe, expect, it, vi } from 'vitest';
import { pointInCrop, rectFromPoints } from '../../src/tools/web-feedback/geometry';
import { exportFeedbackPng, renderFeedback, wrapFeedbackText } from '../../src/tools/web-feedback/render';
import { formatFeedbackSource } from '../../src/tools/web-feedback/source';

const image = { naturalWidth: 1200 } as HTMLImageElement;

function canvasFixture() {
  const context = {
    save: vi.fn(), restore: vi.fn(), setTransform: vi.fn(), clearRect: vi.fn(),
    beginPath: vi.fn(), rect: vi.fn(), clip: vi.fn(), drawImage: vi.fn(),
    strokeRect: vi.fn(), fillRect: vi.fn(), fillText: vi.fn(),
    measureText: (text: string) => ({ width: Array.from(text).length * 36 }),
    fillStyle: '',
    globalAlpha: 0.5,
    globalCompositeOperation: 'destination-out',
  };
  const toBlob = vi.fn<(action: BlobCallback, type: string) => void>();
  const canvas = {
    width: 300, height: 150, getContext: () => context, toBlob,
  } as unknown as HTMLCanvasElement;
  return { canvas, context, toBlob };
}

describe('web feedback physical geometry', () => {
  const crop = { x: 160, y: 70, width: 800, height: 400 };
  const bounds = { left: 41, top: 68, width: 533.333333, height: 266.666667 };

  it('maps a downscaled cropped view back to original physical pixels', () => {
    expect(pointInCrop({ x: 41 + bounds.width / 4, y: 68 + bounds.height / 2 }, bounds, crop))
      .toEqual({ x: 360, y: 270 });
    expect(pointInCrop({ x: 0, y: 500 }, bounds, crop)).toEqual({ x: 160, y: 470 });
    expect(pointInCrop({ x: 100, y: 100 }, { ...bounds, width: 0 }, crop)).toBeNull();
  });

  it('normalizes backward drags and covers every touched physical pixel', () => {
    const start = { x: 65.1, y: 40 };
    const end = { x: 50.8, y: 10.2 };
    expect(rectFromPoints(start, end)).toEqual({ x: 50, y: 10, width: 16, height: 30 });
    expect(rectFromPoints(end, start)).toEqual(rectFromPoints(start, end));
    expect(rectFromPoints(start, { x: start.x, y: 15 })).toBeNull();
  });
});

describe('web feedback Canvas output', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('overwrites source and overlapping marks with solid RGBA black and leaves surrounding pixels unchanged', () => {
    const { canvas, context } = canvasFixture();
    const secret = [236, 97, 161, 60];
    const original = [23, 42, 232, 255];
    let pixels: number[][];
    context.drawImage.mockImplementation(() => { pixels = [original, secret, original]; });
    // An issue mark can touch the same physical pixel as a redaction.
    context.strokeRect.mockImplementation(() => { pixels[1] = [220, 38, 38, 255]; });
    context.fillRect.mockImplementation((x, y, width, height) => {
      expect([x, y, width, height]).toEqual([1, 0, 1, 1]);
      expect(context.fillStyle).toBe('#000');
      expect(context.globalAlpha).toBe(1);
      expect(context.globalCompositeOperation).toBe('source-over');
      pixels[1] = [0, 0, 0, 255];
    });
    const mark = { x: 31, y: 10, width: 1, height: 1 };
    renderFeedback(canvas, image, {
      crop: { x: 30, y: 10, width: 3, height: 1 },
      marks: [{ kind: 'redact', rect: mark }, { kind: 'issue', rect: mark }],
    });
    expect(context.drawImage).toHaveBeenCalledWith(image, 30, 10, 3, 1, 0, 0, 3, 1);
    expect(context.rect).toHaveBeenCalledWith(0, 0, 3, 1);
    expect(pixels!).toEqual([original, [0, 0, 0, 255], original]);
  });

  it('centers narrow native-sized crops and keeps high-DPI footer lines readable', () => {
    const { canvas, context } = canvasFixture();
    const crop = { x: 13, y: 20, width: 148, height: 70 };
    renderFeedback(canvas, image, { crop, marks: [] }, {
      text: 'Change the listed offer to $149 and show it on both breakpoints.',
      label: 'Expected change',
      pixelRatio: 2,
    });
    expect(canvas.width).toBe(960);
    expect(canvas.height).toBeGreaterThan(crop.height);
    expect(context.drawImage).toHaveBeenCalledWith(image, 13, 20, 148, 70, 406, 0, 148, 70);
    expect(context.fillText).toHaveBeenCalledWith('Expected change', 40, 110);
    const lines = context.fillText.mock.calls.slice(1);
    expect(lines.length).toBeGreaterThan(1);
    expect(lines.every(([line, x, y]) => context.measureText(line).width <= 880 && x === 40 && y > 110))
      .toBe(true);
  });

  it('wraps Chinese and very long tokens without changing the written content', () => {
    const lines = wrapFeedbackText('请更新活动价格\nSuperLongWord', 4, (line) => Array.from(line).length);
    expect(lines.every((line) => Array.from(line).length <= 4)).toBe(true);
    expect(lines.join('')).toBe('请更新活动价格SuperLongWord');
    expect(wrapFeedbackText('first\nsecond', 20, (line) => line.length)).toEqual(['first', 'second']);
  });

  it('uses a new canvas, crops to native size when the note is blank, and exports PNG', async () => {
    const { canvas, context, toBlob } = canvasFixture();
    const png = new Blob(['encoded output'], { type: 'image/png' });
    const createElement = vi.fn(() => canvas);
    toBlob.mockImplementation((callback) => callback(png));
    vi.stubGlobal('document', { createElement });
    const result = await exportFeedbackPng(image, {
      crop: { x: 8, y: 15, width: 120, height: 30 },
      marks: [],
    }, { text: '   ', label: 'Expected change', pixelRatio: 2 });
    expect(createElement).toHaveBeenCalledWith('canvas');
    expect(toBlob).toHaveBeenCalledWith(expect.any(Function), 'image/png');
    expect([canvas.width, canvas.height]).toEqual([120, 30]);
    expect(context.fillText).not.toHaveBeenCalled();
    expect(result).toBe(png);
  });
});

describe('web feedback source copy', () => {
  it('formats a clickable HTTP(S) source and removes credentials and tracking parameters', () => {
    expect(formatFeedbackSource({
      title: ' Price preview\n dashboard ',
      url: 'https://operator:password@demo.example/orders/123?utm_source=mail&currency=CNY#preview',
    })).toBe('Price preview dashboard\nhttps://demo.example/orders/123?currency=CNY#preview');
  });

  it('keeps unsupported URLs and title-only metadata out of the source block', () => {
    expect(formatFeedbackSource({ title: 'Settings', url: 'chrome://settings' })).toBe('');
    expect(formatFeedbackSource({ title: 'Local file', url: 'file:///Users/demo/notes' })).toBe('');
    expect(formatFeedbackSource({ title: 'Unknown page' })).toBe('');
    expect(formatFeedbackSource({ url: 'http://example.test/?fbclid=tracking' })).toBe('http://example.test/');
  });
});
