import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  consumeFeedbackCaptureMessage,
  startFeedbackCaptureMessage,
  type FeedbackCaptureTarget,
} from '../../src/shared/web-feedback';
import {
  createFeedbackCaptureHandler,
  feedbackCaptureMaxBytes,
  feedbackCaptureTtlMs,
} from '../../src/tools/web-feedback/capture';

const origin = 'chrome-extension://abcdefghijklmnop';
const id = new URL(origin).hostname;
const sourceUrl = 'https://example.test/internal/orders?item=123';
const target: FeedbackCaptureTarget = {
  tabId: 8,
  windowId: 4,
  url: sourceUrl,
  title: 'Internal order',
};
const png = 'data:image/png;base64,AA==';
const noBrowserWindow = -1;

function chromeEvent<Args extends unknown[]>() {
  const listeners = new Set<(...args: Args) => void>();
  return {
    addListener: (listener: (...args: Args) => void) => listeners.add(listener),
    removeListener: (listener: (...args: Args) => void) => listeners.delete(listener),
    emit: (...args: Args) => { for (const listener of listeners) listener(...args); },
    count: () => listeners.size,
  };
}

function makeHarness() {
  const activated = chromeEvent<[{ tabId: number; windowId: number }]>();
  const updated = chromeEvent<[number, { status?: string; url?: string }]>();
  const removed = chromeEvent<[number]>();
  const detached = chromeEvent<[number]>();
  const replaced = chromeEvent<[number, number]>();
  const focused = chromeEvent<[number]>();
  const tab = {
    id: target.tabId,
    windowId: target.windowId,
    active: true,
    url: target.url,
    title: target.title,
    width: 1280,
    status: 'complete',
  };
  const query = vi.fn().mockResolvedValue([tab]);
  const host = { id: target.windowId, focused: true, state: 'normal' };
  const windowGet = vi.fn().mockResolvedValue(host);
  const lastFocused = vi.fn().mockResolvedValue(host);
  const capture = vi.fn().mockResolvedValue(png);
  const create = vi.fn<(properties: chrome.tabs.CreateProperties) => Promise<void>>().mockResolvedValue(undefined);
  const getURL = (path: string) => `${origin}/${path}`;
  const handler = createFeedbackCaptureHandler({
    tabs: {
      query,
      captureVisibleTab: capture,
      create,
      onActivated: activated,
      onUpdated: updated,
      onRemoved: removed,
      onDetached: detached,
      onReplaced: replaced,
    },
    windows: {
      WINDOW_ID_NONE: noBrowserWindow,
      get: windowGet,
      getLastFocused: lastFocused,
      onFocusChanged: focused,
    },
    runtime: { id, getURL },
  } as unknown as Parameters<typeof createFeedbackCaptureHandler>[0]);

  function openPopup(sender: chrome.runtime.MessageSender = { id, url: getURL('popup.html') }) {
    const incoming = chromeEvent<[unknown]>();
    const disconnected = chromeEvent<[]>();
    let isFocused = true;
    let connected = true;
    let opened: ((response: unknown) => void) | undefined;
    const postMessage = vi.fn((payload: { type?: string; probeId?: number }) => {
      if (!connected) throw new Error('Popup port is disconnected');
      if (payload.type === 'feedback.confirm-focus') {
        // runtime.Port delivers in a later turn, including the popup's reply.
        void Promise.resolve().then(() => {
          if (connected) {
            incoming.emit({ type: 'feedback.focus', focused: isFocused, probeId: payload.probeId });
          }
        });
      } else {
        opened?.(payload);
      }
    });
    handler.handleConnect({
      name: 'feedback.capture',
      sender,
      onMessage: incoming,
      onDisconnect: disconnected,
      postMessage,
      disconnect: () => { connected = false; },
    } as unknown as chrome.runtime.Port);

    return {
      start(page: FeedbackCaptureTarget | null = target) {
        return new Promise<unknown>((resolve) => {
          opened = resolve;
          incoming.emit({ type: startFeedbackCaptureMessage, target: page, focused: isFocused });
        });
      },
      postMessage,
      setFocused(value: boolean, notify = true) {
        isFocused = value;
        if (!value && notify) incoming.emit({ type: 'feedback.focus', focused: false });
      },
      disconnect() {
        connected = false;
        disconnected.emit();
      },
    };
  }

  function start(page: FeedbackCaptureTarget | null = target) {
    return openPopup().start(page);
  }

  function editor() {
    const uri = create.mock.lastCall?.[0].url;
    if (!uri) throw new Error('Expected the service worker to open the feedback editor');
    return new URL(uri);
  }

  function consume(editorUrl = editor()): unknown {
    const responded = vi.fn();
    const captureId = editorUrl.searchParams.get('captureId');
    if (!captureId) throw new Error('The editor URL did not contain a captureId');
    handler.handleMessage({ type: consumeFeedbackCaptureMessage, captureId }, {
      id,
      url: editorUrl.href,
    }, responded);
    return responded.mock.calls[0]?.[0];
  }

  return {
    activated, updated, removed, detached, replaced, focused,
    query, tab, host, windowGet, lastFocused, capture, create, getURL, handler, start, openPopup, editor, consume,
    listeners: () => [activated, updated, removed, detached, replaced, focused]
      .reduce((count, event) => count + event.count(), 0),
  };
}

function expectDiscarded(session: ReturnType<typeof makeHarness>, reason = 'changed') {
  const fallback = session.editor();
  expect(fallback.pathname).toBe('/web-feedback.html');
  expect([...fallback.searchParams.entries()]).toEqual([['reason', reason]]);
  expect(fallback.href).not.toContain(png);
  expect(fallback.href).not.toContain(encodeURIComponent(sourceUrl));
  expect(session.consume(new URL(session.getURL('web-feedback.html?captureId=unissued')))).toBeNull();
}

afterEach(() => vi.useRealTimers());

describe('feedback capture', () => {
  it('checks the source before and after capture, then hands the PNG off once without putting it in the editor URL', async () => {
    const session = makeHarness();
    const popup = session.openPopup();

    await expect(popup.start()).resolves.toEqual({ opened: true });
    expect(session.query.mock.calls).toEqual([
      [{ active: true, windowId: target.windowId }],
      [{ active: true, windowId: target.windowId }],
    ]);
    expect(session.windowGet.mock.calls).toEqual([[target.windowId], [target.windowId]]);
    expect(session.lastFocused).toHaveBeenCalledTimes(2);
    const focusProbes = popup.postMessage.mock.calls.map(([message]) => message)
      .filter(({ type }) => type === 'feedback.confirm-focus');
    expect(new Set(focusProbes.map(({ probeId }) => probeId)).size).toBe(2);
    expect(session.capture).toHaveBeenCalledExactlyOnceWith(target.windowId, { format: 'png' });
    expect(session.editor().pathname).toBe('/web-feedback.html');
    expect([...session.editor().searchParams.keys()]).toEqual(['captureId']);
    expect(session.consume()).toEqual({
      dataUrl: png,
      source: { url: target.url, title: target.title, viewportWidth: 1280 },
    });
    expect(session.consume()).toBeNull();
    expect(session.listeners()).toBe(0);
  });

  it('only accepts capture from the native popup and consumption from the matching editor page', async () => {
    const session = makeHarness();
    const respond = vi.fn();
    const external = session.openPopup({
      id: 'other-extension',
      url: session.getURL('popup.html'),
    });
    const tabView = session.openPopup({
      id,
      url: session.getURL('popup.html?view=tab'),
    });
    void external.start();
    void tabView.start();
    session.handler.handleMessage({ type: startFeedbackCaptureMessage, target, focused: true }, {
      id,
      url: session.getURL('popup.html'),
    }, respond);
    expect(respond).not.toHaveBeenCalled();
    expect(external.postMessage).not.toHaveBeenCalled();
    expect(tabView.postMessage).not.toHaveBeenCalled();
    expect(session.capture).not.toHaveBeenCalled();

    await session.start();
    const url = session.editor();
    session.handler.handleMessage({ type: consumeFeedbackCaptureMessage, captureId: url.searchParams.get('captureId') }, {
      id,
      url: session.getURL('web-feedback.html?captureId=wrong-id'),
    }, respond);
    expect(respond).not.toHaveBeenCalled();
    expect(session.consume(url)).toMatchObject({ dataUrl: png });
  });

  it('expires unconsumed captures and enforces a deadline before the timer has run', async () => {
    vi.useFakeTimers();
    const session = makeHarness();
    await session.start();
    expect(vi.getTimerCount()).toBe(1);
    vi.setSystemTime(Date.now() + feedbackCaptureTtlMs);
    expect(session.consume()).toBeNull();
    expect(vi.getTimerCount()).toBe(0);

    await session.start();
    const now = Date.now();
    vi.advanceTimersByTime(feedbackCaptureTtlMs);
    vi.setSystemTime(now);
    expect(vi.getTimerCount()).toBe(0);
    expect(session.consume()).toBeNull();
  });

  it('holds at most two captures and isolates them by captureId', async () => {
    const session = makeHarness();
    await session.start();
    const first = session.editor();
    await session.start();
    const second = session.editor();
    await session.start();
    const third = session.editor();

    expect(new Set([first.href, second.href, third.href]).size).toBe(3);
    expect(session.consume(first)).toBeNull();
    expect(session.consume(second)).toMatchObject({ dataUrl: png });
    expect(session.consume(third)).toMatchObject({ dataUrl: png });
  });

  it('cannot read the old capture after the service worker restarts', async () => {
    const oldWorker = makeHarness();
    await oldWorker.start();
    const oldEditor = oldWorker.editor();
    expect(oldEditor.searchParams.has('captureId')).toBe(true);

    const restartedWorker = makeHarness();
    expect(restartedWorker.consume(oldEditor)).toBeNull();
    expect(oldWorker.consume(oldEditor)).toMatchObject({ dataUrl: png });
  });

  it('rejects a second in-flight capture without disrupting the original', async () => {
    const session = makeHarness();
    let finishCapture!: (dataUrl: string) => void;
    session.capture.mockImplementationOnce(() => new Promise<string>((resolve) => {
      finishCapture = resolve;
    }));
    const first = session.start();
    await vi.waitFor(() => expect(session.capture).toHaveBeenCalledOnce());

    await expect(session.start()).resolves.toEqual({ opened: false });
    expect(session.capture).toHaveBeenCalledOnce();
    expect(session.create).not.toHaveBeenCalled();
    finishCapture(png);
    await expect(first).resolves.toEqual({ opened: true });
    expect(session.create).toHaveBeenCalledOnce();
    expect(session.consume()).toMatchObject({ dataUrl: png, source: { url: target.url } });
  });

  it('opens an import fallback for images over the encoded size limit', async () => {
    const session = makeHarness();
    session.capture.mockResolvedValue(png + 'A'.repeat(feedbackCaptureMaxBytes));

    await expect(session.start()).resolves.toEqual({ opened: true });
    expect(session.editor().search).toBe('?reason=too-large');
  });

  it.each([
    'chrome://settings/',
    'https://chromewebstore.google.com/detail/example',
    'https://chrome.google.com/webstore/detail/example',
  ])('opens an import fallback without trying to capture the restricted page %s', async (url) => {
    const session = makeHarness();

    await session.start({ ...target, url });
    expect(session.capture).not.toHaveBeenCalled();
    expect(session.editor().search).toBe('?reason=unavailable');
  });

  it('opens an import fallback when unapproved file capture is rejected', async () => {
    const session = makeHarness();
    const url = 'file:///example.png';
    session.query.mockResolvedValue([{ ...session.tab, url }]);
    session.capture.mockRejectedValue(new Error('No file access'));

    await session.start({ ...target, url });
    expect(session.capture).toHaveBeenCalledOnce();
    expect(session.editor().search).toBe('?reason=unavailable');
    expect(session.listeners()).toBe(0);
  });

  it('rejects a stale tab even when the popup stays focused', async () => {
    const session = makeHarness();
    session.query.mockResolvedValueOnce([{ ...session.tab, id: 99 }]);
    await session.start();
    expectDiscarded(session);
    expect(session.capture).not.toHaveBeenCalled();
    expect(session.listeners()).toBe(0);
  });

  it('accepts an unfocused source window when it is the last focused window and the popup still has focus', async () => {
    const session = makeHarness();
    const host = { ...session.host, focused: false };
    session.windowGet.mockResolvedValue(host);
    session.lastFocused.mockResolvedValue(host);
    session.capture.mockImplementationOnce(async () => {
      session.focused.emit(noBrowserWindow);
      return png;
    });

    await expect(session.start()).resolves.toEqual({ opened: true });
    expect(session.consume()).toMatchObject({ dataUrl: png, source: { url: target.url } });
  });

  it('rejects an unfocused source that is no longer the last focused window', async () => {
    const session = makeHarness();
    session.windowGet.mockResolvedValue({ ...session.host, focused: false });
    session.lastFocused.mockResolvedValue({ id: 5, focused: true, state: 'normal' });

    await session.start();
    expectDiscarded(session);
    expect(session.capture).not.toHaveBeenCalled();
  });

  it('rejects a minimized source even when the popup replies with focus', async () => {
    const session = makeHarness();
    const minimized = { ...session.host, focused: false, state: 'minimized' };
    session.windowGet.mockResolvedValue(minimized);
    session.lastFocused.mockResolvedValue(minimized);

    await session.start();
    expectDiscarded(session);
    expect(session.capture).not.toHaveBeenCalled();
  });

  it('discards the result after a popup blur and refocus even though the last focused window never changes', async () => {
    const session = makeHarness();
    const popup = session.openPopup();
    const host = { ...session.host, focused: false };
    session.windowGet.mockResolvedValue(host);
    session.lastFocused.mockResolvedValue(host);
    session.capture.mockImplementationOnce(async () => {
      session.focused.emit(noBrowserWindow);
      popup.setFocused(false);
      popup.setFocused(true);
      return png;
    });

    await popup.start();
    expectDiscarded(session);
    expect(session.listeners()).toBe(0);
  });

  it('discards the result when the originating popup disconnects during capture', async () => {
    const session = makeHarness();
    const popup = session.openPopup();
    session.capture.mockImplementationOnce(async () => {
      popup.disconnect();
      return png;
    });

    void popup.start();
    await vi.waitFor(() => expect(session.create).toHaveBeenCalledOnce());
    expectDiscarded(session);
    expect(session.listeners()).toBe(0);
  });

  it('checks fresh popup focus after capture even without receiving a blur event', async () => {
    const session = makeHarness();
    const popup = session.openPopup();
    session.capture.mockImplementationOnce(async () => {
      popup.setFocused(false, false);
      return png;
    });

    await popup.start();
    expectDiscarded(session);
  });

  it('returns a loading reason when the unchanged target was already loading', async () => {
    const session = makeHarness();
    session.query.mockResolvedValue([{ ...session.tab, status: 'loading' }]);
    await session.start();
    expectDiscarded(session, 'loading');
    expect(session.capture).not.toHaveBeenCalled();
    expect(session.listeners()).toBe(0);
  });

  it('fails closed if activeTab does not provide a page URL', async () => {
    const session = makeHarness();
    await session.start({ ...target, url: undefined, title: undefined });
    expect(session.capture).not.toHaveBeenCalled();
    expect(session.editor().search).toBe('?reason=unavailable');
  });

  it('discards a request when focus switches and returns before the first snapshot settles', async () => {
    const session = makeHarness();
    session.windowGet.mockImplementationOnce(async () => {
      session.focused.emit(5);
      session.focused.emit(target.windowId);
      return session.host;
    });

    await session.start();
    expect(session.capture).not.toHaveBeenCalled();
    expectDiscarded(session);
    expect(session.listeners()).toBe(0);
  });

  it('checks whether the tab navigated even when no update event arrived', async () => {
    const session = makeHarness();
    session.query.mockResolvedValueOnce([session.tab])
      .mockResolvedValueOnce([{ ...session.tab, url: 'https://example.test/other' }]);

    await session.start();
    expect(session.capture).toHaveBeenCalledOnce();
    expectDiscarded(session);
  });

  it('uses last activation time on newer Chrome if a tab activation event was delayed', async () => {
    const session = makeHarness();
    session.query.mockResolvedValueOnce([{ ...session.tab, lastAccessed: 100 }])
      .mockResolvedValueOnce([{ ...session.tab, lastAccessed: 200 }]);

    await session.start();
    expect(session.capture).toHaveBeenCalledOnce();
    expect(session.editor().search).toBe('?reason=changed');
  });

  it.each([
    ['tab switch and return on Chrome 111–120 without lastAccessed', (session: ReturnType<typeof makeHarness>) => {
      session.activated.emit({ windowId: target.windowId, tabId: 9 });
      session.activated.emit({ windowId: target.windowId, tabId: target.tabId });
    }],
    ['window focus switch and return', (session: ReturnType<typeof makeHarness>) => {
      session.focused.emit(5);
      session.focused.emit(target.windowId);
    }],
    ['same-URL reload on Chrome 111–120 without lastAccessed', (session: ReturnType<typeof makeHarness>) => {
      session.updated.emit(target.tabId, { status: 'loading' });
      session.updated.emit(target.tabId, { status: 'complete' });
    }],
    ['same-document URL update', (session: ReturnType<typeof makeHarness>) => {
      session.updated.emit(target.tabId, { url: `${target.url}#details` });
    }],
    ['tab removal', (session: ReturnType<typeof makeHarness>) => session.removed.emit(target.tabId)],
    ['tab detachment', (session: ReturnType<typeof makeHarness>) => session.detached.emit(target.tabId)],
    ['tab replacement', (session: ReturnType<typeof makeHarness>) => session.replaced.emit(9, target.tabId)],
  ])('discards the PNG after a %s and stops listening before opening the fallback', async (_, change) => {
    const session = makeHarness();
    session.capture.mockImplementationOnce(async () => { change(session); return png; });
    session.create.mockImplementationOnce(async () => { expect(session.listeners()).toBe(0); });

    await session.start();
    expectDiscarded(session);
  });

  it('discards the stored image if the source window closes before its editor can open', async () => {
    vi.useFakeTimers();
    const session = makeHarness();
    session.create.mockRejectedValueOnce(new Error('Window closed'));

    await session.start();
    expect(session.editor().search).toBe('?reason=changed');
    expect(session.create.mock.lastCall?.[0]).not.toHaveProperty('windowId');
    expect(vi.getTimerCount()).toBe(0);
    const firstUrl = session.create.mock.calls[0]?.[0].url;
    if (!firstUrl) throw new Error('Expected an attempt to open the captured image');
    expect(session.consume(new URL(firstUrl))).toBeNull();
  });
});
