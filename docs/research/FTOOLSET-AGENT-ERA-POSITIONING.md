# FToolset 在智能体时代的产品定位研究

2026-12-08 · 方向讨论稿

FToolset 既要满足自用，也希望 Chrome 商店用户因为一个具体任务安装，完成后觉得顺手，下次遇到同类问题愿意再用。本文先看智能体普及后人怎样使用电脑和浏览器，再判断哪些需求值得做成独立扩展。文中的方向排序和试用方案供评审，产品路线与开发排期由评审后的项目决策确定。

## 人会怎样使用电脑和浏览器

假设智能体已经能理解目标、跨网站操作，并在后台持续工作。人是否愿意委托，取决于目标能否提前说清、结果能否验收，以及过程本身有没有价值。

| 用法 | 人的角色 | 例子 |
| --- | --- | --- |
| 委托后离开 | 给出目标和约束，回来处理异常、核对结果或批准下一步 | 搜集供应商、查报价、整理发票、准备预约 |
| 边看边做 | 在大屏上对照、指出具体对象、修改要求，必要时直接操作 | 检查活动页、调整设计、复核报表、处理智能体遇到的例外 |
| 亲自体验 | 在阅读、探索或操作中逐渐形成目标 | 浏览社区、看视频、写稿、做研究、玩游戏 |

Chrome 的 Gemini 已能执行多步网页任务。ChatGPT 的云浏览器使用独立会话，可以在用户关闭电脑后继续工作，遇到需要登录、补充信息或确认时会暂停。Microsoft 也在 Windows Insider 中试验智能体访问本地文件的工作空间。这些是平台演进的现有迹象，具体采用程度仍有待观察。一个直接影响是，智能体增加的网页操作可能发生在云端或应用接口中，本机 Chrome 扩展只有在任务回到对应浏览器时才有触达机会。 [Gemini Auto Browse](https://support.google.com/chrome/answer/16821166?hl=en) · [ChatGPT 云浏览器](https://help.openai.com/en/articles/20001280-using-cloud-browser-in-chatgpt) · [Windows 智能体功能预览](https://support.microsoft.com/en-us/windows/ai/ai-features/experimental-agentic-features)

## 需求会落在哪一层

| 承载方 | 适合承担的任务 | 对独立扩展的含义 |
| --- | --- | --- |
| 智能体 | 理解意图、搜集和归纳、按目标跨站执行、后台监控 | 通用摘要、一次性转换、表单代填的独立安装理由会变弱 |
| 浏览器和操作系统 | 身份、权限、登录、接管，以及跨应用的文件、剪贴板和屏幕操作 | 通用基础能力往原生入口集中，覆盖整个桌面的工具更适合系统级实现 |
| 网站和业务系统 | 提供实时业务状态，执行正式提交、交易或审批 | 正式操作优先依赖网站或业务接口，扩展价值更多在用户操作现场 |
| 浏览器扩展 | 在用户正在看的网页上提供跨站通用动作，展示独立数据，或处理明确选中的局部内容 | 安装理由来自使用时机和可见的结果，尤其是同一场景会反复发生时 |

WebMCP 已有试验，方向是让网站把操作以结构化工具提供给智能体。具体到浏览器扩展，是否能被某个智能体直接发现和调用，仍需验证对应平台的能力。 [Chrome WebMCP Origin Trial](https://developer.chrome.com/blog/ai-webmcp-origin-trial)

## 值得继续观察的插件场景

| 场景 | 独立安装理由 | 边界与现有例子 |
| --- | --- | --- |
| 持续改善网页体验 | 在多个网站反复获得一致的阅读、可访问性或专业交互体验 | 通用需求会面临浏览器原生功能，深度适配可能需要额外站点权限。 [Dark Reader](https://chromewebstore.google.com/detail/dark-reader/eimadpbcbfnmbkopoojfekhnkhdbieeh) |
| 为当前页面补充独立数据 | 在购买或判断的当下，看到网站本身没有的可靠数据 | 需要独立获取和维护数据。智能体也可能直接使用同一数据服务。 [Keepa](https://chromewebstore.google.com/publisher/keepa-gmbh/ub8d84216a6fc2dc0f5e19cd083689775) |
| 保存和交接网页现场 | 记录在登录后、特定筛选条件下或提交表单前看到的内容，把具体问题交给其他人或智能体 | 已出现页面归档、步骤记录和缺陷反馈产品。截图记录的是当时可见内容，其判断价值仍取决于上下文。 [SingleFile](https://chromewebstore.google.com/detail/singlefile/mpiodijhokgodhhofbcjdecpffjipkle) · [Scribe](https://chromewebstore.google.com/detail/scribe-ai-documentation-s/okfkdaglfjjjfefdcppliegebpoegaii) · [Jam](https://chromewebstore.google.com/detail/jam/iohjgamcilhbgmhbnllfolmkmmekfmci) |
| 交付前按明确规则复核 | 在跨站发布前集中检查来源、域名、标题长度等常漏项 | 有价值的规则来自真实交付。完全在后台完成的检查更适合用独立函数、站点接口或智能体工具承载 |

筛选时看四件事。用户是否正在浏览器里做这一步，是否频繁遇到同类任务，当前网页状态是否直接影响结果，以及授予有限权限后能否给出完整、有用的产物。比如智能体可以先收集三家供应商的报价，业务系统管理正式订单。人打开报价页面逐项核对规格、有效期与条款，并将所见交给下一位审核者，这一步才有明确的插件机会。

## 回到 FToolset

| 已核对的基线 | 现状 |
| --- | --- |
| Chrome 商店公开版 | `1.2.0` 已发布，包含二维码生成与识别、链接净化、文字整理和网页取色。基础的当前页二维码也可通过 Chrome 原生功能生成。 [FToolset 商店页](https://chromewebstore.google.com/detail/ftoolset/elmhogdpocpemjbklbhagennahamdebk) · [Chrome 标签页分享](https://support.google.com/chrome/answer/10051760?co=GENIE.Platform%3DDesktop&hl=en) |
| 源码基线 `b4f7511` | 主分支已加入离线 JSON 编辑器和日常／开发工具分区，已有工具注册表、右键入口、弹窗和新标签页工作台。当前申请 `activeTab`、`storage` 和 `contextMenus`，生产配置为扩展页面设置 `connect-src 'none'`。 [固定版本 README](https://github.com/fenghuashao/FToolset/blob/b4f7511b5c267cd34490bc7e456817e50ea0dadf/README.md) · [同版本权限与构建配置](https://github.com/fenghuashao/FToolset/blob/b4f7511b5c267cd34490bc7e456817e50ea0dadf/wxt.config.ts) |
| 既有选型 | 工具清单把可见区截图与轻标注列为 C12 后续候选，并记录了轻量日常效率工具的既有优先级。这份研究提供另一组需求和验证标准，供后续比较。 [工具候选与选型记录](FTOOLSET-TOOL-CANDIDATES.md) |

离线和有限权限是降低试用顾虑的条件。安装和复用仍取决于操作步骤、结果质量及下一步能否顺利开始。「日常／开发」可以用来管理导航，入口定位应从用户实际遇到的任务出发。JSON 编辑器可以单独验证开发者的安装动机，商店页面应按实际发布内容描述。

### 首选验证方向是交接眼前的网页问题

第一批可找经常检查网页并提交反馈的运营、产品、设计或支持人员。例如运营发现登录后的活动页显示了错误价格，截取相关区域，指出问题，写明预期值，并带上来源地址。接收方能否打开原页取决于自身权限。反馈可以发到聊天、工单，也可由用户显式提供给智能体。

C12 提供了截图、裁剪和标注的已有构想。这个方向增加的产品问题是 **接收者能否根据产物一次找对位置、知道预期并开始处理**。最小候选可以用「抓取当前可见区 → 裁剪和标记 → 补一句预期 → 预览并导出图片与说明」。标题和来源供用户检查后附带，按需遮盖的内容应在最终导出中实际移除。Chrome 支持由用户触发后使用 `activeTab` 截取当前标签页可见区域，宽画布可评估复用现有新标签页工作台。 [Chrome Tabs API](https://developer.chrome.com/docs/extensions/reference/api/tabs#method-captureVisibleTab) · [activeTab](https://developer.chrome.com/docs/extensions/develop/concepts/activeTab/)

Jam 已经把截图、详细调试信息、工单和智能体串在一起，ChatGPT 的桌面内置浏览器也支持同页标注。FToolset 仍需证明更轻的交付有独立价值，尤其是用户正在自己的浏览器里、只想交出选中内容、接收方使用不同应用的时候。若团队现有的截图或原生标注已经足够顺畅，这个方向的安装理由会变弱。 [Jam](https://chromewebstore.google.com/detail/jam/iohjgamcilhbgmhbnllfolmkmmekfmci) · [ChatGPT 桌面内置浏览器](https://help.openai.com/en/articles/20001277-using-the-built-in-browser-in-the-chatgpt-desktop-app)

### 同时保留两个对照方向

- **整理并带来源复制。** 从已经上线的链接净化、PDF 断行修复出发，比较哪一条最易复用。只有用户经常需要返回原文核对时，再测试把选中文字、标题与来源组合在一次交付中。这个方案能较快利用现有能力，但面临 Chrome 原生分享以及网页剪藏产品的竞争。 [MarkSnip](https://chromewebstore.google.com/detail/marksnip-webpage-to-markd/kcbaglhfgbkjdnpeokaamjjkddempipm?hl=en-US)
- **跨站发布前复核。** 从一种实际工作开始，例如活动稿件发布前核对公开来源、目标域名和平台字数。规则命中后定位到具体内容，由用户确认处理。这个方案可能解决更高代价的错漏，前提是能找到共用规则和稳定复用的人群。

如果验证后重心发生变化，应再判断是沿用 FToolset 的商店条目，还是用更清楚的单一用途承载。商店描述、实际功能和权限需要一起评估。 [Chrome 商店单一用途规则](https://developer.chrome.com/docs/webstore/program-policies/quality-guidelines-faq#single-purpose-policy)

## 怎么判断值得继续

1. 从每周有此类任务的人里找约 10 位，用自己的真实素材对照现有流程与最小原型。现有流程包括系统截图加手写说明、团队已有工具，以及可用的智能体原生附页或标注。可以先用简单原型测试任务，已有链接和文字流程可直接用公开版测试。
2. 记录发起者是否能独立完成、各用多少时间，以及接收者能否定位原问题、需要几轮追问。一周后问是否主动再次使用，并收集一个真实例子。商店曝光、安装和卸载衡量发现与试用，实际使用由观察或用户回访验证。 [Chrome 商店指标说明](https://developer.chrome.com/docs/webstore/metrics/)
3. 若交接原型能稳定减少追问，并出现自发复用，用这条任务设计商店首图和短演示。若现有做法同样顺手，按复用结果重新排序候选。若团队真正需要的是交付前核对，先复盘真实错漏，再决定是否做规则。智能体调用可在有重复调用需求、数据边界和运行平台都清楚时单独评估。
