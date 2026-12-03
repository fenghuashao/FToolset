import { lazy, type ComponentType, type LazyExoticComponent } from 'react';
import type { IconName } from '../shared/Icon';
import type { MessageKey } from '../shared/i18n';
import { TOOL_IDS, type ToolId } from '../shared/tool-ids';

export const toolCollections = ['daily', 'developer'] as const;
export type ToolCollection = (typeof toolCollections)[number];

export const toolCollectionLabels: Record<ToolCollection, MessageKey> = {
  daily: 'dailyTools',
  developer: 'developerTools',
};

export interface ToolProps {
  readonly launchText?: string;
  readonly restoreDraft?: boolean;
  readonly currentPageUrl: string;
  readonly openTool: (toolId: ToolId, launchText?: string) => void;
  readonly reportDraft?: (text: string) => void;
}

export interface ToolDefinition {
  readonly id: ToolId;
  readonly nameKey: MessageKey;
  readonly shortNameKey: MessageKey;
  readonly descKey: MessageKey;
  readonly icon: IconName;
  readonly collection: ToolCollection;
  readonly category: string;
  readonly keywords: readonly string[];
  readonly component: LazyExoticComponent<ComponentType<ToolProps>>;
}

export const defaultToolId: ToolId = TOOL_IDS.qrCode;
export const defaultPinnedToolIds: readonly ToolId[] = [
  TOOL_IDS.qrCode,
  TOOL_IDS.linkCleaner,
  TOOL_IDS.textCleaner,
  TOOL_IDS.colorPicker,
];

export const toolRegistry = [
  {
    id: TOOL_IDS.qrCode,
    nameKey: 'toolQrName',
    shortNameKey: 'toolQrShortName',
    descKey: 'toolQrDescription',
    icon: 'qr',
    collection: 'daily',
    category: 'links',
    keywords: ['qr', 'qrcode', 'barcode', 'scan', 'decode', 'link', 'url', '二维码', '生成', '识别', '扫码', '链接'],
    component: lazy(() => import('./qr-code')),
  },
  {
    id: TOOL_IDS.linkCleaner,
    nameKey: 'toolLinkName',
    shortNameKey: 'toolLinkShortName',
    descKey: 'toolLinkDescription',
    icon: 'link',
    collection: 'daily',
    category: 'links',
    keywords: ['link', 'url', 'clean', 'utm', 'tracker', 'tracking', 'strip', 'params', '链接', '净化', '追踪', '参数', '网址', '去参数'],
    component: lazy(() => import('./link-cleaner')),
  },
  {
    id: TOOL_IDS.textCleaner,
    nameKey: 'toolTextName',
    shortNameKey: 'toolTextShortName',
    descKey: 'toolTextDescription',
    icon: 'text',
    collection: 'daily',
    category: 'text',
    keywords: ['text', 'word', 'count', 'clean', 'spaces', 'lines', 'pdf', 'case', '文字', '文本', '字数', '统计', '空格', '空行', '断行', '去重', '大小写'],
    component: lazy(() => import('./text-cleaner')),
  },
  {
    id: TOOL_IDS.colorPicker,
    nameKey: 'toolColorName',
    shortNameKey: 'toolColorShortName',
    descKey: 'toolColorDescription',
    icon: 'eyedropper',
    collection: 'daily',
    category: 'color',
    keywords: ['color', 'colour', 'picker', 'eyedropper', 'hex', 'rgb', 'hsl', 'wcag', 'contrast', 'palette', 'swatch', '取色', '颜色', '色值', '配色', '吸管', '对比度', '色板'],
    component: lazy(() => import('./color-picker')),
  },
  {
    id: TOOL_IDS.jsonEditor,
    nameKey: 'toolJsonName',
    shortNameKey: 'toolJsonShortName',
    descKey: 'toolJsonDescription',
    icon: 'braces',
    collection: 'developer',
    category: 'data',
    keywords: [
      'json', 'editor', 'format', 'pretty', 'minify', 'compress', 'escape', 'unescape',
      'xml', 'yaml', 'yml', 'url', 'params', 'query', 'typescript', 'ts', 'interface',
      'filter', 'javascript', 'js', 'tree', 'validate',
      '编辑器', '格式化', '压缩', '转义', '去转义', '过滤', '转换', '参数', '树',
    ],
    component: lazy(() => import('./json-editor')),
  },
] as const satisfies readonly ToolDefinition[];

export function getTool(id: unknown): ToolDefinition {
  return toolRegistry.find((tool) => tool.id === id) ?? toolRegistry[0];
}

const developerSearchTerms = new Set(['json', 'xml', 'yaml', 'yml', 'typescript', 'javascript']);

export function searchTools(
  query: string,
  translate: (key: MessageKey) => string,
  scope?: ToolCollection | 'toolbar',
): ToolDefinition[] {
  // Chinese action words can be typed next to a technical term, as in JSON格式化.
  const terms = query.toLowerCase()
    .split(/\s+|(?<=[a-z0-9])(?=\p{Script=Han})|(?<=\p{Script=Han})(?=[a-z0-9])/u)
    .filter(Boolean);
  let collection: ToolCollection | undefined;
  if (scope === 'toolbar') {
    if (!terms.some((term) => developerSearchTerms.has(term))) collection = 'daily';
  } else {
    collection = scope;
  }

  return toolRegistry.filter((tool) => {
    if (collection && tool.collection !== collection) return false;
    const searchable = [
      translate(tool.nameKey),
      translate(tool.shortNameKey),
      translate(tool.descKey),
      tool.id,
      tool.category,
      ...tool.keywords,
    ].join(' ').toLowerCase();
    return terms.every((term) => searchable.includes(term));
  });
}
