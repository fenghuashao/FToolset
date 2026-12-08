import {
  consumeFeedbackCaptureMessage,
  startFeedbackCaptureMessage,
  type FeedbackCapture,
  type FeedbackCaptureFailure,
  type FeedbackCaptureTarget,
} from '../../shared/web-feedback';

export const feedbackCaptureMaxBytes = 16 * 1024 * 1024;
export const feedbackCaptureTtlMs = 30_000;

const maxPendingCaptures = 2;
const pngPrefix = 'data:image/png;base64,';
const editorPath = 'web-feedback.html';

type CaptureApi = Pick<typeof chrome, 'runtime' | 'tabs' | 'windows'>;
type CaptureResult = { capture: FeedbackCapture } | { reason: FeedbackCaptureFailure };

interface PendingCapture {
  capture: FeedbackCapture;
  expiresAt: number;
  timer: ReturnType<typeof setTimeout>;
}

function isCaptureTarget(value: unknown): value is FeedbackCaptureTarget {
  if (typeof value !== 'object' || value === null) return false;
  const { tabId, windowId, url, title } = value as Partial<FeedbackCaptureTarget>;
  return Number.isSafeInteger(tabId) && (tabId ?? -1) >= 0
    && Number.isSafeInteger(windowId) && (windowId ?? -1) >= 0
    && (url === undefined || typeof url === 'string')
    && (title === undefined || typeof title === 'string');
}

function canCaptureUrl(rawUrl: string | undefined): boolean {
  if (!rawUrl) return false;
  try {
    const { protocol, hostname, pathname } = new URL(rawUrl);
    if (protocol === 'file:') return true;
    if (protocol !== 'https:' && protocol !== 'http:') return false;
    if (hostname === 'chromewebstore.google.com') return false;
    return hostname !== 'chrome.google.com'
      || (pathname !== '/webstore' && !pathname.startsWith('/webstore/'));
  } catch {
    return false;
  }
}

async function capturePage(api: CaptureApi, target: FeedbackCaptureTarget): Promise<CaptureResult> {
  if (!canCaptureUrl(target.url)) return { reason: 'unavailable' };

  let changed = false;
  const markTargetChanged = (tabId: number) => {
    if (tabId === target.tabId) changed = true;
  };
  const onActivated: Parameters<typeof api.tabs.onActivated.addListener>[0] = ({ windowId, tabId }) => {
    if (windowId === target.windowId && tabId !== target.tabId) changed = true;
  };
  const onUpdated: Parameters<typeof api.tabs.onUpdated.addListener>[0] = (tabId, info) => {
    if (info.url !== undefined || info.status === 'loading') markTargetChanged(tabId);
  };
  const onReplaced: Parameters<typeof api.tabs.onReplaced.addListener>[0] = (_, removedTabId) => {
    markTargetChanged(removedTabId);
  };
  const onFocusChanged: Parameters<typeof api.windows.onFocusChanged.addListener>[0] = (windowId) => {
    if (windowId !== target.windowId) changed = true;
  };

  async function readActiveTarget(): Promise<chrome.tabs.Tab | undefined> {
    const [[tab], window] = await Promise.all([
      api.tabs.query({ active: true, windowId: target.windowId }),
      api.windows.get(target.windowId),
    ]);
    if (changed || !window.focused || !tab?.active || tab.id !== target.tabId
      || tab.windowId !== target.windowId || tab.url !== target.url || tab.pendingUrl !== undefined
      || tab.status === 'loading') return undefined;
    return tab;
  }

  // Observe focus and navigation before the first async check so an away-and-back
  // transition invalidates the capture even when both snapshots look identical.
  api.tabs.onActivated.addListener(onActivated);
  api.tabs.onUpdated.addListener(onUpdated);
  api.tabs.onRemoved.addListener(markTargetChanged);
  api.tabs.onDetached.addListener(markTargetChanged);
  api.tabs.onReplaced.addListener(onReplaced);
  api.windows.onFocusChanged.addListener(onFocusChanged);
  try {
    const before = await readActiveTarget();
    if (!before) return { reason: 'changed' };
    const dataUrl = await api.tabs.captureVisibleTab(target.windowId, { format: 'png' });
    if (changed) return { reason: 'changed' };
    const tab = await readActiveTarget();
    // Chrome 121+ also exposes the last activation time. Older versions use
    // the same focus checks and events without this additional observation.
    if (!tab || changed || tab.lastAccessed !== before.lastAccessed) return { reason: 'changed' };
    if (!dataUrl.startsWith(pngPrefix) || dataUrl.length === pngPrefix.length) {
      return { reason: 'unavailable' };
    }
    // The browser serializes PNG bytes as ASCII base64, so length is its byte count.
    if (dataUrl.length > feedbackCaptureMaxBytes) return { reason: 'too-large' };
    return {
      capture: {
        dataUrl,
        source: { url: tab.url, title: tab.title ?? target.title, viewportWidth: tab.width },
      },
    };
  } catch {
    return { reason: changed ? 'changed' : 'unavailable' };
  } finally {
    api.tabs.onActivated.removeListener(onActivated);
    api.tabs.onUpdated.removeListener(onUpdated);
    api.tabs.onRemoved.removeListener(markTargetChanged);
    api.tabs.onDetached.removeListener(markTargetChanged);
    api.tabs.onReplaced.removeListener(onReplaced);
    api.windows.onFocusChanged.removeListener(onFocusChanged);
  }
}

export function createFeedbackCaptureHandler(api: CaptureApi) {
  const pending = new Map<string, PendingCapture>();
  let capturing = false;

  function removeCapture(id: string): void {
    const item = pending.get(id);
    if (!item) return;
    clearTimeout(item.timer);
    pending.delete(id);
  }

  function consumeCapture(id: string): FeedbackCapture | null {
    const item = pending.get(id);
    removeCapture(id);
    return item && item.expiresAt > Date.now() ? item.capture : null;
  }

  function editorUrl(params: { captureId: string } | { reason: FeedbackCaptureFailure }): string {
    return api.runtime.getURL(`${editorPath}?${new URLSearchParams(params)}`);
  }

  async function openFallback(reason: FeedbackCaptureFailure, windowId?: number): Promise<boolean> {
    const url = editorUrl({ reason });
    if (windowId !== undefined) {
      try {
        await api.tabs.create({ url, windowId });
        return true;
      } catch {
        // The original window may have closed. Recovery does not contain its data.
      }
    }
    await api.tabs.create({ url });
    return true;
  }

  async function startCapture(target: FeedbackCaptureTarget | null): Promise<boolean> {
    if (capturing) return false;
    capturing = true;
    try {
      if (!target) return await openFallback('unavailable');
      const result = await capturePage(api, target);
      if ('reason' in result) return await openFallback(result.reason, target.windowId);

      const oldest = pending.keys().next().value;
      if (pending.size >= maxPendingCaptures && oldest !== undefined) removeCapture(oldest);
      const captureId = crypto.randomUUID();
      pending.set(captureId, {
        capture: result.capture,
        expiresAt: Date.now() + feedbackCaptureTtlMs,
        timer: setTimeout(() => removeCapture(captureId), feedbackCaptureTtlMs),
      });
      try {
        await api.tabs.create({ url: editorUrl({ captureId }), windowId: target.windowId });
        return true;
      } catch {
        removeCapture(captureId);
        return await openFallback('changed');
      }
    } finally {
      capturing = false;
    }
  }

  return (
    message: unknown,
    sender: chrome.runtime.MessageSender,
    respond: (response: unknown) => void,
  ): true | undefined => {
    if (typeof message !== 'object' || message === null || sender.id !== api.runtime.id) return;
    const { type, target, captureId } = message as {
      type?: unknown;
      target?: unknown;
      captureId?: unknown;
    };
    if (type === startFeedbackCaptureMessage && sender.url === api.runtime.getURL('popup.html')) {
      if (target !== null && !isCaptureTarget(target)) return;
      void startCapture(target).then(
        (opened) => respond({ opened }),
        () => respond({ opened: false }),
      );
      return true;
    }
    if (type === consumeFeedbackCaptureMessage && typeof captureId === 'string'
      && sender.url === editorUrl({ captureId })) {
      respond(consumeCapture(captureId));
    }
  };
}
