# FToolset 1.3.0 提审清单

本次新增离线 JSON 编辑器。打开「全部工具 → 开发工具」或搜索「JSON」即可进入。四个日常工具继续保留在默认快捷栏。

## 上传材料

| 材料 | 使用位置 |
| --- | --- |
| `.output/ftoolset-1.3.0-chrome.zip` | Developer Dashboard 上传新版本包。Manifest V3，`manifest.json` 位于 ZIP 根目录 |
| [128 × 128 扩展图标](../public/icon/128.png) | Store listing 图标，ZIP 内路径为 `icon/128.png` |
| [英文说明](LISTING_EN.md) · [简体中文说明](LISTING_ZH.md) | 分别粘贴详细介绍。标题和短简介来自 ZIP 内对应语言的 manifest 字段 |
| [英文二维码](screenshots/en-01-qr.png) · [英文链接净化](screenshots/en-02-link.png) · [英文文字整理](screenshots/en-03-text.png) · [英文网页取色](screenshots/en-04-color.png) · [英文 JSON 编辑器](screenshots/en-05-json.png) | 英文本地化截图（5 张） |
| [中文二维码](screenshots/zh-cn-01-qr.png) · [中文链接净化](screenshots/zh-cn-02-link.png) · [中文文字整理](screenshots/zh-cn-03-text.png) · [中文网页取色](screenshots/zh-cn-04-color.png) · [中文 JSON 编辑器](screenshots/zh-cn-05-json.png) | 简体中文本地化截图（5 张） |
| [440 × 280 小促销图](small-promo-440x280.png) | Small promo tile，两种语言共用 |
| [双语隐私政策](PRIVACY.md) · [权限说明](PERMISSIONS_JUSTIFICATION.md) | Privacy practices。政策发布到无需登录即可访问的 HTTPS 页面后填写 URL |

全部截图均为 `1280 × 800` 不透明 RGB PNG。前四张沿用日常工具素材，第五张取自实际运行的 JSON 编辑器标签页。示例网址与内容均为演示数据。

## 本地核对

- [x] 类型检查、92 项单测和 WXT 生产构建通过。
- [x] macOS Playwright Chromium 端到端测试 22 项通过，覆盖 JSON 校验、转换、导出、筛选、快捷栏和放大模式草稿交接。
- [x] ZIP 含 18 个文件（191,139 字节），逐文件与生产构建一致。Manifest 为 `1.3.0`、默认英语、最低 Chrome `111`，包含双语资源和第三方许可通知。
- [x] Manifest 权限为 `activeTab`、`storage`、`contextMenus`，生产 CSP 包含 `connect-src 'none'`。

ZIP SHA-256

```text
aa860d44bac3bd99f8b912c73a076a06b7104ee7585f59cdbbc39e940c48f685
```

重新打包后需重新核对 SHA-256，并验证新包与商店材料一致。

## Developer Dashboard

1. 登录 [Chrome Web Store Developer Dashboard](https://chrome.google.com/webstore/devconsole)，进入 FToolset 项目（若为首次新建则选 **Add new item**）。
2. 核对版本与 ZIP SHA-256，在 **Package** 上传新包，确认权限为 `activeTab`、`storage`、`contextMenus`。
3. 在 **Store listing** 分别保存英文和简体中文详细介绍，并在每种语言的截图末尾添加 JSON 编辑器截图。核对分类、图标和小促销图。
4. 在 **Privacy practices** 核对 [单一用途和权限说明](PERMISSIONS_JUSTIFICATION.md)。JSON 编辑无需新增权限。核对 **Remote code** 为 **No**，确认隐私政策可公开访问且内容涵盖 JSON 编辑。
5. 发布者核对保存的草稿后点击 **Submit for Review**，并选择审核通过后的发布时间。

2026-12-08 已核对后台草稿为 `1.3.0`，公开版本为 `1.2.0`。英文和简体中文介绍、各 5 张截图及单一用途说明已保存。提请审核待发布者操作。

## Privacy practices 数据类型

- **Website content** 建议勾选。扩展按用户主动操作读取所选网页文字、右键链接或用户主动选择的本机图片/屏幕单像素色值，并在本机完成处理。
- **Web history** 建议保守勾选并在说明中写明仅使用当前活动标签页的 URL（用于二维码生成器与链接净化预填）。Chrome 的用户数据 FAQ 将互动过的网页 URL 列入浏览活动，FToolset 不读取访问历史列表。
- JSON 编辑器处理用户输入或粘贴的内容，全部转换在本机进行。现有数据用途及双语隐私政策见 [PRIVACY.md](PRIVACY.md)。
- 由发布者在提交前核对现有三项 Limited Use 认证。

## Chrome 官方说明

- [准备扩展与 ZIP](https://developer.chrome.com/docs/webstore/prepare)
- [首次发布与更新步骤](https://developer.chrome.com/docs/webstore/publish)
- [账号与联系邮箱](https://developer.chrome.com/docs/webstore/set-up-account) · [两步验证](https://developer.chrome.com/docs/webstore/program-policies/two-step-verification) · [Trader 声明](https://developer.chrome.com/docs/webstore/program-policies/trader-verification-faq)
- [商店说明和本地化素材](https://developer.chrome.com/docs/webstore/cws-dashboard-listing) · [图像规格](https://developer.chrome.com/docs/webstore/images) · [分类](https://developer.chrome.com/docs/webstore/best-practices)
- [隐私字段与认证](https://developer.chrome.com/docs/webstore/cws-dashboard-privacy) · [用户数据与纯本机处理 FAQ](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq)
- [分发设置](https://developer.chrome.com/docs/webstore/cws-dashboard-distribution) · [评审指引](https://developer.chrome.com/docs/webstore/cws-dashboard-test-instructions)
