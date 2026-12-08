import { cleanUrl } from '../link-cleaner/clean';

export interface FeedbackSource {
  readonly url?: string;
  readonly title?: string;
}

export function formatFeedbackSource({ url, title }: FeedbackSource): string {
  const result = cleanUrl(url ?? '');
  if (result.status !== 'cleaned') return '';

  const clean = new URL(result.cleanedUrl);
  clean.username = '';
  clean.password = '';
  const label = title?.replace(/\s+/g, ' ').trim();
  return label ? `${label}\n${clean.href}` : clean.href;
}
