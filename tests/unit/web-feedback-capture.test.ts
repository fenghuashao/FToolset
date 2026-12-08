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
const target: FeedbackCaptureTarget = {
  tabId: 8,
  windowId: 4,
  url: 'https://example.test/internal/orders?item=123',
  title: 'Internal order',
};
const png = 'data:image/png;base64,AA==';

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
  const windowGet = vi.fn().mockResolvedValue({ focused: true });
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
    windows: { get: windowGet, onFocusChanged: focused },
    runtime: { id, getURL },
  } as unknown as Parameters<typeof createFeedbackCaptureHandler>[0]);

  function start(page: FeedbackCaptureTarget | null = target) {
    return new Promise<unknown>((resolve) => {
      expect(handler({ type: startFeedbackCaptureMessage, target: page }, {
        id,
        url: getURL('popup.html'),
      }, resolve)).toBe(true);
    });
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
    handler({ type: consumeFeedbackCaptureMessage, captureId }, {
      id,
      url: editorUrl.href,
    }, responded);
    return responded.mock.calls[0]?.[0];
  }

  return {
    activated, updated, removed, detached, replaced, focused,
    query, tab, windowGet, capture, create, getURL, handler, start, editor, consume,
    listeners: () => [activated, updated, removed, detached, replaced, focused]
      .reduce((count, event) => count + event.count(), 0),
  };
}

afterEach(() => vi.useRealTimers());

describe('feedback capture', () => {
  it('checks the source before and after capture, then hands the PNG off once without putting it in the editor URL', async () => {
    const session = makeHarness();

    await expect(session.start()).resolves.toEqual({ opened: true });
    expect(session.query.mock.calls).toEqual([
      [{ active: true, windowId: target.windowId }],
      [{ active: true, windowId: target.windowId }],
    ]);
    expect(session.windowGet.mock.calls).toEqual([[target.windowId], [target.windowId]]);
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
    session.handler({ type: startFeedbackCaptureMessage, target }, {
      id: 'other-extension',
      url: session.getURL('popup.html'),
    }, respond);
    session.handler({ type: startFeedbackCaptureMessage, target }, {
      id,
      url: session.getURL('popup.html?view=tab'),
    }, respond);
    expect(respond).not.toHaveBeenCalled();
    expect(session.capture).not.toHaveBeenCalled();

    await session.start();
    const url = session.editor();
    session.handler({ type: consumeFeedbackCaptureMessage, captureId: url.searchParams.get('captureId') }, {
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

  it('rejects a stale target or unfocused window before capture', async () => {
    const session = makeHarness();
    session.query.mockResolvedValueOnce([{ ...session.tab, id: 99 }]);
    await session.start();
    expect(session.editor().search).toBe('?reason=changed');

    session.windowGet.mockResolvedValueOnce({ focused: false });
    await session.start();
    expect(session.editor().search).toBe('?reason=changed');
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
      return { focused: true };
    });

    await session.start();
    expect(session.capture).not.toHaveBeenCalled();
    expect(session.editor().search).toBe('?reason=changed');
    expect(session.listeners()).toBe(0);
  });

  it('checks whether the tab navigated even when no update event arrived', async () => {
    const session = makeHarness();
    session.query.mockResolvedValueOnce([session.tab])
      .mockResolvedValueOnce([{ ...session.tab, url: 'https://example.test/other' }]);

    await session.start();
    expect(session.capture).toHaveBeenCalledOnce();
    expect(session.editor().search).toBe('?reason=changed');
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
    ['tab switch and return', (session: ReturnType<typeof makeHarness>) => {
      session.activated.emit({ windowId: target.windowId, tabId: 9 });
      session.activated.emit({ windowId: target.windowId, tabId: target.tabId });
    }],
    ['window focus switch and return', (session: ReturnType<typeof makeHarness>) => {
      session.focused.emit(5);
      session.focused.emit(target.windowId);
    }],
    ['navigation or reload', (session: ReturnType<typeof makeHarness>) => {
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
    expect(session.editor().search).toBe('?reason=changed');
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
