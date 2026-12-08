import { type ClipboardEvent, useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '../../shared/Icon';
import { t, type MessageKey } from '../../shared/i18n';
import type { ToolProps } from '../registry';
import {
  escapeJsonText,
  hasUnsupportedXmlCharacters,
  formatJsonValue,
  jsonToTypeScript,
  jsonToXml,
  minifyJsonValue,
  sortJsonKeys,
  unescapeJsonText,
} from './converters';
import { evaluateJsFilter, type JsFilterResult } from './js-filter';
import { JsonTree } from './JsonTree';
import { autoConvertToJson, parseJsonStrict } from './parsers';
import type { DetectedFormat, JsonValue } from './types';

type EditorViewMode = 'code' | 'tree';
type ExportFormat = 'xml' | 'ts' | null;

const MAX_UNDO_STEPS = 10;
const LARGE_JSON_THRESHOLD = 50_000;
const FILTER_DEBOUNCE_MS = 150;

function formatSourceLabel(format: DetectedFormat): string {
  switch (format) {
    case 'json':
      return 'JSON';
    case 'url-params':
      return t('jsonFormatUrlParams');
    case 'xml':
      return 'XML';
    case 'yaml':
      return 'YAML';
  }
}

function summarizeJson(value: JsonValue): string {
  if (Array.isArray(value)) {
    return t('jsonSummaryArray', String(value.length));
  }
  if (value !== null && typeof value === 'object') {
    return t('jsonSummaryObject', String(Object.keys(value).length));
  }
  if (value === null) return 'null';
  return typeof value;
}

function resolveInitialState(launchText?: string, restoreDraft?: boolean): {
  text: string;
  convertedFrom: Exclude<DetectedFormat, 'json'> | null;
  undoStack: string[];
} {
  if (!launchText) {
    return { text: '', convertedFrom: null, undoStack: [] };
  }
  if (restoreDraft || parseJsonStrict(launchText).ok) {
    return { text: launchText, convertedFrom: null, undoStack: [] };
  }
  const converted = autoConvertToJson(launchText, 2);
  if (converted.ok && converted.format !== 'json') {
    return {
      text: converted.formatted,
      convertedFrom: converted.format,
      undoStack: [launchText],
    };
  }
  return { text: launchText, convertedFrom: null, undoStack: [] };
}

export default function JsonEditor({ launchText, restoreDraft, reportDraft }: ToolProps) {
  const initialState = useMemo(() => resolveInitialState(launchText, restoreDraft), [launchText, restoreDraft]);

  const [text, setText] = useState(initialState.text);
  const [undoStack, setUndoStack] = useState<string[]>(initialState.undoStack);
  const [convertedFrom, setConvertedFrom] = useState<Exclude<DetectedFormat, 'json'> | null>(
    initialState.convertedFrom,
  );
  const [indent, setIndent] = useState<2 | 4>(2);
  const [viewMode, setViewMode] = useState<EditorViewMode>('code');
  const [exportFormat, setExportFormat] = useState<ExportFormat>(null);
  const [filterExpr, setFilterExpr] = useState('');
  const [debouncedFilterExpr, setDebouncedFilterExpr] = useState('');
  const [toast, setToast] = useState<{ message: string; error: boolean }>();

  const filterInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    reportDraft?.(text);
  }, [text, reportDraft]);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(undefined), 3200);
    return () => window.clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    if (text.length <= LARGE_JSON_THRESHOLD) {
      setDebouncedFilterExpr(filterExpr);
      return;
    }
    const timer = window.setTimeout(() => {
      setDebouncedFilterExpr(filterExpr);
    }, FILTER_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [filterExpr, text.length]);

  const trimmed = text.trim();
  const parsed = useMemo(() => (trimmed ? parseJsonStrict(text) : null), [text, trimmed]);

  const sourceAttempt = useMemo(
    () => parsed && !parsed.ok ? autoConvertToJson(text, indent) : null,
    [parsed, text, indent],
  );
  const convertibleCandidate = sourceAttempt?.ok ? sourceAttempt : null;
  const syntaxError = sourceAttempt && !sourceAttempt.ok ? sourceAttempt : null;
  const unsafeNumber = syntaxError?.error.code === 'unsafe-number';

  const exportOutput = useMemo(() => {
    if (!exportFormat || !parsed?.ok) return '';
    if (exportFormat === 'ts') return jsonToTypeScript(parsed.value);
    const xml = jsonToXml(parsed.value);
    return hasUnsupportedXmlCharacters(xml) ? null : xml;
  }, [exportFormat, parsed]);

  const filterResult: JsFilterResult | null = useMemo(() => {
    if (!parsed?.ok || !debouncedFilterExpr.trim()) return null;
    return evaluateJsFilter(parsed.value, debouncedFilterExpr, indent);
  }, [parsed, debouncedFilterExpr, indent]);

  const activeViewMode: EditorViewMode = viewMode === 'tree' && parsed?.ok ? 'tree' : 'code';

  function pushUndo(previousText: string) {
    setUndoStack((stack) => [...stack.slice(-(MAX_UNDO_STEPS - 1)), previousText]);
  }

  function updateTextWithUndo(nextText: string, sourceFormat: Exclude<DetectedFormat, 'json'> | null = null) {
    if (nextText === text) return;
    pushUndo(text);
    setText(nextText);
    setConvertedFrom(sourceFormat);
  }

  function handlePaste(event: ClipboardEvent<HTMLTextAreaElement>) {
    const pasted = event.clipboardData.getData('text');
    if (!pasted.trim()) return;

    const el = event.currentTarget;
    const replacesWhole =
      text.trim() === '' || (el.selectionStart === 0 && el.selectionEnd === text.length);
    if (!replacesWhole) return;

    const converted = autoConvertToJson(pasted, indent);
    if (!converted.ok) return;

    if (converted.format !== 'json') {
      event.preventDefault();
      if (text) pushUndo(text);
      else pushUndo(pasted);
      setText(converted.formatted);
      setConvertedFrom(converted.format);
      setToast({
        message: t('jsonAutoConvertedToast', formatSourceLabel(converted.format)),
        error: false,
      });
      return;
    }

    if (pasted.trim() !== converted.formatted) {
      event.preventDefault();
      if (text) pushUndo(text);
      setText(converted.formatted);
      setConvertedFrom(null);
    }
  }

  function handleFormat() {
    if (!trimmed) return;
    const result = sourceAttempt ?? autoConvertToJson(text, indent);
    if (!result.ok) {
      setToast({ message: t('jsonInvalidAction'), error: true });
      return;
    }
    if (result.formatted === text) {
      setToast({ message: t('jsonAlreadyFormatted'), error: false });
      return;
    }
    updateTextWithUndo(result.formatted, result.format === 'json' ? null : result.format);
    if (result.format !== 'json') {
      setToast({
        message: t('jsonAutoConvertedToast', formatSourceLabel(result.format)),
        error: false,
      });
    }
  }

  function handleMinify() {
    if (!parsed?.ok) {
      setToast({ message: t('jsonInvalidAction'), error: true });
      return;
    }
    const minified = minifyJsonValue(parsed.value);
    if (minified === text) {
      setToast({ message: t('jsonAlreadyMinified'), error: false });
      return;
    }
    updateTextWithUndo(minified);
  }

  function handleEscape() {
    if (!trimmed) return;
    const escaped = escapeJsonText(text);
    updateTextWithUndo(escaped);
  }

  function handleUnescape() {
    if (!trimmed) return;
    const result = unescapeJsonText(text, indent);
    if (!result.ok) {
      setToast({ message: t('jsonUnescapeError'), error: true });
      return;
    }
    updateTextWithUndo(result.text);
  }

  function handleSortKeys() {
    if (!parsed?.ok) {
      setToast({ message: t('jsonInvalidAction'), error: true });
      return;
    }
    const sorted = formatJsonValue(sortJsonKeys(parsed.value), indent);
    if (sorted === text) {
      setToast({ message: t('jsonAlreadySorted'), error: false });
      return;
    }
    updateTextWithUndo(sorted);
  }

  function handleConvertCandidate() {
    if (!convertibleCandidate) return;
    updateTextWithUndo(convertibleCandidate.formatted, convertibleCandidate.format as Exclude<DetectedFormat, 'json'>);
    setToast({
      message: t('jsonAutoConvertedToast', formatSourceLabel(convertibleCandidate.format as Exclude<DetectedFormat, 'json'>)),
      error: false,
    });
  }

  function handleUndo() {
    const previous = undoStack[undoStack.length - 1];
    if (previous === undefined) return;
    setText(previous);
    setUndoStack((stack) => stack.slice(0, -1));
    setConvertedFrom(null);
  }

  function handleClear() {
    if (!text && !filterExpr) return;
    if (text) pushUndo(text);
    setText('');
    setFilterExpr('');
    setDebouncedFilterExpr('');
    setExportFormat(null);
    setConvertedFrom(null);
    setViewMode('code');
  }

  async function copyText(value: string, successKey: MessageKey) {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      setToast({ message: t(successKey), error: false });
    } catch {
      setToast({ message: t('jsonCopyError'), error: true });
    }
  }

  function applyFilterToEditor() {
    if (!filterResult?.ok) return;
    const next = filterResult.formatted;
    if (next === 'undefined') {
      setToast({ message: t('jsonFilterApplyUndefined'), error: true });
      return;
    }
    updateTextWithUndo(next);
    setFilterExpr('');
    setDebouncedFilterExpr('');
    setToast({ message: t('jsonFilterApplied'), error: false });
  }

  function handleTreeSelectPath(path: string) {
    setFilterExpr(path);
    setDebouncedFilterExpr(path);
    filterInputRef.current?.focus();
  }

  function toggleExport(format: Exclude<ExportFormat, null>) {
    if (!parsed?.ok) {
      setToast({ message: t('jsonInvalidAction'), error: true });
      return;
    }
    setExportFormat((current) => (current === format ? null : format));
  }

  const validJson = Boolean(parsed?.ok);

  return (
    <div className="grid gap-3">
      {/* Top mode & status row */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div
          aria-label={t('jsonViewModeLabel')}
          className="inline-flex rounded-lg border border-line bg-surface p-0.5"
          role="group"
        >
          <button
            aria-pressed={activeViewMode === 'code'}
            className={`min-h-7 rounded-md px-2.5 py-1 text-xs font-semibold ${
              activeViewMode === 'code' ? 'bg-tint text-accent' : 'text-muted hover:text-ink'
            }`}
            onClick={() => setViewMode('code')}
            type="button"
          >
            {t('jsonViewCode')}
          </button>
          <button
            aria-pressed={activeViewMode === 'tree'}
            className={`min-h-7 rounded-md px-2.5 py-1 text-xs font-semibold disabled:cursor-default disabled:opacity-40 ${
              activeViewMode === 'tree' ? 'bg-tint text-accent' : 'text-muted hover:text-ink'
            }`}
            disabled={!validJson}
            onClick={() => setViewMode('tree')}
            type="button"
          >
            {t('jsonViewTree')}
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          {validJson && parsed?.ok && (
            <span className="rounded-md border border-line bg-surface px-2 py-0.5 text-[11px] font-medium text-muted">
              {summarizeJson(parsed.value)}
            </span>
          )}
          <button
            aria-label={t('jsonIndentLabel')}
            className="button min-h-7 px-2 py-0.5 text-[11px]"
            onClick={() => setIndent((prev) => (prev === 2 ? 4 : 2))}
            title={t('jsonIndentLabel')}
            type="button"
          >
            {t('jsonIndentSpaces', String(indent))}
          </button>
        </div>
      </div>

      {/* Format, transform & convert actions */}
      <div className="flex flex-wrap items-center gap-1.5">
        <button
          className="button min-h-8 px-2 py-1 text-xs"
          disabled={!trimmed || unsafeNumber}
          onClick={handleFormat}
          type="button"
        >
          {t('jsonActionFormat')}
        </button>
        <button
          className="button min-h-8 px-2 py-1 text-xs"
          disabled={!validJson}
          onClick={handleMinify}
          type="button"
        >
          {t('jsonActionMinify')}
        </button>
        <button
          className="button min-h-8 px-2 py-1 text-xs"
          disabled={!trimmed}
          onClick={handleEscape}
          type="button"
        >
          {t('jsonActionEscape')}
        </button>
        <button
          className="button min-h-8 px-2 py-1 text-xs"
          disabled={!trimmed}
          onClick={handleUnescape}
          type="button"
        >
          {t('jsonActionUnescape')}
        </button>
        <button
          className="button min-h-8 px-2 py-1 text-xs"
          disabled={!validJson}
          onClick={handleSortKeys}
          type="button"
        >
          {t('jsonActionSortKeys')}
        </button>
        <button
          aria-pressed={exportFormat === 'xml'}
          className="button min-h-8 px-2 py-1 text-xs"
          disabled={!validJson}
          onClick={() => toggleExport('xml')}
          type="button"
        >
          {t('jsonActionToXml')}
        </button>
        <button
          aria-pressed={exportFormat === 'ts'}
          className="button min-h-8 px-2 py-1 text-xs"
          disabled={!validJson}
          onClick={() => toggleExport('ts')}
          type="button"
        >
          {t('jsonActionToTs')}
        </button>
      </div>

      {/* Auto-converted info banner */}
      {convertedFrom && (
        <div
          className="flex items-center justify-between gap-2 rounded-lg border border-accent/40 bg-tint px-2.5 py-1.5 text-xs text-accent"
          role="status"
        >
          <span>{t('jsonAutoConvertedBanner', formatSourceLabel(convertedFrom))}</span>
          <button
            className="underline hover:no-underline"
            onClick={() => setConvertedFrom(null)}
            type="button"
          >
            {t('jsonDismiss')}
          </button>
        </div>
      )}

      {/* Convertible non-JSON format banner (when typed/filled instead of pasted) */}
      {convertibleCandidate && (
        <div
          className="flex items-center justify-between gap-2 rounded-lg border border-accent/40 bg-tint px-2.5 py-1.5 text-xs text-ink"
          role="status"
        >
          <span>
            {t(
              'jsonDetectedConvertHint',
              formatSourceLabel(convertibleCandidate.format as Exclude<DetectedFormat, 'json'>),
            )}
          </span>
          <button
            className="button button-primary min-h-7 shrink-0 px-2 py-0.5 text-xs"
            onClick={handleConvertCandidate}
            type="button"
          >
            {t('jsonConvertNow')}
          </button>
        </div>
      )}

      {syntaxError && (
        <div
          className="flex items-start gap-2 rounded-lg border border-danger/40 bg-surface px-2.5 py-2 text-xs text-danger"
          role="alert"
        >
          <span className="mt-0.5 shrink-0">
            <Icon name="alert" size={14} />
          </span>
          <p className="min-w-0 break-words">
            {t('jsonSyntaxErrorLineCol', [
              String(syntaxError.error.line),
              String(syntaxError.error.column),
              formatSourceLabel(syntaxError.format),
              unsafeNumber ? t('jsonUnsafeNumber') : syntaxError.error.message,
            ])}
          </p>
        </div>
      )}

      {/* Main Editor + Optional Side-by-side Export Panel in wide tab mode */}
      <div className={exportFormat && validJson ? 'grid gap-3 sm:grid-cols-2' : 'grid gap-3'}>
        <div className="grid min-w-0 gap-1.5">
          <label className="sr-only" htmlFor="json-editor-input">
            {t('jsonInputLabel')}
          </label>
          {activeViewMode === 'code' ? (
            <textarea
              aria-label={t('jsonInputLabel')}
              className="field min-h-44 resize-y font-mono text-xs leading-relaxed sm:min-h-72"
              id="json-editor-input"
              onChange={(event) => {
                setText(event.currentTarget.value);
                if (convertedFrom) setConvertedFrom(null);
              }}
              onPaste={handlePaste}
              placeholder={t('jsonInputPlaceholder')}
              rows={9}
              spellCheck={false}
              value={text}
            />
          ) : (
            parsed?.ok && <JsonTree onSelectPath={handleTreeSelectPath} value={parsed.value} />
          )}
        </div>

        {/* XML / TypeScript converted output panel */}
        {exportFormat && validJson && (
          <section className="grid min-w-0 content-start gap-2 rounded-xl border border-line bg-surface p-2.5">
            <div className="flex items-center justify-between gap-2">
              <label className="text-xs font-semibold text-ink" htmlFor="json-export-output">
                {exportFormat === 'xml' ? t('jsonExportXmlTitle') : t('jsonExportTsTitle')}
              </label>
              <div className="flex items-center gap-1">
                <button
                  className="button min-h-7 px-2 py-0.5 text-xs"
                  disabled={exportOutput === null}
                  onClick={() => {
                    if (exportOutput !== null) void copyText(exportOutput, 'jsonExportCopied');
                  }}
                  type="button"
                >
                  <Icon name="copy" size={13} />
                  {t('jsonCopy')}
                </button>
                <button
                  aria-label={t('jsonClosePanel')}
                  className="button button-plain min-h-7 px-1.5 py-0.5"
                  onClick={() => setExportFormat(null)}
                  title={t('jsonClosePanel')}
                  type="button"
                >
                  <Icon name="close" size={14} />
                </button>
              </div>
            </div>
            {exportOutput === null ? (
              <p className="text-xs text-muted" role="alert">{t('jsonXmlUnsupportedCharacters')}</p>
            ) : (
              <textarea
                className="field min-h-36 resize-y font-mono text-xs leading-relaxed sm:min-h-60"
                id="json-export-output"
                readOnly
                rows={8}
                spellCheck={false}
                value={exportOutput}
              />
            )}
          </section>
        )}
      </div>

      {/* Primary editor utility buttons */}
      <div className="flex flex-wrap items-center gap-1.5">
        <button
          className="button button-primary"
          disabled={!trimmed}
          onClick={() => void copyText(text, 'jsonCopySuccess')}
          type="button"
        >
          <Icon name="copy" size={15} />
          {t('jsonCopyJson')}
        </button>
        <button
          className="button"
          disabled={undoStack.length === 0}
          onClick={handleUndo}
          type="button"
        >
          <Icon name="undo" size={14} />
          {t('jsonUndo')}
        </button>
        <button
          className="button button-plain ml-auto"
          disabled={!text && !filterExpr}
          onClick={handleClear}
          type="button"
        >
          {t('jsonClear')}
        </button>
      </div>

      {/* Bottom JavaScript Filter Bar */}
      <section className="grid gap-2 rounded-xl border border-line bg-surface p-2.5">
        <div className="flex items-center justify-between gap-2">
          <label className="flex items-center gap-1.5 text-xs font-semibold text-ink" htmlFor="json-js-filter">
            <Icon name="filter" size={14} />
            {t('jsonFilterLabel')}
          </label>
          <span className="text-[11px] text-muted">{t('jsonFilterHint')}</span>
        </div>

        <div className="relative flex items-center">
          <span
            aria-hidden="true"
            className="pointer-events-none absolute left-2.5 font-mono text-xs font-bold text-accent"
          >
            &gt;
          </span>
          <input
            aria-label={t('jsonFilterLabel')}
            className="field h-9 py-1.5 pl-7 pr-8 font-mono text-xs"
            disabled={!validJson}
            id="json-js-filter"
            onChange={(event) => setFilterExpr(event.currentTarget.value)}
            placeholder={t('jsonFilterPlaceholder')}
            ref={filterInputRef}
            spellCheck={false}
            type="text"
            value={filterExpr}
          />
          {filterExpr && (
            <button
              aria-label={t('jsonFilterClear')}
              className="absolute right-1.5 inline-flex size-6 items-center justify-center rounded text-muted hover:bg-tint hover:text-accent"
              onClick={() => {
                setFilterExpr('');
                setDebouncedFilterExpr('');
              }}
              type="button"
            >
              <Icon name="close" size={13} />
            </button>
          )}
        </div>

        {filterResult && (
          filterResult.ok ? (
            <div className="grid gap-2">
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <label className="text-xs font-semibold text-muted" htmlFor="json-filter-output">
                  {t('jsonFilterResultLabel')}
                </label>
                <div className="flex items-center gap-1.5">
                  <button
                    className="button min-h-7 px-2 py-0.5 text-xs"
                    onClick={() => void copyText(filterResult.formatted, 'jsonFilterCopied')}
                    type="button"
                  >
                    <Icon name="copy" size={13} />
                    {t('jsonCopy')}
                  </button>
                  <button
                    className="button button-primary min-h-7 px-2 py-0.5 text-xs"
                    disabled={filterResult.formatted === 'undefined'}
                    onClick={applyFilterToEditor}
                    type="button"
                  >
                    {t('jsonFilterApply')}
                  </button>
                </div>
              </div>
              <textarea
                className="field min-h-24 resize-y font-mono text-xs leading-relaxed sm:min-h-36"
                id="json-filter-output"
                readOnly
                rows={5}
                spellCheck={false}
                value={filterResult.formatted}
              />
            </div>
          ) : (
            <p className="flex items-start gap-1.5 text-xs text-danger" role="alert">
              <span className="mt-0.5 shrink-0">
                <Icon name="alert" size={13} />
              </span>
              <span className="min-w-0 break-words">{filterResult.error}</span>
            </p>
          )
        )}
      </section>

      {toast && (
        <div
          className="pointer-events-none fixed inset-x-3 bottom-3 z-10 flex justify-center"
          role={toast.error ? 'alert' : 'status'}
        >
          <p className="inline-flex items-center gap-2 rounded-lg border border-line bg-surface px-3 py-2 text-xs text-ink shadow-md">
            <span className={toast.error ? 'text-danger' : 'text-accent'}>
              <Icon name={toast.error ? 'alert' : 'check'} size={15} />
            </span>
            {toast.message}
          </p>
        </div>
      )}
    </div>
  );
}
