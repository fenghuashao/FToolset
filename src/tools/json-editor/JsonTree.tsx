import { useMemo, useState } from 'react';
import { t } from '../../shared/i18n';
import type { JsonValue } from './types';

interface JsonTreeProps {
  readonly value: JsonValue;
  readonly onSelectPath?: (jsPath: string) => void;
}

const IDENT_RE = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

export function formatChildPath(parentPath: string, key: string | number): string {
  if (typeof key === 'number') {
    return `${parentPath}[${key}]`;
  }
  if (IDENT_RE.test(key)) {
    return parentPath === '$' ? key : `${parentPath}.${key}`;
  }
  return `${parentPath}[${JSON.stringify(key)}]`;
}

function collectContainerPaths(value: JsonValue, path: string, out: string[], limit = 1000) {
  if (out.length >= limit || value === null || typeof value !== 'object') return;
  out.push(path);
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length && out.length < limit; i += 1) {
      collectContainerPaths(value[i]!, formatChildPath(path, i), out, limit);
    }
  } else {
    for (const [k, v] of Object.entries(value)) {
      if (out.length >= limit) break;
      collectContainerPaths(v, formatChildPath(path, k), out, limit);
    }
  }
}

interface TreeNodeProps {
  readonly label?: string | number;
  readonly value: JsonValue;
  readonly path: string;
  readonly depth: number;
  readonly collapsed: ReadonlySet<string>;
  readonly onToggle: (path: string) => void;
  readonly onSelectPath?: (path: string) => void;
}

function TreeNode({
  label,
  value,
  path,
  depth,
  collapsed,
  onToggle,
  onSelectPath,
}: TreeNodeProps) {
  const isArray = Array.isArray(value);
  const isObject = value !== null && typeof value === 'object' && !isArray;
  const isContainer = isArray || isObject;

  const entries: Array<[string | number, JsonValue]> = isArray
    ? value.map((item, idx) => [idx, item])
    : isObject
      ? Object.entries(value)
      : [];

  const isCollapsed = collapsed.has(path);

  const labelEl = label !== undefined && (
    <span className="mr-1 shrink-0 font-medium text-accent">
      {typeof label === 'number' ? `[${label}]` : JSON.stringify(label)}
      <span className="text-muted">:</span>
    </span>
  );

  const pathButton = path !== '$' && onSelectPath && (
    <button
      aria-label={t('jsonTreeUsePath', path)}
      className="ml-1.5 hidden rounded px-1 py-0 text-[10px] font-medium text-muted hover:bg-tint hover:text-accent group-hover/node:inline-flex"
      onClick={(event) => {
        event.stopPropagation();
        onSelectPath(path);
      }}
      title={t('jsonTreeUsePath', path)}
      type="button"
    >
      {t('jsonTreeFilterAction')}
    </button>
  );

  if (!isContainer) {
    let rendered: string;
    let valueClass = 'text-ink';
    if (typeof value === 'string') {
      rendered = JSON.stringify(value);
      valueClass = 'text-emerald-700 dark:text-emerald-300';
    } else if (typeof value === 'number') {
      rendered = String(value);
      valueClass = 'text-amber-700 dark:text-amber-300';
    } else if (typeof value === 'boolean') {
      rendered = String(value);
      valueClass = 'text-purple-700 dark:text-purple-300';
    } else {
      rendered = 'null';
      valueClass = 'italic text-muted';
    }

    return (
      <div className="group/node flex items-start rounded px-1 py-0.5 hover:bg-tint/50">
        <span className="mr-1 inline-block w-3.5 shrink-0" />
        {labelEl}
        <span className={`min-w-0 break-all ${valueClass}`}>{rendered}</span>
        {pathButton}
      </div>
    );
  }

  const openBrace = isArray ? '[' : '{';
  const closeBrace = isArray ? ']' : '}';
  const countText = isArray
    ? t('jsonTreeItems', String(entries.length))
    : t('jsonTreeKeys', String(entries.length));

  if (entries.length === 0) {
    return (
      <div className="group/node flex items-start rounded px-1 py-0.5 hover:bg-tint/50">
        <span className="mr-1 inline-block w-3.5 shrink-0" />
        {labelEl}
        <span className="text-muted">{openBrace}{closeBrace}</span>
        {pathButton}
      </div>
    );
  }

  return (
    <div>
      <div className="group/node flex items-center rounded px-1 py-0.5 hover:bg-tint/50">
        <button
          aria-expanded={!isCollapsed}
          aria-label={isCollapsed ? t('jsonTreeExpandNode') : t('jsonTreeCollapseNode')}
          className="mr-1 inline-flex size-3.5 shrink-0 items-center justify-center rounded text-[10px] text-muted hover:bg-tint hover:text-accent"
          onClick={() => onToggle(path)}
          type="button"
        >
          {isCollapsed ? '▸' : '▾'}
        </button>
        {labelEl}
        <button
          className="inline-flex items-center gap-1 text-left text-muted hover:text-ink"
          onClick={() => onToggle(path)}
          type="button"
        >
          <span>{openBrace}</span>
          {isCollapsed && (
            <>
              <span className="rounded bg-shell px-1 text-[10px] text-muted">{countText}</span>
              <span>{closeBrace}</span>
            </>
          )}
        </button>
        {pathButton}
      </div>

      {!isCollapsed && (
        <div className="ml-3 border-l border-line pl-2">
          {entries.map(([key, childVal]) => {
            const childPath = formatChildPath(path, key);
            return (
              <TreeNode
                key={childPath}
                collapsed={collapsed}
                depth={depth + 1}
                label={key}
                onSelectPath={onSelectPath}
                onToggle={onToggle}
                path={childPath}
                value={childVal}
              />
            );
          })}
          <div className="px-1 text-muted">{closeBrace}</div>
        </div>
      )}
    </div>
  );
}

export function JsonTree({ value, onSelectPath }: JsonTreeProps) {
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());

  const allContainerPaths = useMemo(() => {
    const paths: string[] = [];
    collectContainerPaths(value, '$', paths);
    return paths;
  }, [value]);

  function togglePath(path: string) {
    setCollapsed((previous) => {
      const next = new Set(previous);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }

  function expandAll() {
    setCollapsed(new Set());
  }

  function collapseAll() {
    // Keep root open so users immediately see top-level keys/items
    setCollapsed(new Set(allContainerPaths.filter((p) => p !== '$')));
  }

  return (
    <div className="grid gap-1.5 rounded-lg border border-line bg-surface p-2">
      <div className="flex items-center justify-between gap-2 border-b border-line pb-1.5">
        <span className="text-xs text-muted">{t('jsonTreeHint')}</span>
        <div className="flex items-center gap-1">
          <button
            className="button button-plain min-h-6 px-1.5 py-0.5 text-[11px]"
            onClick={expandAll}
            type="button"
          >
            {t('jsonTreeExpandAll')}
          </button>
          <button
            className="button button-plain min-h-6 px-1.5 py-0.5 text-[11px]"
            onClick={collapseAll}
            type="button"
          >
            {t('jsonTreeCollapseAll')}
          </button>
        </div>
      </div>

      <div
        aria-label={t('jsonTreeLabel')}
        className="max-h-64 overflow-auto font-mono text-xs leading-relaxed sm:max-h-96"
        role="tree"
      >
        <TreeNode
          collapsed={collapsed}
          depth={0}
          onSelectPath={onSelectPath}
          onToggle={togglePath}
          path="$"
          value={value}
        />
      </div>
    </div>
  );
}
