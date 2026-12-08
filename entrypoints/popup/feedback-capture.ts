import {
  confirmFeedbackFocusMessage,
  feedbackCapturePortName,
  feedbackFocusMessage,
  startFeedbackCaptureMessage,
  type FeedbackCaptureTarget,
} from '../../src/shared/web-feedback';

export function requestFeedbackCapture(target: FeedbackCaptureTarget | null): Promise<boolean> {
  const port = chrome.runtime.connect({ name: feedbackCapturePortName });
  return new Promise((resolve) => {
    let lostFocus = false;

    function hasFocus() {
      return !lostFocus && document.visibilityState === 'visible' && document.hasFocus();
    }

    function finish(opened: boolean) {
      window.removeEventListener('blur', invalidateFocus);
      window.removeEventListener('pagehide', invalidateFocus);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      port.onDisconnect.removeListener(onDisconnect);
      port.onMessage.removeListener(onMessage);
      port.disconnect();
      resolve(opened);
    }

    function send(message: object) {
      try {
        port.postMessage(message);
      } catch {
        finish(false);
      }
    }

    function invalidateFocus() {
      if (lostFocus) return;
      lostFocus = true;
      send({ type: feedbackFocusMessage, focused: false });
    }

    function onVisibilityChange() {
      if (document.visibilityState !== 'visible') invalidateFocus();
    }

    function onMessage(message: { type?: string; probeId?: number; opened?: boolean }) {
      if (message?.type === confirmFeedbackFocusMessage) {
        const focused = hasFocus();
        if (!focused) lostFocus = true;
        send({ type: feedbackFocusMessage, probeId: message.probeId, focused });
      } else if (typeof message?.opened === 'boolean') {
        finish(message.opened);
      }
    }

    function onDisconnect() {
      finish(false);
    }

    window.addEventListener('blur', invalidateFocus);
    window.addEventListener('pagehide', invalidateFocus);
    document.addEventListener('visibilitychange', onVisibilityChange);
    port.onMessage.addListener(onMessage);
    port.onDisconnect.addListener(onDisconnect);
    send({ type: startFeedbackCaptureMessage, target, focused: hasFocus() });
  });
}
