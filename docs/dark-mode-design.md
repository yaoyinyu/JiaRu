# 深色模式设计与实现 — 甲如

状态：已实现，2026-12-04。正式站当前能力与验收范围见[技术白皮书](technical-whitepaper.md)§4.8，验证回执见[当日开发日志](../dev-log/2026-12-04.md)。本文维护现行设计与实现约定，实际色值以 `src/app/globals.css` 为准。

## 1. 设计与范围

- 采用暖调深灰、米白文字、柔珊瑚强调，与浅色米白风格保持一致。页面、卡片、弹层通过表面亮度区分，深色阴影减弱。
- 默认跟随设备深浅设置，并提供「跟随系统 / 浅色 / 深色」三态。手动选择即时生效并保留到后续访问；选择跟随系统后恢复自动适配。
- 正式站首页、图库、编辑器、AI 生图、AR 试戴、分析、登录、账户、隐私和设备基准页共用主题机制。独立预览 `design/consumer-v1` 与开发专用 `/ar-demo` 保留各自设计。
- 照片、甲油色、纹理、相机、画布、色卡和导出图保持原有色彩；只调整界面及中性容器。原有识别与渲染流程继续使用业务数据色。
- 复用现有 CSS 令牌和弹层基元，无新增主题依赖。

## 2. 双主题视觉

### 2.1 核心令牌

| 用途 | 令牌 | 浅色 | 深色 |
| --- | --- | --- | --- |
| 页面 | `--paper` | `#f7f4ee` | `#1a1917` |
| 卡片 | `--surface` | `#f7f4ee` | `#23211e` |
| 弹层 | `--surface-raised` | `#fffdf8` | `#2b2824` |
| 主文字 | `--ink` | `#292a27` | `#ece7de` |
| 次级文字 | `--muted` | `#67685f` | `#a8a49a` |
| 强调色 | `--coral` | `#ac5145` | `#d98a7d` |
| 强调文字 | `--coral-text` | `#a34b3f` | `#e09a8d` |
| 强调容器 | `--coral-soft` | `#f0e2db` | `#3a2c28` |
| 装饰细边 | `--line` | `#deddd4` | `#3a3833` |
| 控件边框 | `--line-strong` | `#878276` | `#817c70` |
| 主按钮文字 | `--button-text` | `#ffffff` | `#1a1917` |

成功、警告、错误、次级按钮、头像与开关阴影均使用双主题语义令牌。旧 pink/rose/purple/slate 刻度通过 `@theme inline` 引用运行时变量，保持已有页面与两套主题同步；浅色品牌深浅刻度继续保留原值。

### 2.2 层级与状态

- 深色页面、卡片和弹层逐层提亮；凸凹阴影保持左上亮、右下暗，收紧亮边扩散范围，减少灰雾感。
- 弹层使用独立的 `--dialog-overlay`、`--dialog-edge` 与 `--dialog-shadow`。深色以近黑遮罩压暗背景，配合细边和定向投影突出弹层；浅色继续采用原有墨色遮罩与新拟态阴影。
- 深色主按钮采用亮珊瑚底与深色字；浅色保留珊瑚底白字。错误、成功、警告同时提供文字、图标或形状提示。
- 装饰分隔用 `--line`；输入框、主题选项与开关等依赖轮廓识别的位置用 `--line-strong`。键盘焦点使用 2px 珊瑚外圈。
- 浅深切换时短暂暂停现有颜色与阴影过渡，待新主题完成绘制后恢复，避免浅色阴影残留发亮。普通交互继续沿用既有动效；减少动态效果设置继续生效。
- 加载扫光在深色下降低亮度。图片与画布周边维持中性间隔，图片内容原样呈现。

## 3. 主题机制

| 环节 | 当前实现 |
| --- | --- |
| 存储 | `localStorage` 的 `jiaru-theme`；值为 `system`、`light`、`dark`，缺失或非法值采用 `system` |
| 首帧 | `layout.tsx` 在 `head` 放置同步内联原生脚本，先解析偏好及设备设置，再设置根元素 `data-theme` 与 `color-scheme` |
| 客户端 | `ThemeProvider` 用 `useSyncExternalStore` 连接 `theme-client.ts`，同步控件选中状态与页面外观 |
| 系统变化 | 监听 `prefers-color-scheme`；跟随系统时即时换色，手动模式保留所选主题 |
| 标签页同步 | 监听同源 `storage` 事件；其他标签页修改偏好或清除存储时同步解析 |
| 地址栏及原生控件 | `viewport` 声明双主题元数据；启动与切换时同步实际主题颜色及浏览器原生控件配色 |
| 存储异常 | 读取失败时跟随设备；写入失败时当前页面仍可切换，后续访问重新按可读偏好解析 |

首帧采用同步原生脚本，替换初始方案的 `next/script beforeInteractive`，避免主题解析依赖延迟加载的框架脚本。React 根元素仅对脚本管理的根属性使用 `suppressHydrationWarning`，其余内容按正常规则校验。脚本被禁用或被外部策略拦截时使用基础浅色；后续启用强制 CSP 时须允许该脚本执行。

## 4. 入口与组件

- 桌面顶部圆形外观按钮，图标反映当前选择：显示器代表跟随系统，太阳代表浅色，月亮代表深色。按钮名称包含当前模式。
- 点击后使用现有 `AppDialog` 展示三张带样式缩略图的选择卡，分别直观呈现自动、浅色和深色。缩略图为装饰界面示意；保留原生单选项、可访问组名及整卡点按，视觉标题只显示一次。
- 弹窗打开时焦点落在当前选项，Tab 圈定、Escape 和遮罩关闭、关闭后回焦继续生效；提供显式「完成」按钮。选择即时生效，完成按钮用于关闭。
- 手机在「我的」账户页提供外观设置卡，未登录、加载中和读取失败时同样可操作。横屏达到桌面断点后使用头部按钮。
- `ThemeOptions` 复用于两端，标签整行可点按；主题选择只保存在当前设备浏览器。

主要文件：`src/lib/theme.ts`、`src/lib/theme-client.ts`、`ThemeProvider`、`ThemeControl`、`ThemeOptions`、`ThemeSettings`、`src/app/globals.css`。

## 5. 验证与保真

- `tests/theme.test.ts` 验证偏好解析、优先级、真实启动脚本及双主题实际令牌对比度：关键正文、状态文字与按钮至少 4.5:1，关键控件边框至少 3:1。
- `e2e/theme.spec.ts` 在真实桌面 Edge 中验证系统浅深首帧、慢脚本、持久化、系统实时变化、跨标签页、存储受限、当前选项初始焦点、完整焦点边框、完成关闭/回焦、开关焦点与主题切换即时阴影。
- 10 个正式页面按浅/深两主题和 1440/390px 两宽度覆盖，检查资源、页面异常、坏图及横向溢出；另覆盖 320px 触控模拟、短横屏、200% 文字放大和减少动态效果。
- 编辑器使用合成照片及条纹纹理，通过正式草稿恢复和保存流程比较两主题实际画布与下载 PNG，要求逐字节一致。该测试只验证界面换色对导出的影响。
- UI 截图用于核对表面层级、文字、容器、弹层与图片原色；当前截图和机器回执保存在本地忽略目录，索引见当日日志。

可复跑命令：`npm.cmd run typecheck`、`npm.cmd run typecheck:tests`、`node --no-warnings --experimental-strip-types --test tests/theme.test.ts`、`npm.cmd exec -- playwright test e2e/theme.spec.ts`。浏览器测试使用配置中的隔离数据库，运行前确认端口空闲；具体环境规则见[开发与排障](agent-rules/development.md)。

## 6. 待复核事项

- 手机真机的屏幕亮度、OLED 观感、系统地址栏和软键盘适配，仍需实机复核；当前触控与横屏验证来自桌面浏览器设备模拟。
- 用户对暖深灰基底及新拟态质感的视觉意见可直接用于后续微调。
- 浏览器原生高对比增强和额外纯黑选项留作后续需求。
- 相机真实画面与模型业务验收沿用各自原有质量门，当前结果见白皮书相关章节。

## 参考资料

初始方案采用以下资料作为设计背景，当前实现与测试以上述源码和回执为准：

- [web.dev：色彩主题](https://web.developers.google.cn/articles/baseline-in-action-color-theme)
- [Material Design：Dark theme](https://m2.material.io/design/color/dark-theme.html)
- [Android：实现深色主题](https://developer.android.com/develop/ui/views/theming/darktheme)
- [Apple HIG：Dark Mode](https://developer.apple.com/design/human-interface-guidelines/dark-mode)
- [W3C：WCAG 2.2](https://www.w3.org/TR/WCAG22/)
