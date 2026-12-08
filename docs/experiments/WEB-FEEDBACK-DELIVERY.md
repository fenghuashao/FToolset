# 网页验收反馈截图实验包交付报告

2026-12-08 · 供独立代码与设计核对

## 1. 分支与提交摘要

| 项目 | 记录 |
| --- | --- |
| 实验分支 | `exp/web-feedback-screenshot` |
| 基线 | `75d366322c2cc9e0cec9edcca2a1939114af42e8`，FToolset 1.3.0 提审准备 |
| 设计先行 | `98d1dd4`，先记录方案、技术步骤和验收 |
| 实现与测试 | `e29694ff4d33ed0cf8a563b4e4db1efb922fd2a7`，接入捕获、编辑、导出及回归测试 |

实验包以独立工作树本地交付。与基线相比，`package.json`、`package-lock.json`、`wxt.config.ts` 和整个 `store-assets/` 路径的 Git 差异为空。

## 2. 变更文件清单

| 路径 | 职责 |
| --- | --- |
| `entrypoints/popup/App.tsx` | 新增 Popup 主入口，传递打开 Popup 时关联的页面身份 |
| `entrypoints/background.ts`、`src/shared/web-feedback.ts`、`src/tools/web-feedback/capture.ts` | 扩展消息注册、切页与导航校验、16 MiB 上限、30 秒 TTL、限两份的单次内存交接 |
| `entrypoints/web-feedback/index.html`、`main.tsx`、`style.css` | 独立 WXT 编辑页，复用 Popup 配色与组件样式 |
| `entrypoints/web-feedback/App.tsx`、`EditorCanvas.tsx` | 编辑交互、10 步撤销、重置、导入、成品预览、导出、默认折叠的来源 |
| `src/tools/web-feedback/geometry.ts`、`render.ts`、`source.ts` | 原图物理像素映射、实色覆写及扁平导出、窄图底栏、通过 `cleanUrl` 生成来源预览 |
| `src/shared/image.ts`、`src/tools/qr-code/{decode,image,index,render}` 对应 TS 或 TSX 文件 | 共享图片解码、PNG 剪贴板写入、Blob 下载。现有二维码工具改用共享实现 |
| `public/_locales/{en,zh_CN}/messages.json` | 两种语言的操作标签、状态与异常提示 |
| `tests/unit/web-feedback-capture.test.ts`、`web-feedback-render.test.ts`、`tests/e2e/popup.spec.ts` | 单测覆盖捕获、交接、像素输出及来源。端到端复用真实工具栏操作和 PNG 解码 |

早期截图工具提供了缩放问题的对照。当时指针位置取 CSS 像素偏移，画布使用图片天然尺寸。实验包按画布显示矩形换算原图物理像素，自动化逐像素比对了 2× DPR 下的预览与输出。历史截图代码与存储机制没有移入本分支。

## 3. 文档与实验包

- [方案、实施、测试与验收](WEB-FEEDBACK-PROTOTYPE.md)
- `.output/chrome-mv3/` 是可在 Chrome 开发者模式加载的目录。
- `.output/ftoolset-web-feedback-experiment-chrome.zip` 是同一构建的本地 ZIP，解压后加载。24 个文件均已逐一与通过测试的构建产物对照。
- ZIP SHA-256 为 `fded59ee55eb91f692fd5fc92b3d434cf005bac35317b8a42742b9feed168964`。

## 4. 自动化实跑

环境为 macOS 15.6.1 arm64，Node 24.21.0，Chrome for Testing 159.0.8154.6。

| 实跑命令 | 结果 |
| --- | --- |
| `npm run typecheck` | 通过，0 项类型错误 |
| `npm test` | 10 个测试文件，122 项通过，其中新增 30 项 |
| `npm run build` | WXT Chrome MV3 生产构建通过 |
| `npm run test:e2e` | 28 项通过，其中新增 6 项，既有 22 项通过 |

实际产物 Manifest 为 MV3、`1.3.0`、最低 Chrome `111`。权限为 `activeTab`、`storage`、`contextMenus`。CSP 含 `connect-src 'none'`，没有站点权限、可选权限、快捷键声明或内容脚本。真实工具栏抓屏、过期与受限页恢复、剪贴板拒绝后的下载、独立来源文本以及 2× DPR 画布输出已通过本地 Chromium 自动化。

## 5. 已知边界与待真机实测项

- Windows、macOS 正式 Chrome 仍待人工走查双窗口切换、快速回切、导航、系统 DPI 与浏览器页面缩放。Chrome 111 是构建及 API 兼容基线，本轮运行的是上表版本。
- 在微信、飞书、Slack 及实际工单中验证粘贴 PNG、应用压缩后的底栏可读性、来源文本能否点击和下载兜底。
- 编辑画布的裁剪和矩形操作依赖指针，工具栏和导出控件可用键盘聚焦。来源文本仍需人工确认内部标题、路径和未识别参数。
- [7 天自发复用与接收者对照验证](WEB-FEEDBACK-PROTOTYPE.md#7-天试用记录) 待开展。
