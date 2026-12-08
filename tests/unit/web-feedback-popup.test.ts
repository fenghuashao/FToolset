import { afterEach, describe, expect, it, vi } from 'vitest';
import { requestFeedbackCapture } from '../../entrypoints/popup/feedback-capture';
import { confirmFeedbackFocusMessage, feedbackCapturePortName, feedbackFocusMessage } from '../../src/shared/web-feedback';

const source = { tabId: 4, windowId: 1, url: 'https://example.test/feedback' };

function createPopup() {
  const window = new EventTarget();
  const document = Object.assign(new EventTarget(), { visibilityState: 'visible', hasFocus: vi.fn(() => true) });
  const port = {
    postMessage: vi.fn(),
    disconnect: vi.fn(),
    onMessage: { addListener: vi.fn<(listener: (message: unknown) => void) => void>(), removeListener: vi.fn() },
    onDisconnect: { addListener: vi.fn<(listener: () => void) => void>(), removeListener: vi.fn() },
  };
  const connect = vi.fn(() => port);
  vi.stubGlobal('window', window);
  vi.stubGlobal('document', document);
  vi.stubGlobal('chrome', { runtime: { connect } });
  const result = requestFeedbackCapture(source);
  const receive = port.onMessage.addListener.mock.lastCall?.[0];
  const disconnect = port.onDisconnect.addListener.mock.lastCall?.[0];
  if (!receive || !disconnect) throw new Error('Capture port listeners were not registered.');
  return { window, document, port, connect, result, receive, disconnect };
}

afterEach(() => vi.unstubAllGlobals());

describe('feedback capture from the original Popup', () => {
  it('answers a fresh probe using the Popup document focus and releases the port on success', async () => {
    const popup = createPopup();
    expect(popup.connect).toHaveBeenCalledWith({ name: feedbackCapturePortName });
    expect(popup.port.postMessage).toHaveBeenNthCalledWith(1, { type: 'feedback.capture', target: source, focused: true });
    popup.receive({ type: confirmFeedbackFocusMessage, probeId: 1 });
    expect(popup.port.postMessage).toHaveBeenLastCalledWith({ type: feedbackFocusMessage, probeId: 1, focused: true });
    popup.receive({ opened: true });
    await expect(popup.result).resolves.toBe(true);
    expect(popup.port.disconnect).toHaveBeenCalledOnce();
    popup.window.dispatchEvent(new Event('blur'));
    expect(popup.port.postMessage).toHaveBeenCalledTimes(2);
  });

  it.each(['blur', 'pagehide', 'visibilitychange'])('latches %s instead of approving after focus returns', async (event) => {
    const popup = createPopup();
    if (event === 'visibilitychange') {
      popup.document.visibilityState = 'hidden';
      popup.document.dispatchEvent(new Event(event));
      popup.document.visibilityState = 'visible';
    } else {
      popup.window.dispatchEvent(new Event(event));
    }
    expect(popup.port.postMessage).toHaveBeenLastCalledWith({ type: feedbackFocusMessage, focused: false });
    popup.receive({ type: confirmFeedbackFocusMessage, probeId: 2 });
    expect(popup.port.postMessage).toHaveBeenLastCalledWith({ type: feedbackFocusMessage, probeId: 2, focused: false });
    popup.disconnect();
    await expect(popup.result).resolves.toBe(false);
  });
});
