# 墨笺 · 界面设计规范与优化方案

> 文档版本：Design.md V1 · 审计日期：2026-12-07
> 适用范围：`src/index.html`、`src/styles.css`、`src/app.js` 动态渲染的 UI（Markdown / 源码 / PDF / EPUB / 设置弹窗）
> 规范依据：modern-web-guidance（css / accessibility / color / typography / motion / browser-ui-theming / design-token-reactivity）
> **落地状态（2026-12-07）**：R1–R9 **已全部实施**（用户确认全做，主色采用方案 A）。改动文件：`src/styles.css`、`src/index.html`、`src/app.js`；实测探针 `tools/design-probe/probe.html`。未改版本号。
> 重要前提：**本方案不改变任何版本号**。第 8 节的勾选清单仅用于回溯，现已全部完成。

---

## 1. 结论摘要

界面骨架是健康的：已有四套主题 token、语义化 header/aside、19 处原生 `<dialog>`、`role="tablist"` / `role="status"`、`aria-live`、z-index 分层规范。真正的问题集中在两个点——**对比度**和**键盘焦点可见性**。

| 优先级 | 发现 | 实测数据 | 影响 |
| --- | --- | --- | --- |
| P0 | 三套主题的主色按钮配白字不达标 | dark **2.47:1**、yellow **3.04:1**、sepia **4.07:1**（要求 ≥4.5:1） | 按钮文字在护眼/暗色主题下难辨读 |
| P0 | 焦点态覆盖严重不足 | 47 处 `:hover` vs **6 处** `:focus`、**2 处** `:focus-visible`、**9 处** `outline: none` | 键盘用户大面积「看不见焦点在哪」 |
| P0 | 无 `<main>` / `<nav>` landmark | `main=0`、`nav=0`、`header=1`、`aside=1` | 读屏用户无法跳转到主内容区 |
| P1 | 边框对比度全线偏低 | 四主题边框/卡片仅 **1.22–1.25:1**（非文本要求 ≥3:1） | 输入框、按钮边界几乎不可见 |
| P1 | 状态色硬编码、未随主题走 | 166 处硬编码颜色；`#15803d` / `#b45309` / `#dc2626` 在 dark 主题仅 **3.37 / 3.36 / 3.50:1** | 暗色下「已保存 / 未保存 / 错误」弱化 |
| P2 | 圆角与动效数值分散 | 圆角 11 种取值（4/5/6/8/10/11px 等）、6 种 transition 时长、**0 处** `prefers-reduced-motion` | 视觉节奏不统一；前庭敏感用户无降级 |

---

## 2. 审计方法与依据

- **静态审计**：对 `src/styles.css`（2961 行）、`src/index.html`（834 行）、`src/app.js`（7505 行）做选择器、token、语义标签、ARIA 属性的全文统计。
- **对比度实测**：按 WCAG 2.1 相对亮度公式，对四套主题的「正文/画布」「正文/卡片」「弱化文字/卡片」「主色/白字」「边框/卡片」「三种状态色/卡片」逐组计算，文档中数字均为实测值，非估算。
- **规范来源**：modern-web-guidance 的 7 份指南（css、accessibility、color、typography、motion、browser-ui-theming、design-token-reactivity）。项目是 Tauri 2 + 系统 WebView（Chromium 内核），因此 Baseline「Newly available」特性可用；但桌面应用一致性优先，涉及核心交互时采用 selector fallback 而非容器样式查询。

---

## 3. 现状审计

### 3.1 技术底座

| 项目 | 现状 | 评价 |
| --- | --- | --- |
| 样式架构 | 单文件 `styles.css`，2961 行，无 `@layer`、无 `@scope` | 可维护，但层级靠源文件顺序 +  specificity 暗示 |
| 主题机制 | `:root` + `[data-theme="sepia|yellow|dark"]` 覆盖语义 token | 方向正确，符合语义 token 分层 |
| 主题数量 | 4 套（light / sepia / yellow / dark） | 需为每套配齐状态色、边框色、焦点色 |
| 字体缩放 | `--editor-font-size` / `--source-font-size` + `applyTypography()` | 已避开元素级 `zoom`，正确 |
| 层级规范 | 文件内已有 z-index 注释块（4/5/6/50/55/60/70/1000/2147483600） | 已文档化，建议升级为 token |
| 弹窗 | 19 处原生 `<dialog>` | 优于自造 overlay，浏览器自动处理 inert 与焦点锁定 |

### 3.2 设计 Token 现状

`:root` 当前只定义了 9 个颜色/圆角/阴影 token：

```css
--color-bg  --color-surface  --color-border  --color-border-strong
--color-text  --color-muted  --color-primary  --color-primary-soft
--radius  --shadow
```

问题在于**覆盖不完整**：状态色（成功/警告/危险）、焦点色、分隔线、悬浮态、选中态都未 token 化，导致 166 处硬编码颜色散落各处。突出的高频硬编码：`#fff`（14）、`#2563eb`（9）、`#dc2626`（7）、`#e5484d`（5）、`#b91c1c`（4）、`#b45309`（4）。

### 3.3 语义与可访问性

| 检查项 | 实测 | 判定 | 依据 |
| --- | --- | --- | --- |
| 页面语言 | `<html lang="zh-CN">` | ✅ | 3.1.1 |
| 页面标题 | `<title>墨笺</title>` | ✅ | 2.4.2 |
| `<main>` landmark | 0 处 | ❌ | 1.3.1 应为单一主内容区 |
| `<nav>` landmark | 0 处（工具栏是 `<div>`） | ⚠️ | 1.3.6 可加 `role="navigation"` + `aria-label` |
| `<header>` / `<aside>` | 1 / 1 | ✅ | 已有 |
| 标签栏 | `role="tablist"` + `aria-label="打开的文件"` | ✅ | 但缺 `tab` / `aria-selected` |
| 状态提示 | `role="status"` + `aria-live="polite"`（toast、file-state） | ✅ | 4.1.3 |
| 查找栏 | `role="search"` | ✅ | 1.3.6 |
| 图标按钮 | 57 处 `aria-label` | ✅ | 命名到位 |
| 开关状态 | 4 处 `aria-pressed`、1 处 `aria-expanded` | ⚠️ | 查找栏开关已用 `aria-pressed`，可推广到列选/大小写 |
| 焦点可见 | `:focus` 6 处、`:focus-visible` 2 处、`outline: none` 9 处 | ❌ | 2.4.7 / 1.4.11 |
| 点击目标尺寸 | 工具栏按钮多为 26–28px 高 | ⚠️ | 2.5.8 建议 ≥24×24，基本达标但余量小 |
| 动效降级 | `prefers-reduced-motion` 0 处 | ❌ | 2.3.3 |
| 强制颜色模式 | `forced-colors` 0 处 | ⚠️ | Windows 高对比度下依赖 box-shadow 的边界会消失 |

### 3.4 四主题对比度实测

判定标准：正文 ≥4.5:1，大字/图标 ≥3:1，非文本边界 ≥3:1。

| 组合 | light | sepia | yellow | dark | 要求 |
| --- | --- | --- | --- | --- | --- |
| 正文 / 画布 | 14.06 ✅ | 9.92 ✅ | 9.65 ✅ | 15.39 ✅ | ≥4.5 |
| 正文 / 卡片 | 14.68 ✅ | 9.37 ✅ | 9.73 ✅ | 13.75 ✅ | ≥4.5 |
| 弱化文字 / 卡片 | 4.83 ✅ | 4.68 ✅ | 4.91 ✅ | 6.61 ✅ | ≥4.5 |
| **主色 / 白字** | 5.17 ✅ | **4.07 ❌** | **3.04 ❌** | **2.47 ❌** | ≥4.5 |
| 主色文字 / 卡片 | 5.17 ✅ | 3.18 ⚠️ | 2.84 ❌ | 6.84 ✅ | ≥4.5 |
| 边框 / 卡片 | 1.24 ❌ | 1.25 ❌ | 1.22 ❌ | 1.25 ❌ | ≥3 |
| 强边框 / 卡片 | 1.47 ❌ | 1.52 ❌ | 1.48 ❌ | 1.64 ❌ | ≥3 |
| 已保存绿 / 卡片 | 5.02 ✅ | 3.92 ⚠️ | 4.70 ✅ | 3.37 ⚠️ | ≥4.5 |
| 未保存橙 / 卡片 | 5.02 ✅ | 3.93 ⚠️ | 4.70 ✅ | 3.36 ⚠️ | ≥4.5 |
| 错误红 / 卡片 | 4.83 ✅ | 3.77 ⚠️ | 4.52 ✅ | 3.50 ⚠️ | ≥4.5 |

> 说明：边框/卡片这一行偏低在浅色主题里常见，但 WCAG 1.4.11 对「构成控件边界的边框」要求 3:1；输入框、按钮若只靠 1.2:1 的边框界定，等于没有可见边界。

### 3.5 视觉一致性

| 项目 | 实测 | 建议 |
| --- | --- | --- |
| 圆角 | 6px×44、4px×12、8px×9、2px×9、5px×3、10px×3、11px×2 | 收敛为 4 档：2 / 4 / 6 / 999 |
| transition 时长 | 0.28s×2、0.16s×2、0.12s×2、.12s×2、0.8s×1、0.7s×1 | 收敛为 120 / 180ms 两档 |
| z-index | 已有明确阶梯（见 styles.css L244） | 升级为 `--z-*` token，避免散落数字 |
| 颜色硬编码 | 166 处 | 语义色全部 token 化；语法高亮色可保留字面量 |

---

## 4. 目标设计系统

### 4.1 Token 四层模型

按 `css` 指南的分层思路，但**只做两层**——项目规模不需要四层，避免过度工程：

| 层 | 命名 | 示例 | 说明 |
| --- | --- | --- | --- |
| Tier 1 字面 | `--c-blue-600`、`--space-2` | 主题无关的原始值 | 可省略，直接用语义层 |
| Tier 2 语义 | `--color-primary`、`--color-danger`、`--border-strong` | 主题切换只改这一层 | **当前主要缺口** |
| Tier 3 组件 | `--button-bg`、`--tab-indicator` | 组件引用语义层，便于局部覆写 | 按需引入 |

关键约束：**主题切换只改 Tier 2**，组件代码禁止出现裸色值。

### 4.2 修正后的主题 token

以下是实测达标的候选值，可直接替换对应主题的 `[data-theme]` 块：

| Token | light | sepia | yellow | dark | 实测对比度 |
| --- | --- | --- | --- | --- | --- |
| `--color-primary`（配白字） | `#2563eb` | `#237a3e` | `#96690f` | `#6aa6ff`* | 5.17 / 5.35 / 4.86 / — |
| `--color-on-primary` | `#ffffff` | `#ffffff` | `#ffffff` | **`#0f1115`** | — / — / — / 7.66 |
| `--color-border-strong` | `#8c929b` | `#4f7f59` | `#8e7f37` | `#6b7685` | 3.13 / 3.64 / 3.75 / 3.66 |
| `--color-success` | `#15803d` | `#1e6e38` | `#15803d` | `#4ade80` | 5.02 / 4.91 / 4.70 / 9.69 |
| `--color-warning` | `#b45309` | `#7a5210` | `#8a5f13` | `#fbbf24` | 5.02 / 5.40 / 5.28 / 10.11 |
| `--color-danger` | `#dc2626` | `#a91a1a` | `#b91c1c` | `#f87171` | 4.83 / 5.76 / 6.06 / 6.10 |

> sepia 的卡片底色是 `#c7edcc`（比画布更深），状态色必须单独取更深的绿/棕/红——初稿写的 `#2f8f4e` 在该底色上仅 **3.18:1**，已修正为 `#1e6e38`（4.91:1）。所有数值均为实测。
| `--color-focus` | `#2563eb` | `#237a3e` | `#96690f` | `#79b0ff` | ≥3（非文本） |

> \* dark 主题建议**保留亮蓝 `#6aa6ff` 作为强调色，但把按钮文字反转为深色**（`#0f1115`，7.66:1）。若坚持白字，需换用深蓝 `#1e5ac8`（6.27:1），视觉上会明显变暗。两种方案二选一，不要混用。

### 4.3 排版、间距、圆角、阴影

- **行高**：继续用无单位数（`--editor-line-height: 1.7`），保证字号变化时等比缩放。现有做法正确。
- **字号**：界面 chrome 用 `px` 可以接受（桌面应用固定 DPI 场景）；正文继续走 `--editor-font-size` 变量。不要给包含文字的按钮/标签设固定 `height`，改用 `min-block-size`，避免用户放大文字时裁切。
- **行宽**：长文正文建议 `max-width: 70ch`——但注意，本项目记忆中明确「画布铺满、无 max-width」，因此**该规则只用于弹窗内的说明文字和 preview，不用于编辑器正文**。
- **间距**：建议 `--space-1: 4px / --space-2: 8px / --space-3: 12px / --space-4: 16px / --space-6: 24px`，现有 padding 值（6/8/10/12）大体落在这一档。
- **圆角**：`--radius-sm: 2px`（chip、小徽标）、`--radius-md: 6px`（按钮、输入框，沿用现有 44 处 6px）、`--radius-lg: 10px`（卡片）、`--radius-pill: 999px`（开关胶囊）。
- **阴影**：保留现有 `--shadow`，另设 `--shadow-popover: 0 8px 24px rgba(0,0,0,.16)` 给浮层；暗色主题下阴影应减弱。

### 4.4 交互态规范

所有可交互元素必须实现四态，且**悬浮态排除禁用**：

```css
:where(button, .header-btn, .tab, .tb-btn):hover:not(:disabled) { /* ... */ }
:where(button, .header-btn, .tab, .tb-btn):active:not(:disabled) { /* ... */ }
:where(button, .header-btn, .tab, .tb-btn):disabled { opacity: .45; cursor: not-allowed; }

/* 焦点：统一采用 :focus-visible，只在键盘交互时显示 */
:where(button, a, input, select, textarea, [tabindex]):focus-visible {
  outline: 2px solid var(--color-focus);
  outline-offset: 2px;
}
```

对现有 9 处 `outline: none` 的处理原则：**逐处确认是否有替代焦点环**，没有就必须补上；不要为了「好看」全局移除。

### 4.5 动效

- 只动 `opacity` 和 `transform`，避免动 `top/left/width`（合成器线程性能）。
- 新增 `@media (prefers-reduced-motion: reduce)`，只关闭位移/缩放/旋转，**保留颜色过渡**。不要全局 `animation-duration: 0.01ms`。
- 时长收敛到 `--motion-fast: 120ms` 与 `--motion-normal: 180ms`。

### 4.6 系统 UI 主题化

- 四套主题各设 `color-scheme: light`（dark 主题设 `dark`），让滚动条、原生下拉、表单控件自动跟随。
- 设 `accent-color: var(--color-primary)`，原生 checkbox/radio 自动取主题色。
- 用 `scrollbar-color` 保证滑块与轨道 ≥3:1；避免 `scrollbar-width: thin`（目标过小）。
- 正文容器**禁止** `user-select: none`（仅 chrome 区域可用），当前 `.header-label` 的 `user-select: none` 属于 chrome，可接受。

---

## 5. 分主题修复方案（重点）

### 5.1 主色按钮对比度

三种方案，推荐 A：

| 方案 | 做法 | 优点 | 代价 |
| --- | --- | --- | --- |
| **A（推荐）** | dark 主题按钮文字改 `--color-on-primary: #0f1115`，保留亮蓝底 | 保留护眼亮蓝视觉；7.66:1 余量大 | 需检查所有白字硬编码处 |
| B | dark 主色换深蓝 `#1e5ac8`，继续白字 | 改动最小 | 6.27:1；亮蓝氛围消失 |
| C | sepia / yellow 同时换深主色（`#237a3e` / `#96690f`），dark 用 A | 三主题全部达标 | 改动面最大 |

无论哪种方案，sepia 和 yellow 都必须改——当前 4.07 和 3.04 明显不达标。

### 5.2 状态色 token 化

把 `#15803d` / `#b45309` / `#dc2626` 替换为 `--color-success` / `--color-warning` / `--color-danger`，并在各主题块给出取值（见 4.2 表）。好处：

- CSS 只写一次语义，四套主题自动适配；
- 暗色主题从 3.3–3.5 提升到 ≥4.5；
- 符合 `color` 指南「不要只靠颜色表达状态」——现有 `.file-state` 已有「已保存/未保存」文字，满足 1.4.1；`.dirty-dot` 是纯色圆点，建议加 `aria-label` 或 `title` 文字说明。

### 5.3 边框与分隔线

当前 `--color-border` 用于大量纯装饰性分隔线。建议区分两个 token：

- `--color-divider`：装饰性分隔线，可保持低对比（1.2:1 无妨）。
- `--color-border-strong`：**控件边界**必须 ≥3:1，用 4.2 表的候选值。

改动时只需把输入框、按钮、下拉的 `border-color` 从 `--color-border` 换成 `--color-border-strong`。

### 5.4 焦点环

1. 新增统一 `:focus-visible` 规则（见 4.4），放在 `styles.css` 靠后位置，用 `:where()` 降低特异性，避免误伤第三方组件。
2. 盘点 9 处 `outline: none`，逐处补替代焦点环。
3. 焦点色用 `--color-focus`，与 `--color-primary` 分离——这样 yellow 主题下主色是棕黄、焦点仍是高辨识的蓝/亮蓝。
4. 提示：若某元素用了 `clip-path` / `mask-image`（当前未见），焦点环要画在未裁剪的父元素上。

### 5.5 语义结构补强

```html
<header class="app-header">…</header>
<div class="toolbar" id="toolbar" role="navigation" aria-label="编辑工具栏">…</div>
<div class="tab-bar" role="tablist" aria-label="打开的文件">…</div>
<main id="editor-wrap" class="editor-wrap">…</main>
<aside class="workdir-sidebar" aria-label="工作目录">…</aside>
<div class="status-bar" role="contentinfo">…</div>
```

- `<main>` 只能有一个，放编辑区。
- 标签项补 `role="tab"` 与 `aria-selected`（由 `renderTabs()` 同步写入）。
- 原生 `<dialog>` 已自动处理焦点锁定，不要再加手写 focus trap。

---

## 6. 优化路线图

| 编号 | 优先级 | 改动 | 文件 | 验收标准 |
| --- | --- | --- | --- | --- |
| R1 | P0 | 修正 sepia/yellow/dark 主色与 `--color-on-primary` | `styles.css` | 四主题按钮文字实测 ≥4.5:1 |
| R2 | P0 | 补统一 `:focus-visible`，盘点 9 处 `outline: none` | `styles.css` | Tab 遍历全程可见焦点环，对比 ≥3:1 |
| R3 | P0 | 编辑区包 `<main>`，工具栏加 `role="navigation"`，标签补 `aria-selected` | `index.html` / `app.js` | 读屏可跳转主内容；标签状态可读 |
| R4 | P1 | 新增 `--color-success/warning/danger/focus` 并替换硬编码 | `styles.css` | 硬编码颜色 166 → <80；状态色跨主题 ≥4.5 |
| R5 | P1 | 拆分 `--color-divider` 与 `--color-border-strong`，控件边界 ≥3:1 | `styles.css` | 四主题输入框/按钮边界实测 ≥3:1 |
| R6 | P1 | 加 `color-scheme` / `accent-color` / `scrollbar-color` | `styles.css` | 暗色主题滚动条与原生控件同步变暗 |
| R7 | P2 | 圆角收敛为 4 档、时长收敛为 2 档 | `styles.css` | 圆角取值 ≤4 种、transition 时长 ≤2 种 |
| R8 | P2 | 加 `prefers-reduced-motion` 与 `forced-colors` 兜底 | `styles.css` | 系统开启减少动效/高对比度时界面仍可用 |
| R9 | P2 | 组件 token 化（button / tab / modal） | `styles.css` | 三组件引用 `--component-*` 而非裸值 |

> 所有 R 项均不涉及 Rust 侧与版本号。前端改动后按项目惯例需重新编译才能进入 `frontendDist`。

---

## 7. 组件规范速查

| 组件 | 尺寸 | 圆角 | 交互态 | 备注 |
| --- | --- | --- | --- | --- |
| 顶栏按钮 | 高 28–32px，padding 6px 10px | 6px | hover 边框变主色、focus 环 | `aria-label` 与可见文字一致 |
| 工具栏按钮 | 最小 24×24px | 4px | hover / active / disabled | 紧凑但不低于 2.5.8 下限 |
| 标签 | 高 28px | 6px 顶角 | selected 用下划线 + `aria-selected` | 不只靠颜色表示选中 |
| 输入框 / 下拉 | 高 28px | 4px | focus 环 + 强边框 | `<label for>` 关联，禁止 placeholder 当标签 |
| 设置卡片 | padding 16px | 10px | 无 hover | `.set-row` 标题 + 说明 + 右控件 |
| 弹窗 | `<dialog>` | 10px | 原生 inert | `aria-labelledby` 指向标题 |
| Toast | padding 10px 18px | 6px | `role="status"` | 错误态用 `toast-error`，且必须有文字 |

---

## 8. 落地与验收清单

以下为**已实施**的改动清单（2026-12-07 全部完成，主色采用方案 A）：

- [x] R1 修正三套主题主色对比度（方案 A：dark 按钮文字反转为深色）
- [x] R2 补焦点态并盘点 9 处 `outline: none`
- [x] R3 补 `<main>` / `role="navigation"` / `role="contentinfo"` / `tabindex`
- [x] R4 状态色 token 化
- [x] R5 边框分级
- [x] R6 系统 UI 主题化
- [x] R7 圆角与动效数值收敛
- [x] R8 减少动效 / 高对比度兜底
- [x] R9 组件 token 化

### 落地后实测对比度（Edge headless 计算值）

| 主题 | 按钮文字/底色 | 边框/卡片 | success | warning | color-scheme |
| --- | --- | --- | --- | --- | --- |
| light | **5.17** | #8c929b | #15803d | #b45309 | light |
| sepia | **5.35** | #4f7f59 | #1e6e38 | #7a5210 | light |
| yellow | **4.86** | #8e7f37 | #15803d | #8a5f13 | light |
| dark | **7.66** | #6b7685 | #4ade80 | #fbbf24 | dark |

四主题按钮文字对比度全部 ≥4.5:1，边框全部 ≥3:1。验证脚本：`tools/design-probe/probe.html`。

### 本机验证建议

改完后按项目惯例跑：`node --check src/app.js` → `cargo test --release --lib`（不要用 `cargo check`）→ `cargo build --release`，再用 `tools/uidiag` 做无头截图比对四套主题。对比度复核可用任意 WCAG 计算器，重点是主色按钮、边框、状态色三组。

---

### Modern Web Guidance

- **`css`**：采用两层 token 而非四层，并用 `:where()` 降低交互态选择器特异性、用 `:hover:not(:disabled)` 避免禁用态被悬浮覆写，防止「规则 reorder 后禁用按钮出现 hover 背景」的坑（"Use CSS custom properties on `:root` to define core design variables"）。
- **`accessibility`**：把焦点统一到 `:focus-visible`、补齐 `<main>` landmark 与标签 `aria-selected`，因为项目有 9 处 `outline: none` 却仅 2 处 `:focus-visible`（"Use `:focus-visible` when styling focus indicators"）。
- **`color`**：四主题逐组实测对比度，并给出 `color-mix()` 之外的固定候选色，避免暗色主色白字仅 2.47:1 的不可读问题（"Maintain 4.5:1 for normal text and 3:1 for large text"）。
- **`typography`**：保留无单位 line-height，改「固定 height」为 `min-block-size` 以防放大文字时裁切，正文行宽限制仅用于弹窗、不碰编辑器铺满画布（"DON'T set a fixed `height` or `block-size` on elements that contain text"）。
- **`motion`**：只在 `prefers-reduced-motion: reduce` 中关闭位移/缩放而保留颜色过渡，不做全局 `animation-duration: 0.01ms`（"DO NOT globally apply `animation-duration: 0.01ms`"）。
- **`browser-ui-theming`**：引入 `color-scheme` / `accent-color` / `scrollbar-color`，并明确正文区域禁用 `user-select: none`（"Use `color-scheme` to have browser UI adapt to light/dark mode"）。
- **`design-token-reactivity`**：密度模式建议用 `[data-density]` + `:where()` selector fallback，而非仅靠容器样式查询——桌面应用核心交互需要确定性回退（"For core features, an alternate approach using selectors should be used"）。
