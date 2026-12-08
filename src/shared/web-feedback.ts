export const startFeedbackCaptureMessage = 'feedback.capture';
export const consumeFeedbackCaptureMessage = 'feedback.consume';

export interface FeedbackCaptureTarget {
  tabId: number;
  windowId: number;
  url?: string;
  title?: string;
}

export interface FeedbackCaptureSource {
  url?: string;
  title?: string;
  viewportWidth?: number;
}

export interface FeedbackCapture {
  dataUrl: string;
  source: FeedbackCaptureSource;
}

export type FeedbackCaptureFailure = 'changed' | 'unavailable' | 'too-large';
