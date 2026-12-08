import { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { Icon } from '../../src/shared/Icon';
import { t } from '../../src/shared/i18n';
import {
  consumePendingLaunch,
  consumeTabHandoff,
  getShareablePageUrl,
  lastToolIdKey,
  MAX_PINNED_TOOLS,
  parsePinnedToolIds,
  pinnedToolIdsKey,
  quickSwitcherKey,
  writeTabHandoff,
} from '../../src/shared/launch';
import type { ToolId } from '../../src/shared/tool-ids';
import { startFeedbackCaptureMessage, type FeedbackCaptureTarget } from '../../src/shared/web-feedback';
import { defaultPinnedToolIds, defaultToolId, getTool, searchTools, toolCollectionLabels } from '../../src/tools/registry';
import { ErrorBoundary } from './ErrorBoundary';
import { PopupToolbar } from './PopupToolbar';
import { ToolCatalog } from './ToolCatalog';

type ActiveView = 'tool' | 'catalog';

interface PopupState {
  toolId: ToolId;
  activeView: ActiveView;
  launchText?: string;
  restoreDraft: boolean;
  launchNonce: number;
  currentPageUrl: string;
  feedbackTarget: FeedbackCaptureTarget | null;
  showQuickSwitcher: boolean;
  pinnedToolIds: ToolId[];
}

function rememberDailyTool(id: ToolId) {
  if (getTool(id).collection === 'daily') {
    void chrome.storage.local.set({ [lastToolIdKey]: id }).catch(() => undefined);
  }
}

async function loadPopup(isTabView: boolean): Promise<PopupState> {
  const tabHandoff = isTabView ? consumeTabHandoff() : Promise.resolve(null);
  const [tabs, stored, launch, handoff] = await Promise.all([
    isTabView
      ? Promise.resolve([])
      : chrome.tabs.query({ active: true, currentWindow: true }).catch(() => []),
    chrome.storage.local
      .get([lastToolIdKey, quickSwitcherKey, pinnedToolIdsKey])
      .catch(() => ({} as Record<string, unknown>)),
    tabHandoff.then((draft) => draft ? null : consumePendingLaunch()),
    tabHandoff,
  ]);
  const currentPageUrl = isTabView
    ? (handoff?.sourceUrl ?? '')
    : getShareablePageUrl(tabs[0]?.url);
  const [tab] = tabs;
  const savedTool = getTool(stored[lastToolIdKey]);
  const lastDailyToolId = savedTool.collection === 'daily' ? savedTool.id : defaultToolId;
  const toolId = launch?.toolId ?? handoff?.toolId ?? lastDailyToolId;
  rememberDailyTool(toolId);
  return {
    toolId,
    activeView: 'tool',
    launchText: launch?.text ?? handoff?.text,
    restoreDraft: handoff !== null,
    launchNonce: 0,
    currentPageUrl,
    feedbackTarget: tab?.id === undefined ? null : {
      tabId: tab.id,
      windowId: tab.windowId,
      url: tab.url,
      title: tab.title,
    },
    showQuickSwitcher: stored[quickSwitcherKey] !== false,
    pinnedToolIds: parsePinnedToolIds(stored[pinnedToolIdsKey], defaultPinnedToolIds),
  };
}

export function App({ isTabView = false }: { readonly isTabView?: boolean }) {
  const [state, setState] = useState<PopupState | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [feedbackOpening, setFeedbackOpening] = useState(false);
  const [feedbackOpenFailed, setFeedbackOpenFailed] = useState(false);
  const headerRef = useRef<HTMLElement>(null);
  const searchButton = useRef<HTMLButtonElement>(null);
  const searchField = useRef<HTMLInputElement>(null);
  const restoreSearchFocus = useRef(false);
  const draftRef = useRef<string | undefined>(undefined);
  const tool = state && getTool(state.toolId);
  const trimmedQuery = query.trim();
  const searchResults = searchOpen && trimmedQuery !== '' ? searchTools(trimmedQuery, t, 'toolbar') : [];

  useEffect(() => {
    let mounted = true;
    void loadPopup(isTabView).then((loaded) => {
      if (mounted) setState(loaded);
    });
    return () => { mounted = false; };
  }, [isTabView]);

  useEffect(() => {
    if (searchOpen) {
      searchField.current?.focus();
      return;
    }
    if (restoreSearchFocus.current) {
      restoreSearchFocus.current = false;
      searchButton.current?.focus();
    }
  }, [searchOpen]);

  useEffect(() => {
    if (!searchOpen) return;
    function onPointerDown(event: PointerEvent) {
      if (headerRef.current?.contains(event.target as Node)) return;
      restoreSearchFocus.current = false;
      setSearchOpen(false);
      setQuery('');
    }
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [searchOpen]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setSearchOpen(true);
        return;
      }
      if (event.key === '/' && !searchOpen) {
        const target = event.target as HTMLElement | null;
        if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return;
        event.preventDefault();
        setSearchOpen(true);
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [searchOpen]);

  useEffect(() => {
    if (!isTabView || !state || !tool) return;
    const title = state.activeView === 'catalog' ? t('allTools') : t(tool.nameKey);
    document.title = `${title} · ${t('extensionName')}`;
  }, [isTabView, state, tool]);

  function closeSearch(restoreFocus = true) {
    restoreSearchFocus.current = restoreFocus;
    setSearchOpen(false);
    setQuery('');
  }

  const reportDraft = useCallback((value: string) => {
    draftRef.current = value;
  }, []);

  const openTool = useCallback((id: ToolId, launchText?: string) => {
    if (launchText !== undefined) {
      draftRef.current = launchText;
    }
    setState((previous) => {
      if (!previous) return previous;
      const isSwitchingTool = previous.toolId !== id || launchText !== undefined;
      if (!isSwitchingTool && previous.activeView === 'tool') return previous;
      if (previous.toolId !== id && launchText === undefined) {
        draftRef.current = undefined;
      }
      return {
        ...previous,
        toolId: id,
        activeView: 'tool',
        launchText: isSwitchingTool ? launchText : previous.launchText,
        restoreDraft: !isSwitchingTool && previous.restoreDraft,
        launchNonce: isSwitchingTool ? previous.launchNonce + 1 : previous.launchNonce,
      };
    });
    rememberDailyTool(id);
  }, []);

  function openCatalog() {
    setState((previous) => previous ? { ...previous, activeView: 'catalog' } : previous);
    if (searchOpen) closeSearch(false);
  }

  function returnToActiveTool() {
    setState((previous) => previous ? { ...previous, activeView: 'tool' } : previous);
    if (searchOpen) closeSearch(false);
  }

  function toggleQuickSwitcher(enabled: boolean) {
    setState((previous) => previous ? { ...previous, showQuickSwitcher: enabled } : previous);
    void chrome.storage.local.set({ [quickSwitcherKey]: enabled }).catch(() => undefined);
  }

  function togglePinTool(id: ToolId) {
    setState((previous) => {
      if (!previous) return previous;
      const exists = previous.pinnedToolIds.includes(id);
      if (!exists && previous.pinnedToolIds.length >= MAX_PINNED_TOOLS) return previous;
      const pinnedToolIds = exists
        ? previous.pinnedToolIds.filter((item) => item !== id)
        : [...previous.pinnedToolIds, id];
      void chrome.storage.local.set({ [pinnedToolIdsKey]: pinnedToolIds }).catch(() => undefined);
      return { ...previous, pinnedToolIds };
    });
  }

  function movePinnedTool(id: ToolId, direction: -1 | 1) {
    setState((previous) => {
      if (!previous) return previous;
      const index = previous.pinnedToolIds.indexOf(id);
      const targetIndex = index + direction;
      if (index === -1 || targetIndex < 0 || targetIndex >= previous.pinnedToolIds.length) {
        return previous;
      }
      const next = [...previous.pinnedToolIds];
      const currentItem = next[index];
      const swapItem = next[targetIndex];
      if (!currentItem || !swapItem) return previous;
      next[index] = swapItem;
      next[targetIndex] = currentItem;
      void chrome.storage.local.set({ [pinnedToolIdsKey]: next }).catch(() => undefined);
      return { ...previous, pinnedToolIds: next };
    });
  }

  async function expandToTab() {
    if (!state) return;
    await writeTabHandoff({
      toolId: state.toolId,
      text: draftRef.current,
      sourceUrl: state.currentPageUrl || undefined,
    });
    await chrome.tabs.create({ url: chrome.runtime.getURL('popup.html?view=tab') });
    window.close();
  }

  async function openFeedback() {
    if (!state) return;
    setFeedbackOpening(true);
    setFeedbackOpenFailed(false);
    try {
      // The worker rejects a changed target. Never retarget a click to a new foreground tab.
      const response = await chrome.runtime.sendMessage({
        type: startFeedbackCaptureMessage,
        target: state.feedbackTarget,
      });
      if (response?.opened) {
        window.close();
        return;
      }
    } catch {
      // The workbench may fail to open if Chrome is closing the source window.
    }
    setFeedbackOpenFailed(true);
    setFeedbackOpening(false);
  }

  const shellContainer = isTabView ? 'mx-auto w-full max-w-3xl' : '';
  const pinnedTools = state ? state.pinnedToolIds.map((id) => getTool(id)) : [];
  const compactAllButton = !isTabView && pinnedTools.length >= MAX_PINNED_TOOLS;

  return (
    <>
      <header
        ref={headerRef}
        className="border-b border-line bg-surface"
        onKeyDown={(event) => { if (event.key === 'Escape' && searchOpen) closeSearch(); }}
      >
        <div className={shellContainer}>
          <div className="relative">
            <PopupToolbar
              searchBar={searchOpen ? (
                <div id="tool-search" className="flex min-w-0 flex-1 items-center gap-1.5">
                  <div className="relative flex min-w-0 flex-1 items-center">
                    <span className="pointer-events-none absolute left-2.5 text-muted">
                      <Icon name="search" size={14} />
                    </span>
                    <input
                      aria-label={t('searchTools')}
                      className="field h-9 py-1.5 pl-8 pr-2.5 text-[13px] focus-visible:outline-offset-0 [&::-webkit-search-cancel-button]:hidden"
                      onChange={(event) => setQuery(event.currentTarget.value)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' && !event.nativeEvent.isComposing && searchResults[0]) {
                          event.preventDefault();
                          openTool(searchResults[0].id);
                          closeSearch(false);
                        }
                      }}
                      placeholder={t('searchToolsPlaceholder')}
                      ref={searchField}
                      type="search"
                      value={query}
                    />
                  </div>
                  {!state?.showQuickSwitcher && (
                    <button
                      aria-label={t('allTools')}
                      className="button button-plain shrink-0 px-2"
                      onClick={openCatalog}
                      title={t('allTools')}
                      type="button"
                    >
                      <Icon name="grid" size={15} />
                    </button>
                  )}
                  <button
                    aria-label={t('closeSearch')}
                    className="button shrink-0 px-2.5"
                    onClick={() => closeSearch()}
                    title={t('closeSearch')}
                    type="button"
                  >
                    <Icon name="close" size={15} />
                  </button>
                </div>
              ) : undefined}
            >
              <button
                aria-expanded={false}
                aria-label={t('searchTools')}
                className="button"
                disabled={!state}
                onClick={() => setSearchOpen(true)}
                ref={searchButton}
                title={t('searchTools')}
                type="button"
              >
                <Icon name="search" size={15} />
                {t('search')}
              </button>
            </PopupToolbar>

            {searchOpen && trimmedQuery !== '' && (
              <div
                id="tool-search-results"
                className="absolute inset-x-0 top-full z-20 max-h-72 overflow-y-auto border-y border-line bg-surface px-4 py-2.5 shadow-lg sm:inset-x-4 sm:rounded-b-xl sm:border-x"
              >
                {searchResults.length > 0 ? (
                  <ul className="grid gap-1">
                    {searchResults.map((option) => (
                      <li key={option.id}>
                        <button
                          aria-pressed={state?.activeView === 'tool' && option.id === tool?.id}
                          className="button w-full justify-start py-1.5 text-left"
                          onClick={() => {
                            openTool(option.id);
                            closeSearch(false);
                          }}
                          type="button"
                        >
                          <Icon name={option.icon} size={17} />
                          <span className="min-w-0 flex-1">
                            <span className="flex flex-wrap items-baseline gap-x-2">
                              <span className="truncate">{t(option.nameKey)}</span>
                              {option.collection === 'developer' && (
                                <span className="text-[11px] font-normal text-muted">
                                  {t(toolCollectionLabels.developer)}
                                </span>
                              )}
                            </span>
                            <span className="block truncate font-normal text-muted">{t(option.descKey)}</span>
                          </span>
                          {state?.activeView === 'tool' && option.id === tool?.id && <Icon name="check" size={15} />}
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <div className="flex items-center justify-between gap-2 text-xs text-muted">
                    <p role="status">{t('noTools')}</p>
                    <button
                      className="button button-plain min-h-7 shrink-0 px-2 py-0.5 text-xs text-accent"
                      onClick={openCatalog}
                      type="button"
                    >
                      <Icon name="grid" size={13} />
                      {t('allTools')}
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>

          {state?.showQuickSwitcher && (
            <nav
              aria-label={t('quickSwitcherLabel')}
              className="flex items-center gap-1.5 border-t border-line px-4 py-2"
            >
              <div className="flex min-w-0 flex-1 items-center gap-1.5">
                {pinnedTools.map((item) => (
                  <button
                    key={item.id}
                    aria-pressed={state.activeView === 'tool' && item.id === tool?.id}
                    className="button min-h-8 min-w-0 flex-1 px-2 py-1 text-xs"
                    onClick={() => {
                      openTool(item.id);
                      if (searchOpen) closeSearch(false);
                    }}
                    title={t(item.nameKey)}
                    type="button"
                  >
                    <Icon name={item.icon} size={14} />
                    <span className="truncate">{t(item.shortNameKey)}</span>
                  </button>
                ))}
              </div>
              <button
                aria-label={t('allTools')}
                aria-pressed={state.activeView === 'catalog'}
                className="button button-plain min-h-8 shrink-0 px-2 py-1 text-xs"
                onClick={() => {
                  if (state.activeView === 'catalog') returnToActiveTool();
                  else openCatalog();
                }}
                title={t('allTools')}
                type="button"
              >
                <Icon name="grid" size={14} />
                {!compactAllButton && <span>{t('allToolsShort')}</span>}
              </button>
            </nav>
          )}
        </div>
      </header>

      <main className={`grid gap-3 ${isTabView ? 'mx-auto w-full max-w-3xl px-4 py-6 sm:px-6' : 'px-4 pt-3.5 pb-4'}`}>
        {!isTabView && (
          <div>
            <button
              className="button button-primary w-full"
              disabled={!state || feedbackOpening}
              onClick={() => void openFeedback()}
              type="button"
            >
              <Icon name="image" size={15} />
              {t('feedbackOpen')}
            </button>
            {feedbackOpenFailed && <p className="mt-2 text-xs text-danger" role="alert">{t('feedbackOpenFailed')}</p>}
          </div>
        )}
        {tool && state ? (
          state.activeView === 'catalog' ? (
            <ToolCatalog
              activeToolId={state.toolId}
              onBack={returnToActiveTool}
              onMovePinned={movePinnedTool}
              onSelectTool={(id) => openTool(id)}
              onTogglePin={togglePinTool}
              onToggleQuickSwitcher={toggleQuickSwitcher}
              pinnedToolIds={state.pinnedToolIds}
              showQuickSwitcher={state.showQuickSwitcher}
            />
          ) : (
            <>
              <div className="flex items-center justify-between gap-2">
                <h1 className="text-lg font-bold tracking-tight">{t(tool.nameKey)}</h1>
                {!isTabView && (
                  <button
                    aria-label={t('openInNewTab')}
                    className="button button-plain min-h-8 px-2 py-1 text-xs"
                    onClick={() => void expandToTab()}
                    title={t('openInNewTab')}
                    type="button"
                  >
                    <Icon name="maximize" size={14} />
                    {t('openInNewTabShort')}
                  </button>
                )}
              </div>
              <ErrorBoundary key={`${tool.id}-${state.launchNonce}`}>
                <Suspense fallback={<LoadingTool />}>
                  <tool.component
                    key={`${tool.id}-${state.launchNonce}`}
                    launchText={state.launchText}
                    restoreDraft={state.restoreDraft}
                    currentPageUrl={state.currentPageUrl}
                    openTool={openTool}
                    reportDraft={reportDraft}
                  />
                </Suspense>
              </ErrorBoundary>
            </>
          )
        ) : <LoadingTool />}
      </main>
    </>
  );
}

function LoadingTool() {
  return <p className="py-6 text-center text-muted" role="status">{t('loadingTool')}</p>;
}
