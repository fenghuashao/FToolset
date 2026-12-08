import { createRoot } from 'react-dom/client';
import { t } from '../../src/shared/i18n';
import { ErrorBoundary } from '../popup/ErrorBoundary';
import { App } from './App';
import './style.css';

document.documentElement.lang = t('localeCode');
document.documentElement.dataset.view = 'tab';
document.title = t('feedbackTitle');

const root = document.getElementById('root');
if (!root) throw new Error('Missing web feedback root.');

createRoot(root).render(
  <ErrorBoundary>
    <App />
  </ErrorBoundary>,
);
