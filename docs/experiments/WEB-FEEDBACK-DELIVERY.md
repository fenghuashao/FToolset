# 网页验收反馈截图实验包交付报告

2026-12-08 · 实现、修补与独立复核阶段收尾

**基于 `549c5d9` 可进入 Windows 和 macOS 正式 Chrome 真机验收。** P1、P2、P4 已修补。反重力在原先复现故障的 Linux 环境复跑通过，原先失败的 3 条抓屏用例和新增的 500 ms Popup 停留用例全部通过。真机验收与 7 天试用待开展。

## 1. 分支与提交摘要

| 项目 | 记录 |
| --- | --- |
| 实验分支 | `exp/web-feedback-screenshot` |
| 基线 | `75d366322c2cc9e0cec9edcca2a1939114af42e8`，FToolset 1.3.0 提审准备 |
| 设计先行 | `98d1dd4`，先记录方案、技术步骤和验收 |
| 实现与测试 | `e29694ff4d33ed0cf8a563b4e4db1efb922fd2a7`，接入捕获、编辑、导出及回归测试 |
| 真机验收代码基线 | [`549c5d9d9186de3e137780386f276b28354dfff1`](https://github.com/fenghuashao/FToolset/commit/549c5d9d9186de3e137780386f276b28354dfff1)，修补焦点、加载提示与图片导入 |

实验分支已推送到 GitHub。与提审基线相比，`package.json`、`package-lock.json`、`wxt.config.ts` 和整个 `store-assets/` 路径的 Git 差异为空。

## 2. 实现变更与复核结论

| 路径 | 职责 |
| --- | --- |
| `entrypoints/popup/App.tsx`、`entrypoints/popup/feedback-capture.ts` | Popup 主入口、发起时页面身份、端口与焦点状态 |
| `entrypoints/background.ts`、`src/shared/web-feedback.ts`、`src/tools/web-feedback/capture.ts` | 捕获前后核对原 Popup 持焦、源标签页与窗口，单列初始加载提示，保留切页和导航丢弃。原图限 16 MiB 编码数据、30 秒 TTL、最多两份，消费即删 |
| `entrypoints/web-feedback/index.html`、`main.tsx`、`style.css` | 独立 WXT 编辑页，复用 Popup 配色与组件样式 |
| `entrypoints/web-feedback/App.tsx`、`EditorCanvas.tsx` | 编辑交互、10 步撤销、重置、导入、成品预览、导出、默认折叠的来源 |
| `src/tools/web-feedback/geometry.ts`、`render.ts`、`source.ts` | 原图物理像素映射、实色覆写及扁平导出、窄图底栏、通过 `cleanUrl` 生成来源预览 |
| `src/shared/image.ts`、`src/tools/web-feedback/import-image.ts`、`src/tools/qr-code/{decode,image,index,render}` 对应 TS 或 TSX 文件 | 共享图片类型判断、解码、PNG 复制与下载。导入兼容空 MIME 和通用 MIME，并检查文件头、完整解码与尺寸 |
| `public/_locales/{en,zh_CN}/messages.json` | 两种语言的操作标签、状态与异常提示 |
| `tests/unit/background.test.ts`、`tests/unit/web-feedback-*.test.ts`、`tests/e2e/popup.spec.ts` | 验证 Popup 持焦与断线、并发、SW 重启、旧版本无 `lastAccessed`、初始加载与同 URL 重载、MIME 与大小限制，以及捕获和 PNG 像素 |

独立复核对 P1 焦点防错捕、P2 初始加载提示、P4 导入兼容均判定通过。非预期端口连接的显式断开建议列为代码整洁事项，本轮真机验收可以继续。

早期截图工具提供了缩放问题的对照。当时指针位置取 CSS 像素偏移，画布使用图片天然尺寸。实验包按画布显示矩形换算原图物理像素，自动化逐像素比对了 2× DPR 下的预览与输出。历史截图代码与存储机制没有移入本分支。

## 3. 文档与实验包

- [方案、实施、测试与验收](WEB-FEEDBACK-PROTOTYPE.md)
- 真机验收在独立工作区检出 `549c5d9`，执行 `npm ci` 和 `npm run build`，从 `chrome://extensions` 加载该次的 `.output/chrome-mv3/`。
- 历史包 `.output/ftoolset-web-feedback-experiment-chrome.zip` 对应初版 `e29694f`，共 24 个文件，SHA-256 为 `fded59ee55eb91f692fd5fc92b3d434cf005bac35317b8a42742b9feed168964`。该校验值只用于核对初版。

## 4. 自动化实跑

以下结果对应真机验收基线 `549c5d9`。本地为 macOS arm64 的 Playwright Chromium。反重力使用其上一轮复现故障的 Linux x86_64、Node 22.23.5、Chromium 159.0.8154.6 环境独立复跑。 [Ubuntu CI](https://github.com/fenghuashao/FToolset/actions/runs/48068508939)

| 实跑命令 | 本地 macOS | Ubuntu CI | 反重力独立 Linux |
| --- | --- | --- | --- |
| `npm run typecheck` | 通过 | 通过 | 通过 |
| `npm test` | 144 项通过 | 144 项通过 | 144 项通过 |
| `npm run build` | 通过 | 通过 | 通过 |
| `npm run test:e2e` | 29 项通过 | 29 项通过 | 29 项通过 |

实际产物 Manifest 为 MV3、`1.3.0`、最低 Chrome `111`。权限为 `activeTab`、`storage`、`contextMenus`。CSP 含 `connect-src 'none'`，没有站点权限、可选权限、快捷键声明或内容脚本。真实工具栏抓屏、过期与受限页恢复、剪贴板拒绝后的下载、独立来源文本以及 2× DPR 画布输出已通过本地 Chromium 自动化。

## 5. 进入真机验收

- 按 [Windows 与 macOS 真机验收表](WEB-FEEDBACK-PROTOTYPE.md#正式版-chrome-真机验收) 记录系统、Chrome 版本、DPI、页面缩放和接收端结果。Chrome 111 是构建及 API 兼容基线，当前自动化记录来自上述 Chromium 环境。
- P3 导入图底栏以目标应用的实际可读性决定是否调整。P5 的误关提示与贴边红框留作后续体验观察。
- 编辑画布的裁剪和矩形操作依赖指针，工具栏和导出控件可用键盘聚焦。来源文本仍需人工确认内部标题、路径和未识别参数。
- [7 天自发复用与接收者对照验证](WEB-FEEDBACK-PROTOTYPE.md#7-天试用记录) 待开展。
