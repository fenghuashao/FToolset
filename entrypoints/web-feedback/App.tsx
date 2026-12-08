import { useCallback, useDeferredValue, useEffect, useRef, useState } from 'react';
import { t, type MessageKey } from '../../src/shared/i18n';
import { decodeImage, decodeMimeType, downloadBlob, writePngToClipboard } from '../../src/shared/image';
import { consumeFeedbackCaptureMessage, type FeedbackCapture } from '../../src/shared/web-feedback';
import type { Rect } from '../../src/tools/web-feedback/geometry';
import { importFeedbackImage, validateFeedbackImage } from '../../src/tools/web-feedback/import-image';
import { exportFeedbackPng, type FeedbackEdit } from '../../src/tools/web-feedback/render';
import { formatFeedbackSource } from '../../src/tools/web-feedback/source';
import { EditorCanvas, ExportPreview, type FeedbackTool } from './EditorCanvas';

const historyLimit = 10;
const tools: ReadonlyArray<{ id: FeedbackTool; label: MessageKey }> = [
  { id: 'crop', label: 'feedbackCrop' },
  { id: 'issue', label: 'feedbackIssue' },
  { id: 'redact', label: 'feedbackCover' },
];

interface OpenImage {
  id: number;
  image: HTMLImageElement;
  source?: FeedbackCapture['source'];
  pixelRatio: number;
  edit: FeedbackEdit;
  history: readonly FeedbackEdit[];
}

function reasonMessage(reason: string | null): MessageKey {
  switch (reason) {
    case 'changed':
      return 'feedbackCaptureChanged';
    case 'loading':
      return 'feedbackCapturePageLoading';
    case 'unavailable':
      return 'feedbackCaptureUnavailable';
    case 'too-large':
      return 'feedbackCaptureTooLarge';
    default:
      return 'feedbackEmpty';
  }
}

function initialEdit(image: HTMLImageElement): FeedbackEdit {
  return {
    crop: { x: 0, y: 0, width: image.naturalWidth, height: image.naturalHeight },
    marks: [],
  };
}

function capturePixelRatio(image: HTMLImageElement, source?: FeedbackCapture['source']) {
  const viewportWidth = source?.viewportWidth;
  return viewportWidth && viewportWidth > 0 ? Math.max(1, image.naturalWidth / viewportWidth) : 1;
}

function recordEdit(open: OpenImage, edit: FeedbackEdit): OpenImage {
  return { ...open, edit, history: [...open.history.slice(-(historyLimit - 1)), open.edit] };
}

function isEditingText(target: EventTarget | null) {
  return target instanceof HTMLElement
    && (target.isContentEditable || target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement);
}

export function App() {
  const [launch] = useState(() => new URLSearchParams(location.search));
  const [open, setOpen] = useState<OpenImage>();
  const [tool, setTool] = useState<FeedbackTool>('crop');
  const [expectation, setExpectation] = useState('');
  const previewText = useDeferredValue(expectation);
  const [message, setMessage] = useState<MessageKey | undefined>(() => (
    launch.has('captureId') ? 'feedbackLoading' : reasonMessage(launch.get('reason'))
  ));
  const [error, setError] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const loadId = useRef(0);

  const showMessage = useCallback((next: MessageKey, failed = false) => {
    setMessage(next);
    setError(failed);
  }, []);

  const openImage = useCallback((id: number, image: HTMLImageElement, source?: FeedbackCapture['source']) => {
    setOpen({ id, image, source, pixelRatio: capturePixelRatio(image, source), edit: initialEdit(image), history: [] });
    setTool('crop');
    setExpectation('');
    setMessage(undefined);
    setError(false);
  }, []);

  useEffect(() => {
    const captureId = launch.get('captureId');
    if (!captureId) return;
    const id = ++loadId.current;
    void (async () => {
      try {
        const capture: FeedbackCapture | null = await chrome.runtime.sendMessage({
          type: consumeFeedbackCaptureMessage,
          captureId,
        });
        if (loadId.current !== id) return;
        if (!capture) {
          showMessage('feedbackCaptureExpired', true);
          return;
        }
        const image = validateFeedbackImage(await decodeImage(capture.dataUrl));
        if (loadId.current === id) openImage(id, image, capture.source);
      } catch {
        if (loadId.current === id) showMessage('feedbackCaptureExpired', true);
      }
    })();
    return () => { loadId.current += 1; };
  }, [launch, openImage, showMessage]);

  const loadFile = useCallback(async (file: File) => {
    const id = ++loadId.current;
    try {
      const image = await importFeedbackImage(file);
      if (loadId.current === id) openImage(id, image);
    } catch {
      if (loadId.current === id) showMessage('feedbackImportFailed', true);
    }
  }, [openImage, showMessage]);

  useEffect(() => {
    function onPaste(event: ClipboardEvent) {
      if (isEditingText(event.target)) return;
      const file = Array.from(event.clipboardData?.files ?? []).find((item) => decodeMimeType(item));
      if (!file) return;
      event.preventDefault();
      void loadFile(file);
    }
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [loadFile]);

  function commitSelection(rect: Rect) {
    setOpen((current) => {
      if (!current) return current;
      const { edit } = current;
      const next = tool === 'crop'
        ? { ...edit, crop: rect }
        : { ...edit, marks: [...edit.marks, { kind: tool, rect }] };
      return recordEdit(current, next);
    });
  }

  function undo() {
    setOpen((current) => {
      const previous = current?.history.at(-1);
      if (!current || !previous) return current;
      return { ...current, edit: previous, history: current.history.slice(0, -1) };
    });
  }

  function reset() {
    setOpen((current) => current && recordEdit(current, initialEdit(current.image)));
  }

  const expectationLabel = t('feedbackExpectation');
  const sourceText = open?.source ? formatFeedbackSource(open.source) : '';
  const canReset = open && (
    open.edit.marks.length > 0
    || open.edit.crop.width !== open.image.naturalWidth
    || open.edit.crop.height !== open.image.naturalHeight
  );

  function exportImage(current: OpenImage) {
    return exportFeedbackPng(current.image, current.edit, {
      text: expectation,
      label: expectationLabel,
      pixelRatio: current.pixelRatio,
    });
  }

  async function copyImage() {
    if (!open) return;
    try {
      await writePngToClipboard(exportImage(open));
      showMessage('feedbackImageCopied');
    } catch {
      showMessage('feedbackCopyFailed', true);
    }
  }

  async function downloadImage() {
    if (!open) return;
    try {
      downloadBlob(await exportImage(open), 'web-feedback.png');
    } catch {
      showMessage('feedbackDownloadFailed', true);
    }
  }

  async function copySource() {
    try {
      await navigator.clipboard.writeText(sourceText);
      showMessage('feedbackSourceCopied');
    } catch {
      showMessage('feedbackSourceCopyFailed', true);
    }
  }

  return (
    <main className="mx-auto min-h-screen w-full max-w-[100rem] px-4 py-6 sm:px-8 lg:py-9">
      <header className="mb-5 flex flex-wrap items-center justify-between gap-3 border-b border-line pb-4">
        <h1 className="text-xl font-semibold tracking-tight">{t('feedbackTitle')}</h1>
        <input
          ref={fileRef}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif"
          className="hidden"
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = '';
            if (file) void loadFile(file);
          }}
        />
        <button className="button" type="button" onClick={() => fileRef.current?.click()}>
          {t('feedbackImportImage')}
        </button>
      </header>
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_19rem]">
        <section className="min-w-0 overflow-hidden rounded-lg border border-line bg-surface">
          {open ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-3 py-2.5">
                <div className="flex flex-wrap gap-2">
                  {tools.map(({ id, label }) => (
                    <button
                      key={id}
                      className="button"
                      type="button"
                      aria-pressed={tool === id}
                      onClick={() => setTool(id)}
                    >
                      {t(label)}
                    </button>
                  ))}
                </div>
                <div className="flex gap-2">
                  <button className="button" type="button" disabled={!open.history.length} onClick={undo}>
                    {t('feedbackUndo')}
                  </button>
                  <button className="button" type="button" disabled={!canReset} onClick={reset}>
                    {t('feedbackReset')}
                  </button>
                </div>
              </div>
              <EditorCanvas key={open.id} image={open.image} edit={open.edit} tool={tool} onCommit={commitSelection} />
              <p id="feedback-canvas-hint" className="border-t border-line px-3 py-2 text-xs text-muted">
                {t('feedbackCanvasHint')}
              </p>
            </>
          ) : (
            <div className="grid min-h-64 place-items-center p-8 text-center text-sm text-muted"
              role={error ? 'alert' : 'status'}>
              {message && t(message)}
            </div>
          )}
        </section>
        {open && (
          <aside className="grid min-w-0 gap-3 rounded-lg border border-line bg-surface p-4">
            <label className="grid gap-1.5 font-semibold">
              {expectationLabel}
              <textarea
                className="field resize-y font-normal"
                rows={3}
                maxLength={240}
                value={expectation}
                onChange={(event) => setExpectation(event.currentTarget.value)}
              />
            </label>
            {expectation.trim() && (
              <ExportPreview
                image={open.image}
                edit={open.edit}
                text={previewText}
                label={expectationLabel}
                pixelRatio={open.pixelRatio}
              />
            )}
            <button type="button" className="button button-primary" onClick={copyImage}>
              {t('feedbackCopyImage')}
            </button>
            <button type="button" className="button" onClick={downloadImage}>
              {t('feedbackDownloadImage')}
            </button>
            {message && (
              <p role={error ? 'alert' : 'status'} className={error ? 'text-danger' : 'text-muted'}>
                {t(message)}
              </p>
            )}
            {sourceText && (
              <details key={open.id} className="grid gap-2 border-t border-line pt-3">
                <summary className="font-semibold">{t('feedbackSourceToggle')}</summary>
                <p className="my-2 text-xs text-muted">{t('feedbackSourceCheck')}</p>
                <pre className="mb-2 max-h-48 overflow-auto whitespace-pre-wrap break-all rounded border border-line bg-shell p-2 font-sans text-xs">{sourceText}</pre>
                <button type="button" className="button" onClick={copySource}>
                  {t('feedbackCopySource')}
                </button>
              </details>
            )}
          </aside>
        )}
      </div>
    </main>
  );
}
