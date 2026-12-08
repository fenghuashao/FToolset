import type { Rect } from './geometry';

export interface FeedbackMark {
  readonly kind: 'issue' | 'redact';
  readonly rect: Rect;
}

export interface FeedbackEdit {
  readonly crop: Rect;
  readonly marks: readonly FeedbackMark[];
}

export interface FeedbackFooter {
  readonly text: string;
  readonly label: string;
  readonly pixelRatio: number;
}

const wordSegments = new Intl.Segmenter(undefined, { granularity: 'word' });
const graphemeSegments = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

export function wrapFeedbackText(
  text: string,
  maxWidth: number,
  measure: (line: string) => number,
): string[] {
  return text.split(/\r\n?|\n/).flatMap((paragraph) => {
    const lines: string[] = [];
    let line = '';

    function append(part: string) {
      const candidate = (line + part).trimStart();
      if (measure(candidate) > maxWidth && line.trimEnd()) {
        lines.push(line.trimEnd());
        line = part.trimStart();
      } else {
        line = candidate;
      }
    }

    for (const { segment } of wordSegments.segment(paragraph.trim())) {
      if (measure(segment.trim()) <= maxWidth) {
        append(segment);
      } else {
        for (const grapheme of graphemeSegments.segment(segment)) append(grapheme.segment);
      }
    }
    lines.push(line.trimEnd());
    return lines;
  });
}

function layoutFooter(context: CanvasRenderingContext2D, width: number, footer?: FeedbackFooter) {
  const text = footer?.text.trim();
  if (!footer || !text) return null;
  const ratio = Number.isFinite(footer.pixelRatio) ? Math.max(1, footer.pixelRatio) : 1;
  const outputWidth = Math.max(width, Math.ceil(480 * ratio));
  const padding = Math.round(20 * ratio);
  const labelHeight = Math.round(20 * ratio);
  const lineHeight = Math.round(27 * ratio);
  const labelFont = `600 ${Math.round(13 * ratio)}px system-ui, sans-serif`;
  const noteFont = `500 ${Math.round(18 * ratio)}px system-ui, sans-serif`;
  context.save();
  context.font = noteFont;
  const lines = wrapFeedbackText(text, outputWidth - 2 * padding, (line) => context.measureText(line).width);
  context.restore();
  return {
    width: outputWidth,
    height: 2 * padding + labelHeight + lines.length * lineHeight,
    padding,
    labelHeight,
    lineHeight,
    label: footer.label,
    labelFont,
    noteFont,
    lines,
  };
}

export function renderFeedback(
  canvas: HTMLCanvasElement,
  image: HTMLImageElement,
  { crop, marks }: FeedbackEdit,
  footer?: FeedbackFooter,
): void {
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Canvas unavailable');
  const layout = layoutFooter(context, crop.width, footer);
  const width = layout?.width ?? crop.width;
  const height = crop.height + (layout?.height ?? 0);
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  const imageLeft = Math.floor((width - crop.width) / 2);

  context.save();
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.globalAlpha = 1;
  context.globalCompositeOperation = 'source-over';
  context.clearRect(0, 0, width, height);
  if (layout) {
    context.fillStyle = '#fff';
    context.fillRect(0, 0, width, height);
  }

  context.save();
  context.beginPath();
  context.rect(imageLeft, 0, crop.width, crop.height);
  context.clip();
  context.imageSmoothingEnabled = false;
  context.drawImage(image, crop.x, crop.y, crop.width, crop.height, imageLeft, 0, crop.width, crop.height);
  context.strokeStyle = '#dc2626';
  context.lineWidth = Math.max(2, Math.min(8, Math.round(image.naturalWidth / 350)));
  for (const { kind, rect } of marks) {
    if (kind === 'issue') {
      context.strokeRect(imageLeft + rect.x - crop.x, rect.y - crop.y, rect.width, rect.height);
    }
  }

  // Draw opaque fills last so a redaction is not altered by overlapping issue marks.
  context.fillStyle = '#000';
  for (const { kind, rect } of marks) {
    if (kind === 'redact') {
      context.fillRect(imageLeft + rect.x - crop.x, rect.y - crop.y, rect.width, rect.height);
    }
  }
  context.restore();

  if (layout) {
    context.fillStyle = '#d9e2ee';
    context.fillRect(0, crop.height, width, 1);
    context.textBaseline = 'top';
    const labelTop = crop.height + layout.padding;
    context.font = layout.labelFont;
    context.fillStyle = '#425778';
    context.fillText(layout.label, layout.padding, labelTop);
    context.font = layout.noteFont;
    context.fillStyle = '#18263a';
    layout.lines.forEach((line, index) => {
      context.fillText(line, layout.padding, labelTop + layout.labelHeight + index * layout.lineHeight);
    });
  }
  context.restore();
}

export function exportFeedbackPng(
  image: HTMLImageElement,
  edit: FeedbackEdit,
  footer?: FeedbackFooter,
): Promise<Blob> {
  const canvas = document.createElement('canvas');
  renderFeedback(canvas, image, edit, footer);
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('PNG encoding failed'));
    }, 'image/png');
  });
}
