import { useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import { t } from '../../src/shared/i18n';
import { pointInCrop, rectFromPoints, type Point, type Rect } from '../../src/tools/web-feedback/geometry';
import { renderFeedback, type FeedbackEdit, type FeedbackFooter } from '../../src/tools/web-feedback/render';

export type FeedbackTool = 'crop' | 'issue' | 'redact';

interface Drag {
  pointerId: number;
  start: Point;
}

interface EditorCanvasProps {
  image: HTMLImageElement;
  edit: FeedbackEdit;
  tool: FeedbackTool;
  onCommit(rect: Rect): void;
}

export function EditorCanvas({ image, edit, tool, onCommit }: EditorCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const drag = useRef<Drag | undefined>(undefined);
  const [draft, setDraft] = useState<Rect | undefined>(undefined);

  useLayoutEffect(() => {
    if (canvasRef.current) renderFeedback(canvasRef.current, image, edit);
  }, [image, edit]);

  function imagePoint(event: PointerEvent<HTMLCanvasElement>) {
    return pointInCrop(
      { x: event.clientX, y: event.clientY },
      event.currentTarget.getBoundingClientRect(),
      edit.crop,
    );
  }

  function startDrag(event: PointerEvent<HTMLCanvasElement>) {
    if (!event.isPrimary || event.button !== 0 || drag.current) return;
    const start = imagePoint(event);
    if (!start) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { pointerId: event.pointerId, start };
  }

  function selectionAt(event: PointerEvent<HTMLCanvasElement>): Rect | undefined {
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId) return;
    const end = imagePoint(event);
    return (end && rectFromPoints(current.start, end)) ?? undefined;
  }

  function cancelDrag(pointerId: number) {
    if (drag.current?.pointerId !== pointerId) return;
    drag.current = undefined;
    setDraft(undefined);
  }

  function finishDrag(event: PointerEvent<HTMLCanvasElement>) {
    const selection = selectionAt(event);
    cancelDrag(event.pointerId);
    if (selection) onCommit(selection);
  }

  return (
    <div className="grid min-h-48 place-items-center overflow-auto bg-shell p-4 sm:min-h-64">
      <div className="relative max-w-full">
        <canvas
          ref={canvasRef}
          role="img"
          aria-label={t('feedbackCanvasLabel')}
          aria-describedby="feedback-canvas-hint"
          className="block h-auto max-h-[70vh] w-auto max-w-full touch-none select-none cursor-crosshair bg-surface shadow-sm"
          onPointerDown={startDrag}
          onPointerMove={(event) => {
            if (drag.current?.pointerId === event.pointerId) setDraft(selectionAt(event));
          }}
          onPointerUp={finishDrag}
          onPointerCancel={(event) => cancelDrag(event.pointerId)}
          onLostPointerCapture={(event) => cancelDrag(event.pointerId)}
        />
        {draft && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute"
            style={{
              left: (draft.x - edit.crop.x) / edit.crop.width * 100 + '%',
              top: (draft.y - edit.crop.y) / edit.crop.height * 100 + '%',
              width: draft.width / edit.crop.width * 100 + '%',
              height: draft.height / edit.crop.height * 100 + '%',
              background: tool === 'redact' ? '#000' : undefined,
              outline: tool === 'crop' ? '2px dashed var(--accent)' : undefined,
              boxShadow: tool === 'issue' ? 'inset 0 0 0 2px #dc2626' : undefined,
            }}
          />
        )}
      </div>
    </div>
  );
}

export function ExportPreview({
  image, edit, text, label, pixelRatio,
}: {
  image: HTMLImageElement;
  edit: FeedbackEdit;
} & FeedbackFooter) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (canvas) renderFeedback(canvas, image, edit, { text, label, pixelRatio });
  }, [edit, image, label, pixelRatio, text]);

  return (
    <canvas
      ref={canvasRef}
      role="img"
      aria-label={t('feedbackPreviewLabel')}
      className="block h-auto max-w-full border border-line"
    />
  );
}
