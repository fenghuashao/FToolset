import {
  confirmFeedbackFocusMessage,
  consumeFeedbackCaptureMessage,
  feedbackCapturePortName,
  feedbackFocusMessage,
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
const focusCheckTimeoutMs = 3_000;

type CaptureApi = Pick<typeof chrome, 'runtime' | 'tabs' | 'windows'>;
type CaptureResult = { capture: FeedbackCapture } | { reason: FeedbackCaptureFailure };

interface PopupFocus {
  isValid(): boolean;
  confirm(): Promise<boolean>;
}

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

async function capturePage(api: CaptureApi, target: FeedbackCaptureTarget, popup: PopupFocus): Promise<CaptureResult> {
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
    // A native Action Popup can leave its host window unfocused. Only the live
    // Popup's focus checks can distinguish this from leaving Chrome.
    if (windowId !== target.windowId && windowId !== api.windows.WINDOW_ID_NONE) changed = true;
  };

  async function readActiveTarget(): Promise<chrome.tabs.Tab | undefined> {
    const [[tab], window, lastFocused] = await Promise.all([
      api.tabs.query({ active: true, windowId: target.windowId }),
      api.windows.get(target.windowId),
      api.windows.getLastFocused(),
    ]);
    if (changed || !popup.isValid() || lastFocused.id !== target.windowId
      || window.state === 'minimized' || lastFocused.state === 'minimized'
      || !tab?.active || tab.id !== target.tabId
      || tab.windowId !== target.windowId || tab.url !== target.url || tab.pendingUrl !== undefined
    ) return undefined;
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
    if (before.status === 'loading') return { reason: 'loading' };
    if (!await popup.confirm() || changed) return { reason: 'changed' };
    const dataUrl = await api.tabs.captureVisibleTab(target.windowId, { format: 'png' });
    if (changed || !popup.isValid()) return { reason: 'changed' };
    const tab = await readActiveTarget();
    // Chrome 121+ also exposes the last activation time. Older versions use
    // the same focus checks and events without this additional observation.
    if (!tab || tab.status === 'loading' || tab.lastAccessed !== before.lastAccessed
      || !await popup.confirm() || changed) return { reason: 'changed' };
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
    return { reason: changed || !popup.isValid() ? 'changed' : 'unavailable' };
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

  async function startCapture(target: FeedbackCaptureTarget | null, popup: PopupFocus): Promise<boolean> {
    if (capturing) return false;
    capturing = true;
    try {
      if (!target) return await openFallback('unavailable');
      const result = await capturePage(api, target, popup);
      if ('reason' in result) return await openFallback(result.reason, target.windowId);
      if (!popup.isValid()) return await openFallback('changed', target.windowId);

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

  function handleConnect(port: chrome.runtime.Port): void {
    if (port.name !== feedbackCapturePortName || port.sender?.id !== api.runtime.id
      || port.sender.url !== api.runtime.getURL('popup.html')) return;

    let started = false;
    let valid = true;
    let nextProbeId = 0;
    let probe: { id: number; timer: ReturnType<typeof setTimeout>; resolve: (focused: boolean) => void } | undefined;

    function settleFocus(focused: boolean) {
      const current = probe;
      if (!current) return;
      probe = undefined;
      clearTimeout(current.timer);
      current.resolve(focused);
    }

    function invalidate() {
      valid = false;
      settleFocus(false);
    }

    const popup: PopupFocus = {
      isValid: () => valid,
      confirm: () => {
        if (!valid) return Promise.resolve(false);
        return new Promise<boolean>((resolve) => {
          const id = ++nextProbeId;
          probe = { id, resolve, timer: setTimeout(invalidate, focusCheckTimeoutMs) };
          try {
            port.postMessage({ type: confirmFeedbackFocusMessage, probeId: id });
          } catch {
            invalidate();
          }
        });
      },
    };

    function respond(opened: boolean) {
      try {
        port.postMessage({ opened });
      } catch {
        // Opening the workbench normally closes the native Popup.
      }
    }

    port.onDisconnect.addListener(invalidate);
    port.onMessage.addListener((message: unknown) => {
      if (typeof message !== 'object' || message === null) return;
      const { type, target, focused, probeId } = message as {
        type?: unknown;
        target?: unknown;
        focused?: unknown;
        probeId?: unknown;
      };
      if (type === feedbackFocusMessage) {
        if (focused === false) invalidate();
        if (focused === true && probe && probe.id === probeId) settleFocus(true);
        return;
      }
      if (type !== startFeedbackCaptureMessage || started || (target !== null && !isCaptureTarget(target))) return;
      started = true;
      if (focused !== true) invalidate();
      void startCapture(target, popup).then(respond, () => respond(false));
    });
  }

  function handleMessage(
    message: unknown,
    sender: chrome.runtime.MessageSender,
    respond: (response: unknown) => void,
  ): void {
    if (typeof message !== 'object' || message === null || sender.id !== api.runtime.id) return;
    const { type, captureId } = message as {
      type?: unknown;
      captureId?: unknown;
    };
    if (type === consumeFeedbackCaptureMessage && typeof captureId === 'string'
      && sender.url === editorUrl({ captureId })) {
      respond(consumeCapture(captureId));
    }
  }

  return { handleConnect, handleMessage };
}
