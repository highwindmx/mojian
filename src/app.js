"use strict";
(function () {
  /* 现代 API 兜底：WebView2 版本随用户机器而定，缺哪个才补等价旧写法。 */
  if (typeof Promise.withResolvers !== "function") {
    Promise.withResolvers = function () {
      let resolve, reject;
      const promise = new Promise(function (res, rej) { resolve = res; reject = rej; });
      return { promise: promise, resolve: resolve, reject: reject };
    };
  }
  if (typeof Object.groupBy !== "function") {
    Object.groupBy = function (items, fn) {
      const out = Object.create(null);
      let i = 0;
      for (const item of items) {
        const key = fn(item, i++);
        (out[key] || (out[key] = [])).push(item);
      }
      return out;
    };
  }
  if (typeof Array.prototype.toSorted !== "function") {
    Array.prototype.toSorted = function (cmp) { return this.slice().sort(cmp); };
  }

  /* =====================================================================
   * Tauri 全局 API（withGlobalTauri: true）
   * ===================================================================== */
  const TAURI = window.__TAURI__ || {};
  const TAURI_CORE = TAURI.core || TAURI.tauri || null;

  /* Tauri API 桥接：自动适配 v1(__TAURI__.tauri) 与 v2(__TAURI__.core)；
   * 对话框插件默认非全局，改走 plugin:dialog 命令直接调用 Rust 插件。 */
  function tauriInvoke(cmd, args) {
    if (TAURI_CORE && typeof TAURI_CORE.invoke === "function") {
      return TAURI_CORE.invoke(cmd, args);
    }
    if (TAURI && typeof TAURI.invoke === "function") {
      return TAURI.invoke(cmd, args);
    }
    return Promise.reject(new Error("Tauri 运行时不可用（请通过 cargo build 产物运行）"));
  }
  function tauriOpen(opts) {
    if (TAURI.dialog && typeof TAURI.dialog.open === "function") {
      return TAURI.dialog.open(opts);
    }
    return tauriInvoke("plugin:dialog|open", { options: opts });
  }
  function tauriSave(opts) {
    if (TAURI.dialog && typeof TAURI.dialog.save === "function") {
      return TAURI.dialog.save(opts);
    }
    return tauriInvoke("plugin:dialog|save", { options: opts });
  }
  function tauriListen(name, cb) {
    if (TAURI.event && typeof TAURI.event.listen === "function") {
      return TAURI.event.listen(name, cb);
    }
    return Promise.reject(new Error("Tauri 事件 API 不可用"));
  }

  /* =====================================================================
   * 配置持久化（写入 exe 同目录 mojian.config.json）
   * ===================================================================== */
  const DEFAULT_CONFIG = {
    windowSize: null,      // { w, h } 物理像素；关闭前的窗格大小
    theme: "light",        // light | sepia(豆沙绿) | yellow(米黄) | dark(深色)
    toolbar: null,         // 工具栏自定义布局（按钮顺序/显隐），null=使用默认
    pdfToolbar: null,      // PDF 工具栏自定义布局（同上），null=使用默认
    defaultEncoding: "",   // ""=自动(UTF-8 优先, GBK 兜底) | "utf-8" | "gbk" | "utf-16le" | "utf-16be"
    // ---- 排版（设置 → 编辑器）：全部落到 CSS 变量，改完即时生效、不进文档内容 ----
    editorFontSize: 16,    // 正文字号 px（12–24）
    sourceFontSize: 14,    // 源码/文本栏字号 px（10–20）
    editorLineHeight: 1.7, // 正文行高（1.2–2.2，步进 0.1）
    sourceLineHeight: 1.6, // 源码栏行高（同上范围，单独可调：等宽字体通常更紧凑）
    paraSpacing: 0.6,      // 段落间距（em，0.2–1.2）
    editorFontFamily: "",  // ""=系统默认栈（中文友好）；否则是候选字体 ID，见 FONT_CHOICES
    sourceFontFamily: "",  // ""=系统等宽栈
    tabSize: 4,            // Tab 宽度 2 / 4 / 8
    useTabs: false,        // 缩进用制表符（true）还是空格（false）
    newFileEol: "system",  // 新文件行尾：system(跟随系统) | lf | crlf | cr；打开已有文件始终按文件自身
    openInExisting: true,  // 双击关联文件：true=交给已运行的窗口开标签；false=开新窗口（Rust 侧读此键决策）
    sourceSplit: false,    // 源码分栏模式（左渲染右源码）
    toolbarVisible: true,
    backupOnClose: true,   // 关闭未保存文件时是否在系统临时目录留副本（设置 → 其他）
    resumeTabs: true,      // 下次启动是否恢复上次打开的标签列表（设置 → 其他）
    unsavedBackups: [],    // 未保存副本索引：{ originalPath, backupPath, time, encoding }；启动时自动恢复到原标签
    openTabs: [],          // 上次会话打开的文件（重启后按路径重开；每项 { path, scroll }，scroll 记忆滚动位置；旧版纯字符串数组仍兼容）
    favorites: [],         // 收藏的标签文件（便于重新打开）；每项 { path, title, kind }，按收藏先后排列
    viewerBookmarks: {},   // PDF/EPUB 用户书签：{ [path]: [{ page?, href?, scrollRatio, label, time }] }
    viewerPositions: {},   // PDF/EPUB 上次阅读位置：{ [path]: { page?, href?, scrollRatio, time } }
    workdirOpen: false,    // 工作目录侧栏展开状态（默认折叠；宽窗口首次展开由用户点按钮）
    workdirWidth: 240,     // 工作目录侧栏宽度（px），可在侧栏拖动调整
  };
  let appConfig = Object.assign({}, DEFAULT_CONFIG);

  /* 排版可选字体：WebView 没有枚举系统字体的 API，写死「首选 + 同族回退栈」
     比逐个 canvas 测宽探测更可靠（探测在缺字体的中文环境下误判率高）。
     放在配置定义旁边，是因为设置面板在脚本加载期就要用它填下拉。 */
  const FONT_CHOICES = {
    body: [
      { id: "",              label: "系统默认",        stack: "" },
      { id: "yahei",         label: "微软雅黑",        stack: '"Microsoft YaHei", "PingFang SC", sans-serif' },
      { id: "dengxian",      label: "等线",            stack: 'DengXian, "Microsoft YaHei", sans-serif' },
      { id: "simsun",        label: "宋体",            stack: 'SimSun, "Songti SC", serif' },
      { id: "source-serif",  label: "思源宋体",        stack: '"Source Han Serif SC", "Noto Serif CJK SC", SimSun, serif' },
      { id: "kaiti",         label: "楷体",            stack: 'KaiTi, "Kaiti SC", serif' },
      { id: "georgia",       label: "Georgia（英文衬线）", stack: 'Georgia, "Times New Roman", serif' }
    ],
    source: [
      { id: "",              label: "系统等宽",        stack: "" },
      { id: "consolas",      label: "Consolas",        stack: "Consolas, monospace" },
      { id: "cascadia",      label: "Cascadia Mono",   stack: '"Cascadia Mono", "Cascadia Code", Consolas, monospace' },
      { id: "jetbrains",     label: "JetBrains Mono",  stack: '"JetBrains Mono", Consolas, monospace' },
      { id: "firacode",      label: "Fira Code",       stack: '"Fira Code", Consolas, monospace' },
      { id: "sourcecode",    label: "Source Code Pro", stack: '"Source Code Pro", Consolas, monospace' }
    ]
  };

  /* =====================================================================
   * 工具栏定义（数据驱动：支持自定义显隐与拖拽排序）
   * 每个条目：{ name, kind:'action'|'cmd'|'block'|'zoomlabel', value, svg, label, title, keep, reorder }
   *  - action/cmd/block 对应 data-action/data-cmd/data-block（与既有 click 委托一致）
   *  - keep:true 表示核心控件（缩放/分栏/源码），始终显示、不参与显隐、不可隐藏，
   *           且源码模式下仍可用（styles.css 仅禁用非 keep 按钮）
   *  - reorder:true 表示可进入「自定义」双列表重排顺序，但仍保留 keep 的不可隐藏与源码可用
   *  - 绑定对 BOUND_PAIRS：归一后始终保持相邻、一起移动（见 normalizeBound）
   * DEFAULT_ORDER 中的 "__divider__" 为分组分隔符；"ZOOMLABEL" 为缩放百分比标签。
   * ===================================================================== */
  const TOOLBAR_ITEMS = {
    new:        { name:"新建", kind:"action", value:"new", title:"新建文档（HTML 或 Markdown）", svg:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/><line x1="12" y1="11" x2="12" y2="17"/><line x1="9" y1="14" x2="15" y2="14"/></svg>' },
    open:       { name:"打开", kind:"action", value:"open", title:"打开 HTML / Markdown 文件", svg:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z"/></svg>' },
    prevfile:   { name:"上一个", kind:"action", value:"prevfile", title:"打开同目录下上一个受支持的文件", svg:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>' },
    nextfile:   { name:"下一个", kind:"action", value:"nextfile", title:"打开同目录下下一个受支持的文件", svg:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>' },
    save:       { name:"保存", kind:"action", value:"save", title:"保存（存回原文件）", svg:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><polyline points="17 21 17 13 7 13 7 21"/><polyline points="7 3 7 8 15 8"/></svg>' },
    saveas:     { name:"另存为", kind:"action", value:"saveas", title:"另存副本", svg:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3v4a1 1 0 0 0 1 1h4"/><path d="M5 21V5a2 2 0 0 1 2-2h7l5 5v11a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2z"/><polyline points="9 13 12 16 15 13"/><line x1="12" y1="16" x2="12" y2="9"/></svg>' },
    export:     { name:"导出", kind:"action", value:"export", title:"导出：网页或图片", svg:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12"/><polyline points="8 11 12 15 16 11"/><path d="M5 19h14"/></svg>' },
    clear:      { name:"清空", kind:"action", value:"clear", title:"清空草稿", svg:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>' },
    undo:       { name:"撤销", kind:"action", value:"undo", title:"撤销", svg:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 14L4 9l5-5"/><path d="M4 9h11a5 5 0 0 1 0 10h-3"/></svg>' },
    redo:       { name:"重做", kind:"action", value:"redo", title:"重做", svg:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 14l5-5-5-5"/><path d="M20 9H9a5 5 0 0 0 0 10h3"/></svg>' },
    bold:       { name:"加粗", kind:"cmd", value:"bold", title:"加粗", label:'<b>B</b>' },
    italic:     { name:"斜体", kind:"cmd", value:"italic", title:"斜体", label:'<i>I</i>' },
    underline:  { name:"下划线", kind:"cmd", value:"underline", title:"下划线（仅 HTML 文档，Markdown 不支持）", htmlOnly:true, label:'<u>U</u>' },
    forecolor:  { name:"文字颜色", kind:"action", value:"forecolor", title:"文字颜色（仅 HTML 文档，Markdown 不支持）", htmlOnly:true, svg:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><text x="12" y="16" font-family="Arial, Helvetica, sans-serif" font-size="15" font-weight="700" text-anchor="middle" fill="currentColor" stroke="none">A</text><line x1="5" y1="20" x2="9" y2="20" stroke="#ef4444" stroke-width="2.6"/><line x1="9.6" y1="20" x2="13.6" y2="20" stroke="#f59e0b" stroke-width="2.6"/><line x1="14.2" y1="20" x2="19" y2="20" stroke="#3b82f6" stroke-width="2.6"/></svg>' },
    backcolor:  { name:"背景颜色", kind:"action", value:"backcolor", title:"背景颜色 / 高亮（仅 HTML 文档，Markdown 不支持）", htmlOnly:true, svg:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><rect x="4.5" y="13" width="15" height="4.5" rx="1.2" fill="#fde047" stroke="none"/><text x="12" y="17" font-family="Arial, Helvetica, sans-serif" font-size="15" font-weight="700" text-anchor="middle" fill="currentColor" stroke="none">A</text></svg>' },
    H1:         { name:"标题 1", kind:"block", value:"H1", title:"一级标题", label:'1' },
    H2:         { name:"标题 2", kind:"block", value:"H2", title:"二级标题", label:'2' },
    H3:         { name:"标题 3", kind:"block", value:"H3", title:"三级标题", label:'3' },
    H4:         { name:"标题 4", kind:"block", value:"H4", title:"四级标题", label:'4' },
    H5:         { name:"标题 5", kind:"block", value:"H5", title:"五级标题", label:'5' },
    H6:         { name:"标题 6", kind:"block", value:"H6", title:"六级标题", label:'6' },
    insertUnorderedList: { name:"项目符号", kind:"cmd", value:"insertUnorderedList", title:"加圆点列表", svg:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="9" y1="6" x2="20" y2="6"/><line x1="9" y1="12" x2="20" y2="12"/><line x1="9" y1="18" x2="20" y2="18"/><circle cx="4" cy="6" r="1.4" fill="currentColor" stroke="none"/><circle cx="4" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="4" cy="18" r="1.4" fill="currentColor" stroke="none"/></svg>' },
    insertOrderedList:   { name:"编号", kind:"cmd", value:"insertOrderedList", title:"加数字列表", svg:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="10" y1="6" x2="20" y2="6"/><line x1="10" y1="12" x2="20" y2="12"/><line x1="10" y1="18" x2="20" y2="18"/><text x="2" y="8" font-size="7" fill="currentColor" stroke="none">1</text><text x="2" y="14" font-size="7" fill="currentColor" stroke="none">2</text><text x="2" y="20" font-size="7" fill="currentColor" stroke="none">3</text></svg>' },
    indent:     { name:"缩进", kind:"cmd", value:"indent", title:"向右缩进（先选中内容）", svg:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="3" y1="5" x2="21" y2="5"/><line x1="9" y1="12" x2="21" y2="12"/><line x1="3" y1="19" x2="21" y2="19"/><polyline points="3 9 7 12 3 15"/></svg>' },
    outdent:    { name:"退一级", kind:"cmd", value:"outdent", title:"向左缩进（先选中内容）", svg:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="3" y1="5" x2="21" y2="5"/><line x1="9" y1="12" x2="21" y2="12"/><line x1="3" y1="19" x2="21" y2="19"/><polyline points="7 9 3 12 7 15"/></svg>' },
    task:       { name:"任务清单", kind:"action", value:"task", title:"加待办勾选框（仅 Markdown）", mdOnly:true, svg:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4.5" width="6.5" height="6.5" rx="1.4"/><polyline points="4.4 7.7 6 9.3 8.3 5.9"/><line x1="13" y1="7.8" x2="21" y2="7.8"/><rect x="3" y="13.5" width="6.5" height="6.5" rx="1.4"/><line x1="13" y1="16.8" x2="21" y2="16.8"/></svg>' },
    BLOCKQUOTE: { name:"引用块", kind:"block", value:"BLOCKQUOTE", title:"引用块", svg:'<svg viewBox="0 0 24 24" fill="currentColor"><path d="M7 7h4v6H7v2H5V9a2 2 0 0 1 2-2zm8 0h4v6h-4v2h-2V9a2 2 0 0 1 2-2z" transform="scale(0.9) translate(1 1)"/></svg>' },
    link:       { name:"链接", kind:"action", value:"link", title:"插入/编辑链接", svg:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7 0l2-2a5 5 0 0 0-7-7l-1 1"/><path d="M14 11a5 5 0 0 0-7 0l-2 2a5 5 0 0 0 7 7l1-1"/></svg>' },
    image:      { name:"图片", kind:"action", value:"image", title:"插入图片", svg:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9.5" r="1.6"/><path d="M21 16l-5-5L5 20"/></svg>' },
    video:      { name:"视频", kind:"action", value:"video", title:"插入视频 / 嵌入播放器（仅 HTML 文档，Markdown 不支持）", htmlOnly:true, svg:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="2"/><polygon points="10 9 15 12 10 15" fill="currentColor" stroke="none"/></svg>' },
    table:      { name:"表格", kind:"action", value:"table", title:"插入表格 (3×3)", svg:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="1.5"/><line x1="3" y1="10" x2="21" y2="10"/><line x1="3" y1="15" x2="21" y2="15"/><line x1="9" y1="4" x2="9" y2="20"/><line x1="15" y1="4" x2="15" y2="20"/></svg>' },
    code:       { name:"代码块", kind:"action", value:"code", title:"插入代码块", svg:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="8 7 4 12 8 17"/><polyline points="16 7 20 12 16 17"/></svg>' },
    hr:         { name:"分割线", kind:"action", value:"hr", title:"插入分割线", svg:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="4" y1="12" x2="20" y2="12"/></svg>' },
    emoji:      { name:"表情", kind:"action", value:"emoji", title:"插入表情（Emoji）", label:'😀' },
    slides:     { name:"演示", kind:"action", value:"slides", title:"做成幻灯片播放（仅 Markdown）", svg:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="14" rx="2"/><line x1="3" y1="9" x2="21" y2="9"/><circle cx="12" cy="16" r="1.5" fill="currentColor" stroke="none"/></svg>' },
    outline:    { name:"大纲", kind:"action", value:"outline", title:"显示/隐藏 Markdown 大纲", label:'大纲', keep:true, reorder:true },
    find:       { name:"查找替换", kind:"action", value:"find", title:"查找 / 替换", svg:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>' },
    compare:    { name:"对比", kind:"action", value:"compare", title:"比较两个文档的差异（左右并排）", always:true, label:'对比' },
    zoomout:    { name:"缩小", kind:"action", value:"zoom-out", title:"缩小", label:'−', keep:true },
    zoomin:     { name:"放大", kind:"action", value:"zoom-in", title:"放大", label:'+', keep:true },
    split:      { name:"分栏", kind:"action", value:"split", title:"左右分屏对照查看", label:'分栏', keep:true, reorder:true },
    source:     { name:"原文", kind:"action", value:"source", title:"查看原始内容", label:'原文', keep:true, reorder:true },
    softwrap:   { name:"自动换行", kind:"action", value:"softwrap", title:"长行自动折行", label:'换行', keep:true, reorder:true },
    ZOOMLABEL:  { kind:"zoomlabel", keep:true },
    mergePdf:   { name:"合并PDF", kind:"action", value:"mergePdf", title:"合并多个 PDF（无需先打开 PDF）", svg:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="4" width="9" height="12" rx="1.5"/><rect x="11" y="8" width="9" height="12" rx="1.5"/></svg>' },
  };

  const DEFAULT_ORDER = [
    "new","open","mergePdf","prevfile","nextfile","save","saveas","export","clear",
    "__divider__",
    "undo","redo",
    "__divider__",
    "bold","italic","underline","forecolor","backcolor",
    "__divider__",
    "H1","H2","H3","H4","H5","H6",
    "__divider__",
    "insertUnorderedList","insertOrderedList","task","indent","outdent","BLOCKQUOTE","link",
    "__divider__",
    "image","video","table","code","hr","emoji",
    "__divider__",
    "find","compare",
    "__divider__",
    "zoomout","ZOOMLABEL","zoomin","slides","outline","split","source","softwrap",
  ];

  /** 常见纯文本 / 代码后缀（与 src-tauri/src/file_kind.rs 的 TEXT_EXTS 对齐）。
   *  用于对话框过滤器与「另存为」的类型判定；不含点、全小写。 */
  const TEXT_EXTENSIONS = [
    "txt","text","log","csv","tsv","ini","cfg","conf","config",
    "yaml","yml","xml","css","scss","less","js","mjs","cjs",
    "ts","tsx","jsx","json5","jsonc","py","rb","go","rs","java",
    "kt","c","h","cc","cpp","hpp","cs","sh","bash","zsh","bat",
    "cmd","ps1","sql","toml","properties","diff","patch","tex",
    "rst","srt","vtt","lua","php","pl","swift","scala","dart",
    "vue","svelte","gradle","make","am","asm","s","r","m",
  ];
  const TEXT_EXT_RE = new RegExp("\\.(" + TEXT_EXTENSIONS.join("|") + ")$", "i");

  /** 解析工具栏配置（缺省回退默认顺序），返回 { order, hidden } */
  function getToolbarConfig() {
    const t = appConfig.toolbar || {};
    let order;
    if (Array.isArray(t.order) && t.order.length) {
      order = t.order.slice();
      // 合并新增的默认项：若用户此前保存过工具栏顺序（早于本次新增的 outline 等项），
      // 老布局里没有这些新按钮 → 自动补到末尾，确保新功能对老用户可见。
      // （被用户主动隐藏的项在 hidden 里，renderToolbar 仍会跳过，不会被强制显示。）
      DEFAULT_ORDER.forEach(function (tok) {
        if (!order.includes(tok)) order.push(tok);
      });
    } else {
      order = DEFAULT_ORDER.slice();
    }
    const hidden = (t.hidden && typeof t.hidden === "object") ? t.hidden : {};
    return { order: order, hidden: hidden };
  }

  /** 当前是否在编辑 Markdown 文档（含未保存的 md 新文档） */
  function isMarkdownDoc() {
    return !!(currentFile && currentFile.kind === "markdown");
  }

  /** 当前可见工具栏项的统一数据源（顺序 + 显隐 + 分隔符），renderToolbar 共用 */
  /** JSON 文档仅保留文件/视图类按钮（表格数据无富文本编辑语义） */
  const JSON_ALLOWED = { new:1, open:1, prevfile:1, nextfile:1, save:1, saveas:1, find:1, compare:1, zoomout:1, ZOOMLABEL:1, zoomin:1, split:1, source:1, softwrap:1 };
  /** 纯文本模式：常驻原文视图，故不需要「原文 / 分栏 / 大纲」切换，也不要任何富文本按钮 */
  const TEXT_ALLOWED = { new:1, open:1, prevfile:1, nextfile:1, save:1, saveas:1, find:1, compare:1, zoomout:1, ZOOMLABEL:1, zoomin:1, softwrap:1 };

  function visibleTokens() {
    const cfg = getToolbarConfig();
    const md = isMarkdownDoc();
    const isJson = !!(currentFile && currentFile.kind === "json");
    const isText = !!(currentFile && currentFile.kind === "text");
    const readOnly = !!(currentFile && currentFile.readOnly);
    const out = [];
    cfg.order.forEach(function (token) {
      if (token === "__divider__") { out.push({ divider: true }); return; }
      const item = TOOLBAR_ITEMS[token];
      if (!item) return;
      if (cfg.hidden[token] && !item.keep && item.kind !== "zoomlabel") return;
      // Markdown 下隐藏"存不进 .md"的按钮（下划线/颜色/视频，htmlOnly:true），打开 HTML 时恢复显示
      if (md && item.htmlOnly) return;
      // 反向：任务清单是 GFM 语法，只有 Markdown 文档才有意义
      if (!md && item.mdOnly) return;
      // JSON 表格视图：仅保留文件/视图类按钮
      if (isJson && !JSON_ALLOWED[token]) return;
      // 纯文本视图：只留文件/查找/缩放/换行；只读文件不提供「保存」（但可另存为副本）
      if (isText && !TEXT_ALLOWED[token]) return;
      if (readOnly && token === "save") return;
      out.push({ token: token, item: item, keep: !!item.keep });
    });
    return out;
  }

  /** 依据配置动态渲染工具栏（分组 / 缩放标签 / 显隐 / 可拖拽） */
  function renderToolbar() {
    if (!toolbar) return;
    // 告诉 CM6 当前文件类型：纯文本关掉 Markdown 语言，避免缩进被误判成代码块染红。
    // 打开 / 切标签 / 另存改类型都会走这里，时机早于把内容写进 sourceView。
    document.dispatchEvent(new CustomEvent("mojian:filekind", {
      detail: { kind: (currentFile && currentFile.kind) || "markdown" }
    }));
    toolbar.replaceChildren();
    let lastWasDivider = false;
    visibleTokens().forEach(function (entry) {
      if (entry.divider) {
        if (lastWasDivider) return;
        const d = document.createElement("div");
        d.className = "divider";
        toolbar.appendChild(d);
        lastWasDivider = true;
        return;
      }
      lastWasDivider = false;
      const item = entry.item;
      const token = entry.token;
      if (item.kind === "zoomlabel") {
        const sp = document.createElement("span");
        sp.className = "zoom-label";
        sp.id = "zoom-label";
        sp.textContent = Math.round(currentZoom * 100) + "%";
        toolbar.appendChild(sp);
        return;
      }
      const btn = document.createElement("button");
      if (item.kind === "cmd") btn.dataset.cmd = item.value;
      else if (item.kind === "block") btn.dataset.block = item.value;
      else btn.dataset.action = item.value;
      btn.dataset.tip = item.title || item.name; btn.setAttribute('aria-label', item.title || item.name);
      if (item.svg) btn.innerHTML = item.svg;
      else if (item.label) btn.innerHTML = item.label;
      // keep = 核心按钮（不可隐藏）；always = 允许隐藏但源码模式下仍可点
      if (item.keep || item.always) btn.classList.add("keep");
      if (item.value === "softwrap") btn.classList.toggle("active", softWrap);
      if (item.value === "save") {
        const dot = document.createElement("span");
        dot.className = "dirty-dot hidden";
        dot.setAttribute("aria-hidden", "true");
        btn.appendChild(dot);
      }
      if (item.value === "export" || item.value === "saveas") {
        const caret = document.createElement("span");
        caret.className = "tb-caret";
        caret.setAttribute("aria-hidden", "true");
        caret.innerHTML = '<svg viewBox="0 0 24 24" width="10" height="10" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>';
        btn.appendChild(caret);
        if (item.value === "saveas") btn.classList.add("has-caret");
      }
      toolbar.appendChild(btn);
    });
    // 分栏 / 原文按钮的按下态由全局模式变量决定，重渲会丢掉 button 上的 active：
    // 打开文件、另存为、切标签都会重渲工具栏，不在这里补一次就会出现
    // 「画布已经是分栏，按钮却没按下」的错位。
    setSourceBtnActive();
    updateNavButtons();
    refreshDirtyMark();   // 重渲后恢复「保存」按钮角标的显隐状态
  }

  /* 自定义弹窗：Word 式双列表（左=当前显示的选项，右=可用命令）。
   * 编辑器工具栏与 PDF 工具栏共用同一套面板，通过 tbCtx 上下文适配：
   * { items, getConfig, commit(order, hidden), isFlexible(item) } */
  const toolbarSettingsModal = document.getElementById("toolbar-settings");
  const toolbarSettingsBtn = document.getElementById("toolbar-settings-btn");
  const tbWordPanel = document.getElementById("tb-word");
  const tbAvailList = document.getElementById("tb-avail-list");   /* 右列：可用命令 */
  const tbCurList = document.getElementById("tb-current-list");   /* 左列：当前显示 */
  let tbAvailSel = null;  /* 右列表选中的命令 token */
  let tbCurSelIdx = -1;   /* 左列表选中的序号（在可见序列中的位置） */
  let tbCtx = null;       /* 当前设置的上下文，打开弹窗时设置 */

  /** 编辑器工具栏上下文 */
  const editorTbCtx = {
    items: TOOLBAR_ITEMS,
    getConfig: getToolbarConfig,
    commit: function (order, hidden) {
      appConfig.toolbar = { order: order, hidden: hidden };
      renderToolbar();
      saveConfig({ toolbar: appConfig.toolbar });
    },
    isFlexible: isFlexibleItem,
  };

  /** 可自由增删/排序的项（keep 核心控件与缩放标签固定，不进双列表；reorder 项可重排但保留 keep 特性） */
  function isFlexibleItem(item) {
    return !!(item && (item.reorder || (!item.keep && item.kind !== "zoomlabel")));
  }

  /** 绑定对：归一后始终保持相邻、一起移动（如 分栏/原文 在分屏场景下成对出现） */
  const BOUND_PAIRS = [["split", "source"]];
  function normalizeBound(order) {
    BOUND_PAIRS.forEach(function (pair) {
      const ia = order.indexOf(pair[0]);
      const ib = order.indexOf(pair[1]);
      if (ia < 0 || ib < 0) return;          // 任一方缺失（理论上 keep 不可删，保险）
      if (Math.abs(ia - ib) <= 1) return;     // 已相邻
      order.splice(ib, 1);                    // 把后一方挪到前一方紧邻之后，保持相对先后
      const na = order.indexOf(pair[0]);
      order.splice(na + 1, 0, pair[1]);
    });
    return order;
  }

  /** 左列表数据：完整 order 中"当前显示"的可排序项（含分隔符；隐藏项不显示） */
  function tbFlexTokens(ctx) {
    const cfg = ctx.getConfig();
    return cfg.order.filter(function (tok) {
      if (tok === "__divider__") return true;
      return ctx.isFlexible(ctx.items[tok]) && !cfg.hidden[tok];
    });
  }

  /** 可见序列第 fi 项在完整 order 中的下标 */
  function tbOrderIndexAt(ctx, cfg, fi) {
    let n = 0;
    for (let i = 0; i < cfg.order.length; i++) {
      const tok = cfg.order[i];
      const vis = tok === "__divider__" || (ctx.isFlexible(ctx.items[tok]) && !cfg.hidden[tok]);
      if (vis) { if (n === fi) return i; n++; }
    }
    return -1;
  }

  /** 把左列表新顺序回填完整 order：keep/缩放标签/隐藏项槽位原位保留，可排序槽位按新顺序填充 */
  function tbCommitFlex(ctx, flex) {
    const cfg = ctx.getConfig();
    let i = 0;
    const newOrder = [];
    cfg.order.forEach(function (tok) {
      const it = ctx.items[tok];
      const vis = tok === "__divider__" || (it && ctx.isFlexible(it) && !cfg.hidden[tok]);
      if (vis) {
        if (i < flex.length) newOrder.push(flex[i++]);
        return;                       /* 删除后多余的旧槽位丢弃 */
      }
      if (it) newOrder.push(tok);     /* keep / 缩放标签 / 隐藏项原位保留；未知 token 顺手清理 */
    });
    while (i < flex.length) newOrder.push(flex[i++]);
    normalizeBound(newOrder);   // 保持 分栏/原文 等绑定对始终相邻
    ctx.commit(newOrder, cfg.hidden);
    tbRenderPanel(ctx);
  }

  function openToolbarSettings() {
    if (!tbCurList) return;
    tbCtx = editorTbCtx;
    tbAvailSel = null;
    tbCurSelIdx = -1;
    if (toolbarSettingsModal) {
      toolbarSettingsModal.classList.add("wide");   /* Word 式双列表需要更宽的弹窗 */
      openModal(toolbarSettingsModal);
    }
    tbRenderPanel(tbCtx);
    /* 打开即刷新文件关联勾选状态，不必切到「文件关联」Tab */
    refreshAssocChecks();
  }

  /** 双列表行通用渲染：图标 + 名称（分隔符为特殊行；分组名带下拉标记） */
  function tbRowFor(tok, items) {
    const row = document.createElement("div");
    row.className = "tb-word-row";
    row.setAttribute("role", "option");
    if (tok === "__divider__") {
      row.classList.add("tb-word-divider-row");
      row.textContent = "—— 分隔符 ——";
      return row;
    }
    const it = items[tok];
    if (it.svg) {
      const ic = document.createElement("span");
      ic.className = "tb-word-ico";
      ic.innerHTML = it.svg;
      row.appendChild(ic);
    }
    const nm = document.createElement("span");
    nm.className = "tb-word-name";
    nm.textContent = it.name + (it.kind === "group" ? " ▾" : "");
    row.appendChild(nm);
    /* 仅 HTML 可用的命令：行内直接标出，替代底部整段说明 */
    if (it.htmlOnly) {
      const tag = document.createElement("span");
      tag.className = "tb-word-tag";
      tag.textContent = "仅 HTML";
      row.appendChild(tag);
    }
    return row;
  }

  function tbRenderPanel(ctx) {
    if (!tbAvailList || !tbCurList) return;
    const flex = tbFlexTokens(ctx);

    /* 左列表：当前显示的选项（按顺序） */
    tbCurList.replaceChildren();
    if (tbCurSelIdx >= flex.length) tbCurSelIdx = flex.length - 1;
    const mdDoc = isMarkdownDoc();
    flex.forEach(function (tok, fi) {
      const row = tbRowFor(tok, ctx.items);
      /* Markdown 文档下这些命令不会出现在工具栏，弱化显示避免"已配置=可见"的误解 */
      if (mdDoc && ctx.items[tok] && ctx.items[tok].htmlOnly) row.classList.add("tb-word-dim");
      if (fi === tbCurSelIdx) row.classList.add("selected");
      row.addEventListener("click", function () {
        tbCurSelIdx = fi;
        tbRenderPanel(ctx);
      });
      row.addEventListener("dblclick", function () { tbCurSelIdx = fi; tbRemoveSelected(ctx); });
      tbCurList.appendChild(row);
    });

    /* 右列表：可用命令 = 尚未显示的可排序命令 + 分隔符 */
    const shown = {};
    flex.forEach(function (t) { if (t !== "__divider__") shown[t] = true; });
    const avail = Object.keys(ctx.items).filter(function (tok) {
      return ctx.isFlexible(ctx.items[tok]) && !shown[tok];
    });
    avail.push("__divider__");
    if (tbAvailSel !== null && avail.indexOf(tbAvailSel) < 0) tbAvailSel = null;

    tbAvailList.replaceChildren();
    avail.forEach(function (tok) {
      const row = tbRowFor(tok, ctx.items);
      if (mdDoc && ctx.items[tok] && ctx.items[tok].htmlOnly) row.classList.add("tb-word-dim");
      if (tbAvailSel === tok) row.classList.add("selected");
      row.addEventListener("click", function () {
        tbAvailSel = tok;
        tbRenderPanel(ctx);
      });
      row.addEventListener("dblclick", function () { tbAvailSel = tok; tbAddSelected(ctx); });
      tbAvailList.appendChild(row);
    });

    updateWordButtons(flex);
  }

  function updateWordButtons(flex) {
    const add = document.getElementById("tb-add-btn");
    const remove = document.getElementById("tb-remove-btn");
    const up = document.getElementById("tb-up-btn");
    const down = document.getElementById("tb-down-btn");
    const selTok = tbCurSelIdx >= 0 ? flex[tbCurSelIdx] : null;
    const selIt = selTok ? tbCtx.items[selTok] : null;
    if (add) add.disabled = tbAvailSel === null;
    if (remove) remove.disabled = tbCurSelIdx < 0 || (selIt && selIt.keep);  // keep 核心按钮不可隐藏
    if (up) up.disabled = tbCurSelIdx <= 0;
    if (down) down.disabled = tbCurSelIdx < 0 || tbCurSelIdx >= flex.length - 1;
  }

  /* 添加：右列表选中项插入到左列表选中项之后（无选中则追加到末尾） */
  function tbAddSelected(ctx) {
    if (tbAvailSel === null) return;
    const cfg = ctx.getConfig();
    const order = cfg.order.slice();
    const tok = tbAvailSel;
    let insertAt = order.length;
    if (tbCurSelIdx >= 0) {
      const oi = tbOrderIndexAt(ctx, cfg, tbCurSelIdx);
      if (oi >= 0) insertAt = oi + 1;
    }
    if (tok !== "__divider__" && order.includes(tok)) {
      order.splice(order.indexOf(tok), 1);  /* 之前被删除过：先挪出旧位再插入 */
    }
    order.splice(Math.min(insertAt, order.length), 0, tok);
    if (tok !== "__divider__") delete cfg.hidden[tok];
    ctx.commit(order, cfg.hidden);
    tbRenderPanel(ctx);
  }

  /* 删除：左列表选中项从显示中移除（命令隐藏并保留位置可再加回，分隔符直接删掉） */
  function tbRemoveSelected(ctx) {
    if (tbCurSelIdx < 0) return;
    const cfg = ctx.getConfig();
    const order = cfg.order.slice();
    const oi = tbOrderIndexAt(ctx, cfg, tbCurSelIdx);
    if (oi < 0) return;
    const tok = order[oi];
    const it = ctx.items[tok];
    if (it && it.keep) { showToast("核心按钮（缩放 / 分栏 / 原文 / 大纲 / 换行）不可隐藏"); return; }
    if (tok === "__divider__") order.splice(oi, 1);
    else cfg.hidden[tok] = true;
    tbCurSelIdx = Math.min(tbCurSelIdx, tbFlexTokens(ctx).length - 1);
    ctx.commit(order, cfg.hidden);
    tbRenderPanel(ctx);
  }

  /* 上移/下移：在可见序列内交换后回填完整 order（分隔符、隐藏项均参与排序） */
  function tbMoveSelected(ctx, dir) {
    if (tbCurSelIdx < 0) return;
    const flex = tbFlexTokens(ctx);
    const j = tbCurSelIdx + dir;
    if (j < 0 || j >= flex.length) return;
    const movedTok = flex[tbCurSelIdx];
    const t = flex[tbCurSelIdx];
    flex[tbCurSelIdx] = flex[j];
    flex[j] = t;
    tbCurSelIdx = j;
    tbCommitFlex(ctx, flex);
    // 绑定归一后下标可能偏移，依据 token 重新定位选中项
    const nf = tbFlexTokens(ctx);
    tbCurSelIdx = nf.indexOf(movedTok);
  }

  if (tbWordPanel) {
    const add = document.getElementById("tb-add-btn");
    const remove = document.getElementById("tb-remove-btn");
    const up = document.getElementById("tb-up-btn");
    const down = document.getElementById("tb-down-btn");
    if (add) add.addEventListener("click", function () { if (tbCtx) tbAddSelected(tbCtx); });
    if (remove) remove.addEventListener("click", function () { if (tbCtx) tbRemoveSelected(tbCtx); });
    if (up) up.addEventListener("click", function () { if (tbCtx) tbMoveSelected(tbCtx, -1); });
    if (down) down.addEventListener("click", function () { if (tbCtx) tbMoveSelected(tbCtx, 1); });
  }

  /* PDF 打开时，「设置」同样用 Word 式双列表，只是上下文换成 PDF 工具栏 */
  function pdfCustomizeActive() {
    return !!(window.__pdfActive && window.PDFApp && window.PDFApp.getToolbarCtx);
  }
  // 设置弹窗 Tab 切换（工具栏 / 文件关联 / 其他）
  const backupOnCloseCb = document.getElementById("backup-on-close");
  function syncBackupSettingUI() {
    if (backupOnCloseCb) backupOnCloseCb.checked = getConfig().backupOnClose !== false;
    const resumeCb = document.getElementById("resume-open-tabs");
    if (resumeCb) resumeCb.checked = getConfig().resumeTabs !== false;
  }
  if (backupOnCloseCb) backupOnCloseCb.addEventListener("change", function () {
    saveConfig({ backupOnClose: backupOnCloseCb.checked });
  });
  (function bindResumeTabs() {
    const resumeCb = document.getElementById("resume-open-tabs");
    if (!resumeCb) return;
    resumeCb.addEventListener("change", function () {
      saveConfig({ resumeTabs: resumeCb.checked });
    });
  })();

  /* ---------- 设置 → 编辑器：排版（字号 / 行高 / 段距 / 字体 / Tab） ----------
     控件全部用下拉：取值离散、可键盘操作、与 zpad 的「点一下选一个」一致，
     比数字步进器少一层焦点管理，也不怕用户输入非法值。 */
  function fillSelect(id, items, value) {
    const el = document.getElementById(id);
    if (!el) return;
    el.textContent = "";
    items.forEach(function (it) {
      const o = document.createElement("option");
      o.value = String(it.v);
      o.textContent = it.t;
      el.appendChild(o);
    });
    el.value = String(value);
  }

  function numRange(min, max, step, suffix, digits) {
    const out = [];
    for (let v = min; v <= max + 1e-6; v += step) {
      const n = Math.round(v * 10) / 10;
      out.push({ v: n, t: (digits ? n.toFixed(digits) : String(n)) + (suffix || "") });
    }
    return out;
  }

  let typesetBuilt = false;
  function buildTypesetSelects() {
    if (typesetBuilt) return;
    typesetBuilt = true;
    fillSelect("sel-editor-font", FONT_CHOICES.body.map(function (f) { return { v: f.id, t: f.label }; }), "");
    fillSelect("sel-source-font", FONT_CHOICES.source.map(function (f) { return { v: f.id, t: f.label }; }), "");
    fillSelect("sel-editor-size", numRange(12, 24, 1, " px"), 16);
    fillSelect("sel-source-size", numRange(10, 20, 1, " px"), 14);
    fillSelect("sel-editor-lh", numRange(1.2, 2.2, 0.1, "", 1), 1.7);
    fillSelect("sel-source-lh", numRange(1.2, 2.2, 0.1, "", 1), 1.6);
    fillSelect("sel-para-spacing", numRange(0.2, 1.2, 0.1, " 字", 1), 0.6);
    fillSelect("sel-tab-size", [{ v: 2, t: "2 空格" }, { v: 4, t: "4 空格" }, { v: 8, t: "8 空格" }], 4);
  }

  /** 排版改动后统一收口：存配置 → 写变量 → 重算行号与渲染侧块位置 */
  function afterTypesetChange(patch) {
    saveConfig(patch);
    applyTypography();
    if (typeof updateLineGutter === "function") updateLineGutter();
    if (typeof scheduleEditorGutter === "function") scheduleEditorGutter(true);
  }

  function syncTypesetUI() {
    buildTypesetSelects();
    const c = getConfig();
    fillSelect("sel-editor-font", FONT_CHOICES.body.map(function (f) { return { v: f.id, t: f.label }; }), c.editorFontFamily || "");
    fillSelect("sel-source-font", FONT_CHOICES.source.map(function (f) { return { v: f.id, t: f.label }; }), c.sourceFontFamily || "");
    const setVal = function (id, v) {
      const el = document.getElementById(id);
      if (el) el.value = String(v);
    };
    setVal("sel-editor-size", clampNum(c.editorFontSize, 12, 24, 16));
    setVal("sel-source-size", clampNum(c.sourceFontSize, 10, 20, 14));
    setVal("sel-editor-lh", clampNum(c.editorLineHeight, 1.2, 2.2, 1.7));
    setVal("sel-source-lh", clampNum(c.sourceLineHeight, 1.2, 2.2, 1.6));
    setVal("sel-para-spacing", clampNum(c.paraSpacing, 0.2, 1.2, 0.6));
    setVal("sel-tab-size", [2, 4, 8].indexOf(parseInt(c.tabSize, 10)) >= 0 ? parseInt(c.tabSize, 10) : 4);
    const ut = document.getElementById("use-tabs");
    if (ut) ut.checked = !!c.useTabs;
    // 文件页
    const ne = document.getElementById("sel-new-encoding");
    if (ne) ne.value = c.defaultEncoding || "";
    const neol = document.getElementById("sel-new-eol");
    if (neol) neol.value = c.newFileEol || "system";
    const om = document.getElementById("sel-open-mode");
    if (om) om.value = c.openInExisting === false ? "window" : "tab";
  }

  (function bindTypeset() {
    const map = [
      ["sel-editor-font", "editorFontFamily", "str"],
      ["sel-source-font", "sourceFontFamily", "str"],
      ["sel-editor-size", "editorFontSize", "num"],
      ["sel-source-size", "sourceFontSize", "num"],
      ["sel-editor-lh", "editorLineHeight", "num"],
      ["sel-source-lh", "sourceLineHeight", "num"],
      ["sel-para-spacing", "paraSpacing", "num"],
      ["sel-tab-size", "tabSize", "num"],
    ];
    map.forEach(function (m) {
      const el = document.getElementById(m[0]);
      if (!el) return;
      el.addEventListener("change", function () {
        const patch = {};
        patch[m[1]] = m[2] === "num" ? parseFloat(el.value) : el.value;
        afterTypesetChange(patch);
      });
    });
    const ut = document.getElementById("use-tabs");
    if (ut) ut.addEventListener("change", function () { afterTypesetChange({ useTabs: ut.checked }); });
    const ne = document.getElementById("sel-new-encoding");
    if (ne) ne.addEventListener("change", function () { saveConfig({ defaultEncoding: ne.value }); });
    const neol = document.getElementById("sel-new-eol");
    if (neol) neol.addEventListener("change", function () { saveConfig({ newFileEol: neol.value }); });
    // 双击关联文件落在哪里：写入配置后由 Rust 启动阶段读取（下次双击即生效）
    const om = document.getElementById("sel-open-mode");
    if (om) om.addEventListener("change", function () {
      saveConfig({ openInExisting: om.value === "tab" });
    });
    const reset = document.getElementById("typeset-reset");
    if (reset) reset.addEventListener("click", function () {
      afterTypesetChange({
        editorFontSize: DEFAULT_CONFIG.editorFontSize,
        sourceFontSize: DEFAULT_CONFIG.sourceFontSize,
        editorLineHeight: DEFAULT_CONFIG.editorLineHeight,
        sourceLineHeight: DEFAULT_CONFIG.sourceLineHeight,
        paraSpacing: DEFAULT_CONFIG.paraSpacing,
        tabSize: DEFAULT_CONFIG.tabSize,
        useTabs: DEFAULT_CONFIG.useTabs,
      });
      syncTypesetUI();
      showToast("排版已恢复默认");
    });
    buildTypesetSelects();
    syncTypesetUI();
  })();

  /* 关于页：版本号走 Rust（CARGO_PKG_VERSION），链接交系统默认浏览器打开。
     没有 Tauri 能力（harness / 纯浏览器）时把链接复制到剪贴板兜底。 */
  let aboutLoaded = false;
  let aboutVersion = "";
  async function loadAboutInfo() {
    if (aboutLoaded) return;
    aboutLoaded = true;
    try {
      if (TAURI) {
        const v = await tauriInvoke("get_app_version");
        if (v) {
          aboutVersion = String(v);
          const el = document.getElementById("about-version");
          if (el) el.textContent = "v" + v;
        }
      }
    } catch (e) { /* 拿不到版本不影响其他信息展示 */ }
  }

  /* 升级检测：手动查 GitHub 最新 Release，比较版本号；有新版本时按钮改为前往下载。
     只在用户点击时联网（应用本身不主动联网）。 */
  let aboutUpdateUrl = "";
  function compareSemver(a, b) {
    const pa = String(a || "").replace(/^v/i, "").split(/[^0-9]+/).filter(Boolean).map(Number);
    const pb = String(b || "").replace(/^v/i, "").split(/[^0-9]+/).filter(Boolean).map(Number);
    const n = Math.max(pa.length, pb.length, 3);
    for (let i = 0; i < n; i++) {
      const x = pa[i] || 0, y = pb[i] || 0;
      if (x !== y) return x > y ? 1 : -1;
    }
    return 0;
  }
  async function checkAppUpdate() {
    const btn = document.getElementById("about-check-update");
    const desc = document.getElementById("about-update-status");
    if (!btn) return;
    if (aboutUpdateUrl) {
      try {
        if (TAURI) { await tauriInvoke("open_external_url", { url: aboutUpdateUrl }); return; }
      } catch (e) { /* 落到复制 */ }
      try { await navigator.clipboard.writeText(aboutUpdateUrl); showToast("链接已复制：" + aboutUpdateUrl); }
      catch (e) { showToast(aboutUpdateUrl); }
      return;
    }
    if (btn.disabled) return;
    btn.disabled = true;
    btn.textContent = "检查中…";
    if (desc) desc.textContent = "正在查询 GitHub…";
    let ctrl = null, timer = null;
    try {
      if (typeof AbortController === "function") {
        ctrl = new AbortController();
        timer = setTimeout(function () { try { ctrl.abort(); } catch (e) {} }, 12000);
      }
      const resp = await fetch("https://api.github.com/repos/highwindmx/mojian/releases/latest", {
        headers: { "Accept": "application/vnd.github+json" },
        cache: "no-store",
        signal: ctrl ? ctrl.signal : undefined
      });
      if (!resp.ok) throw new Error("HTTP " + resp.status);
      const data = await resp.json();
      const latestTag = String(data && data.tag_name || "").replace(/^v/i, "");
      if (!latestTag) throw new Error("未获取到版本号");
      if (!aboutVersion) {
        try { if (TAURI) aboutVersion = String(await tauriInvoke("get_app_version") || ""); } catch (e) {}
      }
      const isNewer = aboutVersion ? compareSemver(latestTag, aboutVersion) > 0 : true;
      if (isNewer) {
        aboutUpdateUrl = data.html_url || "https://github.com/highwindmx/mojian/releases/latest";
        if (desc) desc.textContent = "发现新版本 v" + latestTag;
        btn.textContent = "前往下载 ↗";
        showToast("发现新版本 v" + latestTag);
      } else {
        if (desc) desc.textContent = "已是最新版本 v" + aboutVersion;
        btn.textContent = "重新检查";
        showToast("已是最新版本");
      }
    } catch (err) {
      if (desc) desc.textContent = "检查失败，请稍后重试。";
      btn.textContent = "重试";
      showToast("升级检测失败：" + (err && err.message || err), true);
    } finally {
      if (timer) clearTimeout(timer);
      btn.disabled = false;
    }
  }
  const aboutUpdateBtn = document.getElementById("about-check-update");
  if (aboutUpdateBtn) aboutUpdateBtn.addEventListener("click", checkAppUpdate);
  document.querySelectorAll("#tb-panel-about [data-url]").forEach(function (btn) {
    btn.addEventListener("click", async function () {
      const url = btn.dataset.url;
      try {
        if (TAURI) { await tauriInvoke("open_external_url", { url: url }); return; }
      } catch (e) { /* 落到复制 */ }
      try {
        await navigator.clipboard.writeText(url);
        showToast("链接已复制：" + url);
      } catch (e) {
        showToast(url);
      }
    });
  });

  function showTbTab(name) {
    const tabBtn = document.querySelector('#tb-tabs .tb-tab[data-tab="' + name + '"]');
    if (tabBtn && tabBtn.classList.contains("hidden")) name = "file"; // EPUB 模式无工具栏 Tab
    document.querySelectorAll("#tb-tabs .tb-tab").forEach(function (t) {
      t.classList.toggle("active", t.dataset.tab === name);
    });
    const panels = {
      toolbar: document.getElementById("tb-panel-toolbar"),
      editor: document.getElementById("tb-panel-editor"),
      file: document.getElementById("tb-panel-file"),
      other: document.getElementById("tb-panel-other"),
      about: document.getElementById("tb-panel-about"),
    };
    Object.keys(panels).forEach(function (k) {
      if (panels[k]) panels[k].classList.toggle("hidden", k !== name);
    });
    // 仅在切到「文件」时才查询注册表状态，避免打开弹窗时被 4 次 reg query 拖慢
    if (name === "file") refreshAssocChecks();
    if (name === "editor") syncTypesetUI();
    if (name === "other") syncBackupSettingUI();
    if (name === "about") loadAboutInfo();
  }
  document.querySelectorAll("#tb-tabs .tb-tab").forEach(function (t) {
    t.addEventListener("click", function () { showTbTab(t.dataset.tab); });
  });
  // 设置弹窗布局三态：editor=三 Tab + 双列表 + md 说明；pdf=三 Tab + 双列表（无 md 说明）；
  // assoc-only=EPUB 只读模式——隐藏工具栏 Tab，保留「文件关联 / 其他」
  function setTbTabsVisible(mode) {
    const tabsEl = document.getElementById("tb-tabs");
    const tbTab = tabsEl && tabsEl.querySelector('.tb-tab[data-tab="toolbar"]');
    const tbPanel = document.getElementById("tb-panel-toolbar");
    const assocOnly = mode === "assoc-only";
    if (tabsEl) tabsEl.classList.remove("hidden");
    if (tbTab) tbTab.classList.toggle("hidden", assocOnly);
    if (tbPanel) tbPanel.classList.toggle("hidden", assocOnly);
    if (tbWordPanel) tbWordPanel.classList.toggle("hidden", assocOnly);
    if (toolbarSettingsModal) toolbarSettingsModal.classList.add("wide");
  }

  if (toolbarSettingsBtn) toolbarSettingsBtn.addEventListener("click", function () {
    const title = toolbarSettingsModal && toolbarSettingsModal.querySelector("h3");
    if (title) title.textContent = "设置";
    // EPUB 只读模式：隐藏工具栏 Tab，直接落在「文件」页（文件关联在其中）
    if (window.__epubActive) {
      tbCtx = null;                          // 双列表已隐藏，防误触
      setTbTabsVisible("assoc-only");
      if (toolbarSettingsModal) openModal(toolbarSettingsModal);
      showTbTab("file");
      refreshAssocChecks();
      return;
    }
    if (pdfCustomizeActive()) {
      // PDF 模式：同一套 Word 双列表，上下文换成 PDF 工具栏；Tab 栏保留（含「编辑器 / 文件 / 其他」）
      tbCtx = window.PDFApp.getToolbarCtx();
      tbAvailSel = null;
      tbCurSelIdx = -1;
      setTbTabsVisible("pdf");
      if (toolbarSettingsModal) openModal(toolbarSettingsModal);
      tbRenderPanel(tbCtx);
      showTbTab("toolbar");
      return;
    }
    setTbTabsVisible("editor");
    openToolbarSettings();
    showTbTab("toolbar");                    // 编辑器模式：默认停在「工具栏」Tab
  });
  if (toolbarSettingsModal) {
    const reset = document.getElementById("toolbar-reset");
    if (reset) reset.addEventListener("click", function () {
      tbAvailSel = null;
      tbCurSelIdx = -1;
      if (pdfCustomizeActive() && window.PDFApp.resetToolbar) {
        window.PDFApp.resetToolbar();        // 还原 PDF 配置并重渲工具栏
        if (tbCtx) tbRenderPanel(tbCtx);     // 双列表刷新到默认状态
        return;
      }
      appConfig.toolbar = null;
      renderToolbar();
      saveConfig({ toolbar: null });
      tbRenderPanel(editorTbCtx);
    });
  }

  // 文件类型关联（分色图标）：按勾选状态注册/解除，写入 HKEY_CURRENT_USER（无需管理员）
  const regAssocBtn = document.getElementById("register-assoc-btn");
  const regAssocMsg = document.getElementById("register-assoc-msg");
  function getAssocChecks() {
    return Array.from(document.querySelectorAll("#toolbar-settings .tb-assoc-check input"))
      .filter(function (cb) { return cb.checked; })
      .map(function (cb) { return cb.dataset.assoc; });
  }
  async function refreshAssocChecks() {
    const loading = document.getElementById("register-assoc-loading");
    const checks = document.querySelector("#tb-panel-file .tb-assoc-checks");
    if (loading) loading.classList.remove("hidden");
    if (checks) checks.classList.add("loading");
    try {
      const state = await tauriInvoke("get_file_association_state");
      const set = new Set(Array.isArray(state) ? state : []);
      document.querySelectorAll("#toolbar-settings .tb-assoc-check input").forEach(function (cb) {
        cb.checked = set.has(cb.dataset.assoc);
      });
    } catch (e) { /* 非 Windows 或查询失败：保留默认（全勾选） */ }
    finally {
      if (loading) loading.classList.add("hidden");
      if (checks) checks.classList.remove("loading");
    }
  }
  if (regAssocBtn) {
    regAssocBtn.addEventListener("click", async function () {
      regAssocBtn.disabled = true;
      if (regAssocMsg) { regAssocMsg.textContent = "正在应用…"; regAssocMsg.className = "tb-assoc-msg"; }
      try {
        const res = await tauriInvoke("register_file_associations", { types: getAssocChecks() });
        if (regAssocMsg) { regAssocMsg.textContent = res; regAssocMsg.classList.add("ok"); }
      } catch (e) {
        if (regAssocMsg) {
          regAssocMsg.textContent = "操作失败：" + (e && e.message ? e.message : (e || "未知错误"));
          regAssocMsg.classList.add("err");
        }
      } finally {
        regAssocBtn.disabled = false;
        refreshAssocChecks();
      }
    });
  }

  /* ---------- PDF / EPUB 书签与阅读位置（按路径存 appConfig，独立于 resumeTabs） ---------- */
  function viewerMap(key) {
    const m = appConfig[key];
    if (m && typeof m === "object" && !Array.isArray(m)) return m;
    const fresh = {};
    appConfig[key] = fresh;
    return fresh;
  }
  function getViewerBookmarks(path) {
    const list = viewerMap("viewerBookmarks")[path];
    return Array.isArray(list) ? list.slice() : [];
  }
  function saveViewerBookmarks(path, list) {
    if (!path) return Promise.resolve();
    const m = viewerMap("viewerBookmarks");
    if (!list || !list.length) delete m[path];
    else m[path] = list;
    return saveConfig({ viewerBookmarks: m });
  }
  function getViewerPosition(path) {
    if (!path) return null;
    const pos = viewerMap("viewerPositions")[path];
    return (pos && typeof pos === "object") ? pos : null;
  }
  let viewerPosTimer = null;
  let viewerPosPending = null;
  function flushViewerPosition() {
    if (viewerPosTimer) { clearTimeout(viewerPosTimer); viewerPosTimer = null; }
    if (!viewerPosPending) return Promise.resolve();
    const item = viewerPosPending;
    viewerPosPending = null;
    const m = viewerMap("viewerPositions");
    m[item.path] = item.pos;
    return saveConfig({ viewerPositions: m });
  }
  function saveViewerPosition(path, pos, immediate) {
    if (!path || !pos) return Promise.resolve();
    viewerPosPending = { path: path, pos: pos };
    if (viewerPosTimer) { clearTimeout(viewerPosTimer); viewerPosTimer = null; }
    if (immediate) return flushViewerPosition();
    viewerPosTimer = setTimeout(flushViewerPosition, 250);
    return Promise.resolve();
  }
  function saveActiveViewerPosition(immediate) {
    if (window.__pdfActive && window.PDFApp && window.PDFApp.getPosition) {
      const pos = window.PDFApp.getPosition();
      if (pos) return saveViewerPosition(pos.path || window.__pdfPath, pos, immediate);
    }
    if (window.__epubActive && typeof epubGetPosition === "function") {
      const pos = epubGetPosition();
      if (pos) return saveViewerPosition(epubPath, pos, immediate);
    }
    return flushViewerPosition();
  }

  /* 配置桥：供 pdf.js 读写同一份 mojian.config.json（避免两边各写一份互相覆盖） */
  window.MojianConfig = {
    get: function () { return appConfig; },
    save: function (patch) { return saveConfig(patch); },
    getViewerBookmarks: getViewerBookmarks,
    saveViewerBookmarks: saveViewerBookmarks,
    getViewerPosition: getViewerPosition,
    saveViewerPosition: saveViewerPosition,
  };

  async function loadConfig() {
    try {
      const raw = await tauriInvoke("read_config");
      const parsed = JSON.parse(raw || "{}");
      appConfig = Object.assign({}, DEFAULT_CONFIG, parsed);
    } catch (e) {
      appConfig = Object.assign({}, DEFAULT_CONFIG);
    }
  }

  /* 串行写盘：位置记忆高频触发时，后一次必须带上前一次的完整配置快照，
   * 否则并发 write_config 会按完成顺序互相覆盖。 */
  let configSaveChain = Promise.resolve();
  async function saveConfig(patch) {
    if (patch) Object.assign(appConfig, patch);
    const content = JSON.stringify(appConfig, null, 2);
    configSaveChain = configSaveChain.then(function () {
      return tauriInvoke("write_config", { content: content });
    }).catch(function (e) {
      console.warn("写入配置失败：", e);
    });
    return configSaveChain;
  }

  function getConfig() { return appConfig; }
  /** 关闭确认框选「不保存」时是否写临时副本（设置 → 其他；默认开，旧配置兼容） */
  function backupOnCloseEnabled() { return getConfig().backupOnClose !== false; }

  /** 宿主平台：windows / macos / linux。启动时问一次 Rust，之后用缓存。
   *  浏览器（harness）里拿不到时按 navigator.platform 粗判，最后兜底 lf。 */
  let hostPlatform = "";
  async function loadHostPlatform() {
    if (hostPlatform) return hostPlatform;
    try {
      if (TAURI) hostPlatform = await tauriInvoke("get_platform");
    } catch (e) { /* 落到下面的兜底判断 */ }
    if (!hostPlatform) {
      const p = (navigator.platform || "") + " " + (navigator.userAgent || "");
      hostPlatform = /Win/i.test(p) ? "windows" : (/Mac/i.test(p) ? "macos" : "linux");
    }
    return hostPlatform;
  }

  /** 新建文件该用的行尾：设置里选「跟随系统」时 Windows 用 CRLF，其余 LF。
   *  只对「没有原文件」的场景生效——打开已有文件始终按文件自身行尾保真写回。 */
  function newFileLineEnding() {
    const c = getConfig();
    const pick = c.newFileEol || "system";
    if (pick === "lf" || pick === "crlf" || pick === "cr") return pick;
    // 平台还没问到（极早期新建）时同步粗判一次，避免先写成 LF 再改
    if (!hostPlatform) {
      const p = (navigator.platform || "") + " " + (navigator.userAgent || "");
      hostPlatform = /Win/i.test(p) ? "windows" : (/Mac/i.test(p) ? "macos" : "linux");
    }
    return hostPlatform === "windows" ? "crlf" : "lf";
  }

  /* =====================================================================
   * 常量与全局状态
   * ===================================================================== */
  const STORAGE_KEY = "htmlEditorDraft";
  const MAX_HISTORY = 100;        // 历史栈最大深度（常规场景）
  const COALESCE_MS = 600;        // 连续输入的合并时间窗口
  const SNAPSHOT_SIZE_WARN = 2 * 1024 * 1024; // 单步快照阈值(2MB)，超此为"大快照"
  const LARGE_MODE_KEEP = 15;     // 大快照场景保留的历史步数，防止内存暴涨

  const editor = document.getElementById("editor");
  const editorGutter = document.getElementById("editor-gutter");

  /** 源码栏是否持有焦点：CM6 模式下焦点落在 .cm-content 内，原生模式下在 textarea 自身 */
  function isSourceFocused() {
    if (document.activeElement === sourceView) return true;
    if (!window.__CM6_ACTIVE__) return false;
    const host = document.getElementById("cm6-host");
    return !!(host && document.activeElement && host.contains(document.activeElement));
  }
  const toolbar = document.getElementById("toolbar");
  const sourceView = document.getElementById("source-view");
  const lineGutter = document.getElementById("line-gutter");
  const sourceHl = document.getElementById("source-hl");
  const sourceHlCode = sourceHl ? sourceHl.querySelector("code") : null;
  const editorWrap = document.getElementById("editor-wrap");
  const mdOutline = document.getElementById("md-outline");
  const mdOutlineList = document.getElementById("md-outline-list");
  const mdOutlineClose = document.getElementById("md-outline-close");
  const folderBtn = document.getElementById("open-folder");
  const filePathEl = document.getElementById("file-path");
  const workdirToggleBtn = document.getElementById("workdir-toggle");
  const workdirSidebar = document.getElementById("workdir-sidebar");
  const workdirList = document.getElementById("workdir-list");
  const workdirPathEl = document.getElementById("workdir-path");
  const workdirEmpty = document.getElementById("workdir-empty");
  const workdirUpBtn = document.getElementById("workdir-up");
  const compareDialog = document.getElementById("compare-dialog");
  const compareBody = document.getElementById("compare-body");
  const compareStat = document.getElementById("compare-stat");

  /** 历史栈：每个快照为 { html, caret }，caret 为字符偏移量 */
  let history = [];
  let historyIndex = -1;
  /** 上一次提交历史的时间戳 */
  let lastChangeTs = 0;
  /** 上一次变更是否来自格式化命令（命令需作为独立检查点） */
  let lastWasCommand = true;
  /** 抑制由 execCommand 触发的 input 事件，避免重复记录 */
  let suppressInput = false;
  /** 当前保存的选区（用于对话框场景） */
  let savedRange = null;
  /** 自动保存定时器 */
  let saveTimer = null;
  /**
   * 当前打开的文件：{ path, kind, encoding, bom, lineEnding, readOnly }
   * kind ∈ "html" | "markdown" | "json" | "svg" | "pdf" | "epub" | "text"。
   * encoding/bom/lineEnding 是打开时从文件读出的格式元数据，保存时原样回传以保真写回；
   * readOnly 为历史保留字段：文本类文件一律可编辑（未知后缀也经过二进制嗅探保护），该值恒为 false；
   * EPUB 等视图走独立只读逻辑，不依赖此字段。
   * 为 null 时表示空白草稿（保存走"另存为"）。
   */
  let currentFile = null;
  /* 关闭保护：savedSignature = 最近一次"打开/保存"时内容的签名（与 contentSignature 同表示），
   * 关窗前对比二者判断是否有未保存修改；closeBypass 供"直接关闭"跳过守卫 */
  let savedSignature = "";
  let closeBypass = false;
  /* 文档标题（窗口标题栏 / 任务栏显示）：docTitleBase 为纯标题，
     refreshDirtyMark 按未保存状态加「● 」前缀，并切换顶栏脏标记徽标 */
  let docTitleBase = "墨笺";
  function setDocTitle(name) {
    docTitleBase = name || "墨笺";
    refreshDirtyMark();
  }
  /** 未保存视觉提示：窗口标题前缀 ● + 顶栏徽标（复用关闭保护的 savedSignature 基线） */
  /** 状态栏保存状态：与左侧文件地址并排显示「已保存 / 未保存」，
   *  取代原先往右侧统计区写「已保存：<完整路径>」的做法（路径已在左边，重复且会盖掉字数）。 */
  function updateSaveStateMark(dirty) {
    const el = document.getElementById("file-state");
    if (!el) return;
    const hasFile = !!(currentFile && currentFile.path);
    if (!hasFile) { el.textContent = ""; el.className = "file-state"; return; }
    el.textContent = dirty ? "未保存" : "已保存";
    el.className = "file-state " + (dirty ? "dirty" : "saved");
  }

  function refreshDirtyMark() {
    let dirty = hasUnsavedChanges();
    // PDF / EPUB 的脏标记来自 pdf.js 自己的 dirty（contentSignature 对整窗视图返回 null）
    if (currentFile && isViewerKind(currentFile.kind)) dirty = viewerDirty(currentFile.kind);
    try { document.title = (dirty ? "● " : "") + docTitleBase; } catch (e) {}
    // 角标挂在「保存」按钮右上角；若用户在工具栏设置里藏了保存按钮则无角标（仅剩标题前缀兜底）
    const dot = toolbar && toolbar.querySelector('[data-action="save"] .dirty-dot');
    if (dot) dot.classList.toggle("hidden", !dirty);
    updateTabDirtyDot(dirty);   // 同步当前标签上的琥珀圆点
    updateSaveStateMark(dirty); // 状态栏「已保存 / 未保存」与文件地址并排
    updateLineGutter();        // 源码/文本模式的行号与修改行标记
    scheduleEditorGutter(true); // Markdown 渲染侧行号与改动块（基线可能刚变）
  }

  /** 测量每个逻辑行实际占用的视觉高度（像素）。
   *  自动换行开启时，一个长行会折成多个视觉行；行号若仍按固定 1.6em 排布就会越往下越偏。
   *  这里用与 textarea 同宽同字体的镜像 div 逐行测量，跟查找定位用的 caretTopInTextarea 同一套办法。
   *  关闭换行时一个逻辑行恒等于一个视觉行，直接返回行高即可。 */
  function gutterRowHeights() {
    const cs = getComputedStyle(sourceView);
    const fs = parseFloat(cs.fontSize) || 14;
    const lh = parseFloat(cs.lineHeight) || fs * 1.6;
    const lines = sourceView.value.split("\n");
    // CM6 模式下必须直接读它渲染出的逻辑行高度：CM6 才是真正的换行决策者。
    // 镜像 div 只要宽度/字体与 .cm-content 差一点，长行折行数就会翻倍，
    // 行号逐行累积后越往下越偏（实测第 3 行掉到正文下方 6 行）。
    const host = document.getElementById("cm6-host");
    if (host && host.offsetParent !== null && window.__CM6_VIEW__) {
      const cmLines = host.querySelectorAll(".cm-line");
      if (cmLines.length === lines.length) {
        return Array.prototype.map.call(cmLines, function (n) {
          return Math.max(lh, n.getBoundingClientRect().height);
        });
      }
    }
    if (sourceView.wrap === "off") return lines.map(function () { return lh; });
    const mirror = document.createElement("div");
    const copy = [
      "boxSizing", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft",
      "borderTopWidth", "borderRightWidth", "borderBottomWidth", "borderLeftWidth",
      "fontFamily", "fontSize", "fontWeight", "fontStyle", "letterSpacing",
      "lineHeight", "textTransform", "wordSpacing", "textIndent", "tabSize"
    ];
    copy.forEach(function (p) { mirror.style[p] = cs[p]; });
    mirror.style.position = "absolute";
    mirror.style.visibility = "hidden";
    mirror.style.left = "-100000px";
    mirror.style.top = "0";
    mirror.style.whiteSpace = "pre-wrap";
    mirror.style.overflowWrap = "break-word";
    mirror.style.wordBreak = "break-word";
    mirror.style.height = "auto";
    mirror.style.width = sourceView.clientWidth + "px";
    mirror.style.borderWidth = "0";
    const rows = lines.map(function (line) {
      const d = document.createElement("div");
      d.textContent = line || " ";
      mirror.appendChild(d);
      return d;
    });
    document.body.appendChild(mirror);
    // 先全部插入再统一读，只触发一次布局
    const heights = rows.map(function (d) {
      return Math.max(1, Math.round(d.getBoundingClientRect().height / lh)) * lh;
    });
    mirror.remove();
    return heights;
  }

  /** 按最大行号位数设置行号栏宽度：3 位维持现状 24px，每多一位加宽一个字符。
   *  宽度写进根变量 --gutter-col-width，源码侧 .line-gutter / 正文 padding-left、
   *  渲染侧 .editor-gutter 都引用它，保证多出的行号不被裁掉、又不压住正文。 */
  function applyGutterWidth(maxLine) {
    const digits = String(Math.max(1, maxLine | 0)).length;
    const fontPx = Math.max(10, currentGutterFontPx || 12);
    const per = Math.ceil(fontPx * 0.62);          // 等宽字体单字符宽（略留余量）
    const width = digits <= 3 ? 24 : 24 + (digits - 3) * (per + 2);
    const root = document.documentElement;
    if (root.style.getPropertyValue("--gutter-col-width") !== width + "px") {
      root.style.setProperty("--gutter-col-width", width + "px");
    }
  }

  /** 源码/文本模式左侧行号栏：按保存时的 savedSignature 逐行对比，改动行高亮 */
  let gutterTimer = null;
  function updateLineGutter(immediate) {
    if (!lineGutter || !sourceView) return;
    const lines = sourceView.value.split("\n");
    applyGutterWidth(lines.length);   // 行数变化（打开大日志）时同步加宽行号栏
    // 打开/切标签/切换模式后，栏里还是上一份文档的旧行号；结构变化必须立刻补齐，
    // 否则会先只显示 1 行、等 60ms 或用户再次编辑才刷新。输入过程中行数不变才走防抖。
    const stale = lineGutter.children.length !== lines.length;
    const paint = function () {
      const base = String(savedSignature == null ? "" : savedSignature).split("\n");
      const heights = gutterRowHeights();
      const frag = document.createDocumentFragment();
      for (let i = 0; i < lines.length; i++) {
        const d = document.createElement("div");
        d.className = "gutter-line" + (lines[i] !== base[i] ? " changed" : "");
        d.style.height = heights[i] + "px";   // 软换行时按视觉行数撑高，与文字严格对齐
        d.textContent = String(i + 1);
        frag.appendChild(d);
      }
      lineGutter.replaceChildren(frag);
      lineGutter.scrollTop = sourceView.scrollTop;
    };
    if (gutterTimer) { clearTimeout(gutterTimer); gutterTimer = null; }
    if (immediate || stale) { paint(); return; }
    gutterTimer = setTimeout(function () { gutterTimer = null; paint(); }, 60);
  }

  let siblingFiles = [];   // 同目录受支持文件列表（按文件名自然排序，全路径）
  let siblingIndex = -1;   // 当前文件在 siblingFiles 中的下标（-1 表示不在列表中）
  /** 缓存源模板：已加载 html 文件的 <head> 内部 HTML（已剥离 script/on*） */
  let loadedHead = "";
  /** 已加载文件的标题 */
  let loadedTitle = "";
  /** Markdown 序列化器（懒初始化） */
  let turndownService = null;
  /** 图片对话框：待插入的本地图片 dataURL */
  let pendingImageDataUrl = null;
  /** 当前页面缩放比例（0.5–2.0） */
  let currentZoom = 1;
  /* 排版算出来的实际像素：行号栏字号与正文行高都要用它，
     否则正文放大后行号条还按 12px/1.6em 画，越往下越对不齐。见 applyTypography()。 */
  let currentGutterFontPx = 12;
  let currentLinePx = 27;
  /** 是否处于源码视图（单视图：仅源码文本框） */
  let sourceMode = false;
  /** 是否处于源码分栏模式（左渲染 / 右源码，双向同步） */
  let splitMode = false;
  /** 是否处于纯文本模式：常驻全屏源码栏，不进 WYSIWYG。
   *  复用 sourceMode=true 以获得现成的撤销栈 / 脏标记 / 查找 / 换行能力，
   *  但用 textMode 挡住「把源码回填进富文本编辑器」以及「原文/分栏切换」。 */
  let textMode = false;
  /** 源码栏（source-view）是否自动换行；false 时长行不换行、可横向滚动 */
  let softWrap = true;
  /** 打开文本时行数 ≥ 此阈值默认关软换行：CM6 虚拟滚动对超长+软换行文档的
   *  高度估算误差极大（实测 4.7 万行日志初始估算 137 万 px→真实 61 万 px），
   *  拖滚动条时边滚边测、高度持续修正 → 滑块与鼠标脱节。关换行后每行高度固定，
   *  估算精准、拖动跟手。按文档生效（跟随 softWrap 快照），不写全局配置。 */
  const AUTO_NOWRAP_LINES = 20000;

  /* =====================================================================
   * 多标签：单编辑器 DOM + 每标签快照
   * ---------------------------------------------------------------------
   * #editor / #source-view / #toolbar 仍是全局单例，切换标签时把「当前文档的
   * 全部可变状态」存进 tab.snap，再把目标标签的快照写回同一套 DOM 与全局变量。
   * 切换前必须清空所有窗口级定时器，否则旧标签的回调会写进新标签的 DOM。
   * PDF / EPUB 是整窗接管视图（pdf.js 有几十个模块级单例），只存 path + kind，
   * 切回时按路径重建；有未保存修改时先弹确认，绝不静默丢弃。
   * ===================================================================== */
  const tabBar = document.getElementById("tab-bar");
  const tabList = document.getElementById("tab-list");
  const tabNewBtn = document.getElementById("tab-new");
  const tabFavBtn = document.getElementById("tab-fav");
  const tabFavMenuEl = document.getElementById("fav-menu");
  const tabFavListEl = document.getElementById("fav-menu-list");
  const tabMenuEl = document.getElementById("tab-menu");
  const tabCloseDialog = document.getElementById("tab-close-dialog");
  let tabs = [];
  let activeTabId = null;
  let tabSeq = 0;
  let tabMenuTabId = null;
  let tabChoiceGate = null;   // Promise.withResolvers() 的句柄

  /* ---------- 收藏夹：持久化在 appConfig.favorites（{path,title,kind}[]） ---------- */
  function favorites() {
    return Array.isArray(appConfig.favorites) ? appConfig.favorites : [];
  }
  function isFavorited(path) {
    if (!path) return false;
    return favorites().some(function (f) { return f && f.path === path; });
  }
  async function setFavorites(list) {
    await saveConfig({ favorites: list });
  }
  /** 收藏 / 取消收藏某个标签（按 path 去重）。无路径的未命名标签不可收藏。 */
  async function toggleFavorite(t) {
    if (!t || !t.path) { setStatus("未保存的标签无法收藏", true); return; }
    const list = favorites().slice();
    const i = list.findIndex(function (f) { return f && f.path === t.path; });
    if (i >= 0) {
      list.splice(i, 1);
      setStatus("已取消收藏：" + t.title);
      showToast("已取消收藏");
    } else {
      list.push({ path: t.path, title: t.title || baseName(t.path), kind: t.kind });
      setStatus("已收藏：" + t.title);
      showToast("已收藏，可在标签栏 ♥ 中重新打开");
    }
    await setFavorites(list);
    renderTabs();
  }
  /** 渲染收藏夹下拉列表：点条目在新标签打开，点右侧 ✕ 移除收藏。 */
  function renderFavMenu() {
    if (!tabFavListEl) return;
    tabFavListEl.replaceChildren();
    const list = favorites();
    if (!list.length) {
      const empty = document.createElement("div");
      empty.className = "fav-empty";
      empty.textContent = "还没有收藏。右键标签 → 收藏此标签，之后可在这里快速重新打开。";
      tabFavListEl.appendChild(empty);
      return;
    }
    list.forEach(function (f) {
      if (!f || !f.path) return;
      const row = document.createElement("div");
      row.className = "fav-item";
      const open = document.createElement("button");
      open.type = "button";
      open.className = "open";
      open.dataset.favOpen = f.path;
      open.dataset.tip = f.path;
      open.setAttribute("aria-label", "打开收藏 " + (f.title || baseName(f.path)));
      const ico = document.createElement("span");
      ico.className = "fav-ico";
      ico.textContent = "♥";
      const name = document.createElement("span");
      name.className = "fav-name";
      name.textContent = f.title || baseName(f.path);
      open.appendChild(ico); open.appendChild(name);
      const del = document.createElement("button");
      del.type = "button";
      del.className = "del";
      del.dataset.favDel = f.path;
      del.textContent = "✕";
      del.dataset.tip = "移除收藏";
      del.setAttribute("aria-label", "移除收藏 " + (f.title || baseName(f.path)));
      row.appendChild(open); row.appendChild(del);
      tabFavListEl.appendChild(row);
    });
  }
  function hideFavMenu() { if (tabFavMenuEl) tabFavMenuEl.classList.add("hidden"); }
  function openFavMenu() {
    if (!tabFavMenuEl || !tabFavBtn) return;
    renderFavMenu();
    tabFavMenuEl.classList.remove("hidden");
    const r = tabFavBtn.getBoundingClientRect();
    const mw = tabFavMenuEl.offsetWidth || 260;
    tabFavMenuEl.style.left = Math.max(0, Math.min(r.right - mw, window.innerWidth - mw - 4)) + "px";
    tabFavMenuEl.style.top = (r.bottom + 4) + "px";
  }
  /** 标签换位：delta=-1 前移一位，delta=+1 后移一位。数组顺序即渲染与持久化顺序。 */
  function moveTab(id, delta) {
    const i = tabs.findIndex(function (t) { return t.id === id; });
    if (i < 0) return;
    const j = i + delta;
    if (j < 0 || j >= tabs.length) return;
    const cur = activeTabId;
    const moved = tabs.splice(i, 1)[0];
    tabs.splice(j, 0, moved);
    renderTabs();
    persistOpenTabs();
    // 被移动的标签若正在编辑，滚动条跟随其 DOM 位置由浏览器保持，无需额外处理
    if (cur) { const el = tabList.querySelector('[data-tab-id="' + cur + '"]'); if (el && el.scrollIntoView) el.scrollIntoView({ block: "nearest", inline: "nearest" }); }
  }


  function activeTab() { return tabs.find(function (t) { return t.id === activeTabId; }) || null; }
  function isViewerKind(k) { return k === "pdf" || k === "epub"; }
  function baseName(p) {
    if (!p) return "未命名";
    const s = String(p).replace(/\\/g, "/");
    return s.slice(s.lastIndexOf("/") + 1) || "未命名";
  }
  function tabTitleFor(t) {
    const p = (currentFile && currentFile.path) || t.path;
    return p ? baseName(p) : "未命名";
  }
  function guessKindFromPath(p) {
    const l = String(p || "").toLowerCase();
    if (l.endsWith(".pdf")) return "pdf";
    if (l.endsWith(".epub")) return "epub";
    if (l.endsWith(".md") || l.endsWith(".markdown")) return "markdown";
    if (l.endsWith(".svg")) return "svg";
    if (l.endsWith(".json")) return "json";
    if (l.endsWith(".html") || l.endsWith(".htm")) return "html";
    return "text";
  }
  function viewerDirty(k) {
    // 只有 PDF 视图确实激活、且当前标签就是 PDF 时才读 pdf.js 的全局 dirty；
    // 否则已切走的 PDF 标签会被误判成一直有未保存修改。
    if (k === "pdf" && window.__pdfActive && currentFile && currentFile.kind === "pdf") {
      return !!(window.PDFApp && window.PDFApp.isDirty && window.PDFApp.isDirty());
    }
    return false;   // EPUB 只读
  }
  window.__mjRefreshTabDirty = function () {
    try { updateTabDirtyDot(viewerDirty("pdf")); } catch (e) {}
  };
  // PDF 模块另存为后把新文件另开一个标签（原 PDF 标签保持不动）
  window.__mjOpenSavedFileInTab = function (path) {
    return openPathInTab(path);
  };
  function addTabObject(o) {
    const t = {
      id: "tab-" + (++tabSeq),
      path: o.path || null,
      kind: o.kind || "markdown",
      title: o.title || "未命名",
      dirty: false,
      snap: null,
    };
    tabs.push(t);
    activeTabId = t.id;
    return t;
  }
  function removeTabObject(id) {
    const i = tabs.findIndex(function (t) { return t.id === id; });
    if (i >= 0) tabs.splice(i, 1);
  }

  /** 切标签前清空所有窗口级定时器（它们的回调直接持有单例 DOM 引用）。 */
  function flushTabTimers() {
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
    if (outlineTimer) { clearTimeout(outlineTimer); outlineTimer = null; }
    if (syncToSourceTimer) { clearTimeout(syncToSourceTimer); syncToSourceTimer = null; }
    if (syncToEditorTimer) { clearTimeout(syncToEditorTimer); syncToEditorTimer = null; }
    if (linkEditorCaretTimer) { clearTimeout(linkEditorCaretTimer); linkEditorCaretTimer = null; }
    if (linkSourceCaretTimer) { clearTimeout(linkSourceCaretTimer); linkSourceCaretTimer = null; }
    if (linkEditorScrollTimer) { clearTimeout(linkEditorScrollTimer); linkEditorScrollTimer = null; }
    if (linkSourceScrollTimer) { clearTimeout(linkSourceScrollTimer); linkSourceScrollTimer = null; }
    if (caretSyncTimer) { clearTimeout(caretSyncTimer); caretSyncTimer = null; }
    if (hlTimer) { clearTimeout(hlTimer); hlTimer = null; }
    splitLinkBusyUntil = 0;
    if (typeof invalidateSplitMap === "function") invalidateSplitMap();
    if (typeof invalidateFind === "function") invalidateFind();
  }

  /** 把编辑区还原到「干净的空白状态」，不走 enter / exit 系列函数（那些会写全局配置、切签名口径）。 */
  function resetViewToPlain() {
    // 无条件调用 PDFApp.close()：PDF open() 在加载期间就会露出 #pdf-root，
    // 但 __pdfActive 要到渲染完才置 true；仅凭 __pdfActive 判断会漏掉在途视图，
    // 关掉这个标签后 PDF 页面渲染会残留在下一个标签页里。
    if (window.PDFApp) window.PDFApp.close();
    if (window.__epubActive) exitEpub();
    if (editorWrap) {
      editorWrap.classList.remove("source", "split", "outline-open");
      editorWrap.style.display = "";
    }
    if (toolbar) {
      toolbar.classList.remove("source-mode", "split", "text-mode");
      toolbar.classList.remove("hidden");
    }
    if (editor) { editor.style.display = ""; editor.contentEditable = "true"; editor.replaceChildren(); }
    if (sourceView) { sourceView.style.display = ""; sourceView.readOnly = false; sourceView.value = ""; }
    sourceMode = false; splitMode = false; textMode = false;
    try { closeMdOutline(); } catch (e) {}
    const fs = document.getElementById("file-style");
    if (fs) fs.remove();
    if (findBar) findBar.classList.add("hidden");
    renderFind = null; sourceFind = null;
  }

  /** 采集当前文档的完整快照（内容 / 撤销栈 / 模式 / DOM 派生状态 / 滚动 / 查找）。 */
  function makeSnapshot() {
    const fs = document.getElementById("file-style");
    return {
      html: editor.innerHTML,
      source: sourceView.value,
      savedSignature: savedSignature,
      history: history.map(function (s) { return Object.assign({}, s); }),
      historyIndex: historyIndex,
      lastWasCommand: lastWasCommand,
      lastChangeTs: lastChangeTs,
      currentFile: currentFile ? Object.assign({}, currentFile) : null,
      docTitleBase: docTitleBase,
      loadedHead: loadedHead,
      loadedTitle: loadedTitle,
      currentJson: currentJson,
      jsonOk: jsonOk,
      sourceMode: sourceMode, splitMode: splitMode, textMode: textMode, softWrap: softWrap,
      siblingFiles: siblingFiles.slice(), siblingIndex: siblingIndex,
      wrapSource: editorWrap.classList.contains("source"),
      wrapSplit: editorWrap.classList.contains("split"),
      wrapOutline: editorWrap.classList.contains("outline-open"),
      tbSource: toolbar.classList.contains("source-mode"),
      tbSplit: toolbar.classList.contains("split"),
      tbText: toolbar.classList.contains("text-mode"),
      editorDisplay: editor.style.display,
      sourceDisplay: sourceView.style.display,
      editorEditable: editor.contentEditable,
      sourceReadOnly: sourceView.readOnly,
      fileStyle: fs ? fs.textContent : "",
      outlineHtml: mdOutlineList ? mdOutlineList.innerHTML : "",
      outlineHidden: mdOutline ? mdOutline.classList.contains("hidden") : true,
      scroll: {
        wrap: editorWrap.scrollTop,
        editor: editor.scrollTop,
        source: sourceView.scrollTop,
        sourceHl: sourceHl ? sourceHl.scrollTop : 0,
      },
      caret: { start: sourceView.selectionStart, end: sourceView.selectionEnd },
      encodingValue: encodingSelect ? encodingSelect.value : "",
      findOpen: findBar ? !findBar.classList.contains("hidden") : false,
      findQuery: findInput ? findInput.value : "",
      findReplace: replaceInput ? replaceInput.value : "",
      findCase: findToggleState("find-case"),
      findWord: findToggleState("find-word"),
      findRegex: findToggleState("find-regex"),
      findSide: lastFindSide,
    };
  }

  function captureActiveTab() {
    const t = activeTab();
    if (!t) return;
    t.title = tabTitleFor(t);
    if (isViewerKind(t.kind)) {
      t.dirty = viewerDirty(t.kind);
      saveActiveViewerPosition(true);   // 切标签 / 关标签前立刻落盘阅读位置
      return;
    }
    t.snap = makeSnapshot();
    t.dirty = hasUnsavedChanges();
  }

  /** 把快照写回单例 DOM / 全局变量；恢复顺序：先变量与模式，后内容，最后重算签名。 */
  function restoreTab(tab) {
    flushTabTimers();
    resetViewToPlain();
    if (isViewerKind(tab.kind)) {
      currentFile = { path: tab.path, kind: tab.kind };
      siblingFiles = []; siblingIndex = -1;
      history = [takeSnapshot()]; historyIndex = 0;
      lastWasCommand = true; lastChangeTs = Date.now();
      savedSignature = "";
      renderToolbar();
      setFilePath(tab.path || "", true);
      if (tab.kind === "pdf") {
        if (window.PDFApp) window.PDFApp.open(tab.path);
      } else {
        openEpub(tab.path);
      }
      refreshDirtyMark();
      try { refreshSiblings(); } catch (e) {}   // 整窗视图也重算「上一个 / 下一个」
      return;
    }
    const s = tab.snap;
    if (!s) {
      // 空快照兜底：只在当前标签内初始化空白文档，绝不再新建一个标签
      currentFile = { path: tab.path, kind: tab.kind };
      history = [takeSnapshot()]; historyIndex = 0;
      lastWasCommand = true; lastChangeTs = Date.now();
      savedSignature = contentSignature();
      renderToolbar();
      setFilePath(tab.path || "", !!tab.path);
      updatePlaceholder(); updateToolbarState(); updateEditorStatus();
      refreshDirtyMark();
      tab.snap = makeSnapshot();
      return;
    }
    currentFile = s.currentFile ? Object.assign({}, s.currentFile) : null;
    savedSignature = s.savedSignature;
    history = s.history.map(function (x) { return Object.assign({}, x); });
    historyIndex = s.historyIndex;
    lastWasCommand = s.lastWasCommand;
    lastChangeTs = s.lastChangeTs;
    docTitleBase = s.docTitleBase;
    loadedHead = s.loadedHead; loadedTitle = s.loadedTitle;
    currentJson = s.currentJson; jsonOk = s.jsonOk;
    sourceMode = s.sourceMode; splitMode = s.splitMode; textMode = s.textMode;
    softWrap = s.softWrap;
    siblingFiles = s.siblingFiles.slice(); siblingIndex = s.siblingIndex;
    editor.innerHTML = s.html;
    sourceView.value = s.source;
    editorWrap.classList.toggle("source", s.wrapSource);
    editorWrap.classList.toggle("split", s.wrapSplit);
    editorWrap.classList.toggle("outline-open", s.wrapOutline);
    toolbar.classList.toggle("source-mode", s.tbSource);
    toolbar.classList.toggle("split", s.tbSplit);
    toolbar.classList.toggle("text-mode", s.tbText);
    editor.style.display = s.editorDisplay;
    sourceView.style.display = s.sourceDisplay;
    editor.contentEditable = s.editorEditable;
    sourceView.readOnly = s.sourceReadOnly;
    sourceView.wrap = softWrap ? "soft" : "off";
    sourceView.classList.toggle("wrap-off", !softWrap);
    if (s.fileStyle) {
      const st = document.createElement("style");
      st.id = "file-style";
      st.textContent = s.fileStyle;
      document.head.appendChild(st);
    }
    if (mdOutlineList) mdOutlineList.innerHTML = s.outlineHtml;
    if (mdOutline) mdOutline.classList.toggle("hidden", s.outlineHidden);
    if (encodingSelect) encodingSelect.value = s.encodingValue || "";
    if (findInput) findInput.value = s.findQuery || "";
    if (replaceInput) replaceInput.value = s.findReplace || "";
    setFindToggle("find-case", s.findCase);
    setFindToggle("find-word", s.findWord);
    setFindToggle("find-regex", s.findRegex);
    lastFindSide = s.findSide || "editor";
    renderFind = null; sourceFind = null;
    if (findBar) findBar.classList.toggle("hidden", !s.findOpen);
    renderToolbar();
    setFilePath(currentFile && currentFile.path ? currentFile.path : "", !!(currentFile && currentFile.path));
    updateNavButtons();
    updatePlaceholder();
    updateToolbarState();
    updateEditorStatus();
    setSourceBtnActive();
    try { refreshAfterRender(); } catch (e) {}
    try { resolveLocalImages(); } catch (e) {}
    editorWrap.scrollTop = s.scroll.wrap;
    editor.scrollTop = s.scroll.editor;
    sourceView.scrollTop = s.scroll.source;
    if (sourceHl) sourceHl.scrollTop = s.scroll.sourceHl;
    try { sourceView.setSelectionRange(s.caret.start, s.caret.end); } catch (e) {}
    // 目录导航按当前标签的文件重新扫描（打开时 refreshSiblings 是异步的，快照可能偏早）
    try { refreshSiblings(); } catch (e) {}
    refreshDirtyMark();
    paintEditorGutter();   // 标签快照含分栏/源码/大纲状态，切回后按当前布局重算行号层
  }

  /** 标签栏渲染（数据驱动，切标签只重建这一小块，绝不动 #toolbar）。 */
  function renderTabs() {
    if (!tabList) return;
    tabList.replaceChildren();
    tabs.forEach(function (t) {
      const el = document.createElement("div");
      el.className = "tab" + (t.id === activeTabId ? " active" : "");
      el.dataset.tabId = t.id;
      el.setAttribute("role", "tab");
      el.setAttribute("aria-selected", t.id === activeTabId ? "true" : "false");
      // 单个 tab 可聚焦：键盘用户可 Tab 到标签栏，再按 Ctrl+Tab / 方向键切换（R3）
      el.setAttribute("tabindex", t.id === activeTabId ? "0" : "-1");
      el.dataset.tip = t.path || t.title;
      el.setAttribute("aria-label", t.title);
      if (t.path && isFavorited(t.path)) {
        const star = document.createElement("span");
        star.className = "tab-star";
        star.textContent = "♥";
        star.dataset.tip = "已收藏";
        el.appendChild(star);
      }
      const label = document.createElement("span");
      label.className = "tab-label";
      label.textContent = t.title;
      el.appendChild(label);
      const dot = document.createElement("span");
      dot.className = "tab-dot" + (t.dirty ? "" : " hidden");
      el.appendChild(dot);
      const close = document.createElement("button");
      close.type = "button";
      close.className = "tab-close";
      close.dataset.tabClose = t.id;
      close.textContent = "✕";
      close.dataset.tip = "关闭标签";
      close.setAttribute("aria-label", "关闭 " + t.title);
      el.appendChild(close);
      tabList.appendChild(el);
    });
    const act = tabList.querySelector(".tab.active");
    if (act) {
      const ar = act.getBoundingClientRect();
      const lr = tabList.getBoundingClientRect();
      if (ar.left < lr.left) tabList.scrollLeft -= (lr.left - ar.left);
      else if (ar.right > lr.right) tabList.scrollLeft += (ar.right - lr.right);
    }
  }

  /** 顶部窗格标题 / 保存角标之外，同步当前标签上的琥珀圆点。 */
  function updateTabDirtyDot(dirty) {
    const t = activeTab();
    if (!t) return;
    t.dirty = !!dirty;
    if (!tabList) return;
    const dot = tabList.querySelector('[data-tab-id="' + t.id + '"] .tab-dot');
    if (dot) dot.classList.toggle("hidden", !dirty);
  }

  /* 会话恢复列表写盘。
   * 曾经是 300ms 防抖：另存为（改名 / 改后缀）后如果马上关窗，防抖还没触发，
   * 落盘的是改名前的旧路径 —— 下次启动按旧路径找不到文件，标签就「消失」了。
   * 现在改为立即写，并用一条 Promise 链串行化，避免并发覆盖；返回 Promise 供 await。 */
  let tabsPersistChain = Promise.resolve();
  function persistOpenTabs() {
    const list = tabs.filter(function (t) { return !!t.path; }).map(function (t) {
      const sc = (t.snap && t.snap.scroll) ? t.snap.scroll : { wrap: 0, editor: 0, source: 0, sourceHl: 0 };
      return { path: t.path, scroll: sc };
    });
    tabsPersistChain = tabsPersistChain.then(function () {
      return saveConfig({ openTabs: list });
    }).catch(function () {});
    return tabsPersistChain;
  }

  /* ---------- 三态确认弹窗：取消 / 不保存 / 保存 ---------- */
  function finishTabChoice(value) {
    if (tabCloseDialog) closeModal(tabCloseDialog);
    const gate = tabChoiceGate;
    tabChoiceGate = null;
    if (gate) gate.resolve(value);
  }
  function askTabChoice(msg, opts) {
    opts = opts || {};
    if (!tabCloseDialog) return Promise.resolve("cancel");
    const desc = document.getElementById("tab-close-desc");
    const bs = document.getElementById("tab-close-save");
    const bd = document.getElementById("tab-close-discard");
    if (desc) desc.textContent = msg;
    if (bs) bs.textContent = opts.saveLabel || "保存";
    if (bd) bd.textContent = opts.discardLabel || "不保存";
    openModal(tabCloseDialog);
    tabChoiceGate = Promise.withResolvers();
    return tabChoiceGate.promise;
  }
  if (tabCloseDialog) {
    const bc = document.getElementById("tab-close-cancel");
    const bd = document.getElementById("tab-close-discard");
    const bs = document.getElementById("tab-close-save");
    if (bc) bc.addEventListener("click", function () { finishTabChoice("cancel"); });
    if (bd) bd.addEventListener("click", function () { finishTabChoice("discard"); });
    if (bs) bs.addEventListener("click", function () { finishTabChoice("save"); });
    tabCloseDialog.addEventListener("click", function (e) {
      if (e.target === tabCloseDialog) finishTabChoice("cancel");
    });
    // Esc / 平台关闭手势触发原生 cancel；必须 resolve，否则调用方永久挂起。
    tabCloseDialog.addEventListener("cancel", function (e) {
      e.preventDefault();
      finishTabChoice("cancel");
    });
  }

  /* ---------- 另存为编码 / BOM 弹窗：按当前内存文本写新文件，原文件不动 ----------
   * 与「顶栏编码下拉」的区别：下拉切换是「用新编码重读磁盘文件」，本弹窗只决定写盘编码。
   * resolve(null) = 取消整个另存为（不写盘、不切换当前文档身份）。 */
  let saveAsEncGate = null;   // Promise.withResolvers() 的句柄
  function syncSaveAsBomState() {
    const sel = document.getElementById("saveas-encoding");
    const bom = document.getElementById("saveas-bom");
    if (!sel || !bom) return;
    const supportsBom = ["", "utf-8", "utf-16le", "utf-16be"].indexOf(sel.value) >= 0;
    bom.disabled = !supportsBom;
    if (!supportsBom) bom.checked = false;
  }
  function finishSaveAsEncoding(value) {
    const dlg = document.getElementById("saveas-encoding-dialog");
    if (dlg) closeModal(dlg);
    const gate = saveAsEncGate;
    saveAsEncGate = null;
    if (gate) gate.resolve(value);
  }
  function askSaveAsEncoding(defaultEnc, defaultBom) {
    const dlg = document.getElementById("saveas-encoding-dialog");
    if (!dlg) return Promise.resolve({ encoding: defaultEnc || "", bom: defaultBom || "" });
    const sel = document.getElementById("saveas-encoding");
    const bom = document.getElementById("saveas-bom");
    if (sel) sel.value = defaultEnc || "";
    if (bom) bom.checked = !!defaultBom;
    syncSaveAsBomState();
    openModal(dlg);
    saveAsEncGate = Promise.withResolvers();
    return saveAsEncGate.promise;
  }
  const saveAsEncDlg = document.getElementById("saveas-encoding-dialog");
  if (saveAsEncDlg) {
    const sel = document.getElementById("saveas-encoding");
    const bom = document.getElementById("saveas-bom");
    if (sel) sel.addEventListener("change", syncSaveAsBomState);
    const bc = document.getElementById("saveas-enc-cancel");
    const bo = document.getElementById("saveas-enc-confirm");
    if (bc) bc.addEventListener("click", function () { finishSaveAsEncoding(null); });
    if (bo) bo.addEventListener("click", function () {
      const enc = sel ? sel.value : "";
      const withBom = !!(bom && bom.checked && !bom.disabled);
      finishSaveAsEncoding({ encoding: enc, bom: withBom ? (enc || "utf-8") : "" });
    });
    saveAsEncDlg.addEventListener("click", function (e) {
      if (e.target === saveAsEncDlg) finishSaveAsEncoding(null);
    });
    saveAsEncDlg.addEventListener("cancel", function (e) {
      e.preventDefault();
      finishSaveAsEncoding(null);
    });
  }

  /** 未保存内容在系统临时目录留一份可找回的副本（文本类标签）。 */
  async function backupTab(t) {
    if (isViewerKind(t.kind)) return null;   // PDF / EPUB 是二进制视图，不生成文本副本
    if (t.id !== activeTabId) await activateTab(t.id, { force: true });
    const f = currentFile || {};
    const kind = f.kind || t.kind;
    const content = serializeCurrentForSave(kind);
    const ext = kind === "markdown" ? "md" : (kind === "html" ? "html" : (t.path ? baseName(t.path).split(".").pop() : "txt"));
    const path = f.path || t.path || ("未命名." + ext);
    const enc = (encodingSelect && encodingSelect.value) || f.encoding || "";
    try {
      const saved = await tauriInvoke("save_unsaved_backup", {
        path: path, content: content,
        encoding: enc, bom: f.bom || "", lineEnding: f.lineEnding || newFileLineEnding(),
      });
      // 静默留副本：写盘成功即返回路径，不再弹提示打断关闭流程
      // 同时记录索引，启动时会把副本内容自动恢复到原文件标签（原磁盘文件不动）
      const list = Array.isArray(getConfig().unsavedBackups) ? getConfig().unsavedBackups.slice() : [];
      const rec = { originalPath: path, backupPath: saved, time: Date.now(), encoding: enc || "" };
      const i = list.findIndex(function (x) { return x && x.originalPath === path; });
      if (i >= 0) list[i] = rec; else list.push(rec);
      saveConfig({ unsavedBackups: list.slice(-30) });   // 只留最近 30 份索引，旧副本文件本身不动
      return saved;
    } catch (e) {
      setStatus("留副本失败：" + e, true);
      return null;
    }
  }

  /** 保存成功后移除某原文件的副本索引（只改索引，不删副本文件） */
  function clearBackupRecord(originalPath) {
    const list = Array.isArray(getConfig().unsavedBackups) ? getConfig().unsavedBackups : [];
    const next = list.filter(function (x) { return !x || x.originalPath !== originalPath; });
    if (next.length !== list.length) saveConfig({ unsavedBackups: next });
  }

  /**
   * 启动时自动恢复上次「不保存」丢弃的内容：会话恢复按 openTabs 打开原文件后，
   * 用副本内容替换标签内容，但保留 savedSignature（=原文件内容）→ 标签显示未保存状态，
   * 按 Ctrl+S 仍写回原文件。副本被清理或读不到时静默跳过，绝不影响原文件。
   */
  async function restoreUnsavedBackups() {
    const recs = Array.isArray(getConfig().unsavedBackups) ? getConfig().unsavedBackups.slice() : [];
    if (!recs.length) return 0;
    let restored = 0;
    for (const rec of recs) {
      if (!rec || !rec.originalPath || !rec.backupPath) continue;
      const t = tabs.find(function (x) { return x.path === rec.originalPath; });
      if (!t || isViewerKind(t.kind)) continue;
      try {
        if (t.id !== activeTabId) await activateTab(t.id, { force: true });
        const res = await tauriInvoke("open_file", { path: rec.backupPath, encoding: rec.encoding || undefined });
        const kind = res.kind || t.kind;
        if (kind === "markdown") loadMarkdown(res.content);
        else if (kind === "json") loadJson(res.content);
        else if (kind === "svg") loadSvg(res.content);
        else if (kind === "text") loadTextFile(res);
        else loadHtmlDocument(res.content);
        invalidateSplitMap();
        invalidateFind();
        refreshDirtyMark();
        captureActiveTab();
        restored++;
      } catch (e) {
        // 副本被系统清理 / 内容损坏：忽略，保留原文件标签
      }
    }
    if (restored) {
      // 用 toast 而不是状态栏：状态栏会被随后的字数/编码刷新覆盖，用户看不到
      showToast("已自动恢复 " + restored + " 份上次未保存的内容（按 Ctrl+S 写回原文件）");
    }
    return restored;
  }

  /** 离开 PDF / EPUB 标签前：有未保存修改必须让用户选择，绝不静默重建。 */
  async function mayLeaveTab(t) {
    if (!isViewerKind(t.kind) || !viewerDirty(t.kind)) return true;
    const choice = await askTabChoice(
      "这个 PDF 有未保存的旋转 / 签章 / 水印。切换标签会重建视图，这些修改会丢失。",
      { saveLabel: "保存", discardLabel: "不保存" }
    );
    if (choice === "cancel") return false;
    if (choice === "save") {
      if (window.PDFApp) await window.PDFApp.save();
      return !viewerDirty("pdf");
    }
    return true;
  }

  async function activateTab(id, opts) {
    opts = opts || {};
    if (id === activeTabId) return true;
    const target = tabs.find(function (t) { return t.id === id; });
    if (!target) return false;
    const cur = activeTab();
    if (cur && !opts.force && !(await mayLeaveTab(cur))) return false;
    captureActiveTab();
    activeTabId = id;
    restoreTab(target);
    renderTabs();
    persistOpenTabs();
    return true;
  }

  function cycleTab(delta) {
    if (tabs.length < 2) return;
    const i = tabs.findIndex(function (t) { return t.id === activeTabId; });
    activateTab(tabs[(i + delta + tabs.length) % tabs.length].id);
  }

  async function closeTab(id) {
    const t = tabs.find(function (x) { return x.id === id; });
    if (!t) return;
    // viewerDirty 读的是 pdf.js 的全局状态，只允许对「当前激活的」PDF 标签取用，
    // 否则切走后残留的 dirty 会让其它 PDF 标签被误判成未保存。
    const isDirtyNow = t.dirty || (t.id === activeTabId && viewerDirty(t.kind));
    if (isDirtyNow) {
      const keepBackup = backupOnCloseEnabled();
      const msg = isViewerKind(t.kind)
        ? "这个 PDF 有未保存的旋转 / 签章 / 水印，关闭后无法找回。"
        : "「" + t.title + "」的修改还没保存。" +
          (keepBackup ? "不保存会在临时目录留一份副本。" : "不保存将直接丢弃，不会留下副本。");
      const choice = await askTabChoice(msg, {
        saveLabel: "保存",
        discardLabel: "不保存",
      });
      if (choice === "cancel") return;
      if (choice === "save") {
        if (t.id !== activeTabId) await activateTab(t.id, { force: true });
        await saveFile();
        if (activeTab() && activeTab().dirty && !isViewerKind(t.kind)) {
          setStatus("保存未完成，标签保留", true);
          return;
        }
      } else {
        if (keepBackup) await backupTab(t);
      }
    }
    const idx = tabs.indexOf(t);
    removeTabObject(id);
    if (id === activeTabId) {
      const next = tabs[Math.min(idx, tabs.length - 1)] || null;
      if (next) { activeTabId = next.id; restoreTab(next); }
      else { activeTabId = null; await newBlankTab("markdown"); }
    }
    renderTabs();
    persistOpenTabs();
  }

  /** 打开路径：同路径已开则激活，否则新建标签再装载；失败自动撤销空标签。 */
  async function openPathInTab(path, opts) {
    if (!path) return false;
    const existing = tabs.find(function (t) { return t.path && t.path === path; });
    if (existing) { await activateTab(existing.id); return true; }
    captureActiveTab();
    const t = addTabObject({ path: path, kind: guessKindFromPath(path), title: baseName(path) });
    resetViewToPlain();
    let ok = false;
    try { ok = await openFileWithPath(path, opts); } catch (e) { ok = false; }
    clearOpenLoading();   // 兜底：渲染阶段抛错也要收遮罩，绝不留残影
    if (!ok) {
      removeTabObject(t.id);
      const back = tabs[tabs.length - 1];
      if (back) { activeTabId = back.id; restoreTab(back); }
      else { activeTabId = null; await newBlankTab("markdown"); }
      renderTabs();
      persistOpenTabs();
      return false;
    }
    t.kind = (currentFile && currentFile.kind) || t.kind;
    t.path = (currentFile && currentFile.path) || path;
    t.title = baseName(t.path);
    captureActiveTab();
    renderTabs();
    persistOpenTabs();
    return true;
  }

  /** 新建空白标签（不再开新窗口）。 */
  async function newBlankTab(kind) {
    captureActiveTab();
    resetViewToPlain();
    const t = addTabObject({ path: null, kind: kind, title: "未命名" });
    // 新空白文档没有原文件，编码/行尾取设置里的「新文件默认值」（行尾可跟随系统）
    currentFile = { path: null, kind: kind, encoding: appConfig.defaultEncoding || "", bom: "", lineEnding: newFileLineEnding(), readOnly: false };
    // 顶栏下拉与配置对齐：此前在某个文件上临时切换的编码不应带到新文件
    const encSel = document.getElementById("encoding-select");
    if (encSel) encSel.value = currentFile.encoding;
    history = [takeSnapshot()]; historyIndex = 0;
    lastWasCommand = true; lastChangeTs = Date.now();
    savedSignature = contentSignature();
    docTitleBase = "墨笺";
    loadedHead = ""; loadedTitle = "";
    siblingFiles = []; siblingIndex = -1;
    renderToolbar();
    setFilePath("", false);
    updatePlaceholder();
    updateToolbarState();
    updateEditorStatus();
    refreshDirtyMark();
    captureActiveTab();
    t.title = "未命名";
    renderTabs();
    persistOpenTabs();
    return t;
  }

  /* ---------- 标签栏事件：点击切换 / 关闭 / 中键关闭 / 右键菜单 / 滚轮横移 ---------- */
  function hideTabMenu() { if (tabMenuEl) tabMenuEl.classList.add("hidden"); }
  function openTabMenu(x, y) {
    if (!tabMenuEl) return;
    const t = tabs.find(function (x) { return x.id === tabMenuTabId; });
    const i = t ? tabs.indexOf(t) : -1;
    const favItem = document.getElementById("tab-menu-fav");
    const ml = document.getElementById("tab-menu-moveleft");
    const mr = document.getElementById("tab-menu-moveright");
    if (favItem) {
      favItem.textContent = (t && isFavorited(t.path)) ? "取消收藏" : "收藏此标签";
      favItem.disabled = !(t && t.path);   // 未命名标签无路径可存，不可收藏
    }
    if (ml) ml.disabled = i <= 0;
    if (mr) mr.disabled = i < 0 || i >= tabs.length - 1;
    tabMenuEl.classList.remove("hidden");
    tabMenuEl.style.left = Math.max(0, Math.min(x, window.innerWidth - 170)) + "px";
    tabMenuEl.style.top = Math.max(0, Math.min(y, window.innerHeight - 260)) + "px";
  }
  if (tabList) {
    tabList.addEventListener("click", function (e) {
      const c = e.target.closest("[data-tab-close]");
      if (c) { closeTab(c.dataset.tabClose); return; }
      const el = e.target.closest("[data-tab-id]");
      if (el) activateTab(el.dataset.tabId);
    });
    tabList.addEventListener("auxclick", function (e) {
      if (e.button !== 1) return;
      const el = e.target.closest("[data-tab-id]");
      if (el) { e.preventDefault(); closeTab(el.dataset.tabId); }
    });
    tabList.addEventListener("contextmenu", function (e) {
      const el = e.target.closest("[data-tab-id]");
      if (!el) return;
      e.preventDefault();
      e.stopPropagation();
      tabMenuTabId = el.dataset.tabId;
      openTabMenu(e.clientX, e.clientY);
    });
    tabList.addEventListener("wheel", function (e) {
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        tabList.scrollLeft += e.deltaY;
        e.preventDefault();
      }
    }, { passive: false });
    tabList.addEventListener("mousedown", function (e) {
      if (e.target.closest("[data-tab-id]")) e.preventDefault();
    });
  }
  if (tabNewBtn) tabNewBtn.addEventListener("click", function () { openNewDialog(); });
  if (tabFavBtn) tabFavBtn.addEventListener("click", function (e) {
    e.stopPropagation();
    hideTabMenu();
    if (tabFavMenuEl && !tabFavMenuEl.classList.contains("hidden")) { hideFavMenu(); return; }
    openFavMenu();
  });
  if (tabFavMenuEl) {
    const fc = document.getElementById("fav-menu-close");
    if (fc) fc.addEventListener("click", function (e) { e.stopPropagation(); hideFavMenu(); });
    tabFavMenuEl.addEventListener("click", async function (e) {
      e.stopPropagation();
      const del = e.target.closest("[data-fav-del]");
      if (del) {
        const list = favorites().filter(function (f) { return !f || f.path !== del.dataset.favDel; });
        await setFavorites(list);
        renderFavMenu();
        renderTabs();
        showToast("已移除收藏");
        return;
      }
      const op = e.target.closest("[data-fav-open]");
      if (op) { hideFavMenu(); await openPathInTab(op.dataset.favOpen); }
    });
  }
  document.addEventListener("click", function (e) {
    if (tabMenuEl && !tabMenuEl.contains(e.target)) hideTabMenu();
    if (tabFavMenuEl && !tabFavMenuEl.contains(e.target) && (!tabFavBtn || !tabFavBtn.contains(e.target))) hideFavMenu();
  });
  if (tabMenuEl) {
    tabMenuEl.addEventListener("click", async function (e) {
      const b = e.target.closest("[data-tab-menu]");
      if (!b) return;
      const t = tabs.find(function (x) { return x.id === tabMenuTabId; });
      hideTabMenu();
      if (!t) return;
      const act = b.dataset.tabMenu;
      if (act === "fav") await toggleFavorite(t);
      else if (act === "moveleft") moveTab(t.id, -1);
      else if (act === "moveright") moveTab(t.id, 1);
      else if (act === "newwin") { if (t.path) openInNewInstance(t.path); }
      else if (act === "close") await closeTab(t.id);
      else if (act === "closeothers") {
        for (const x of tabs.slice()) if (x.id !== t.id) await closeTab(x.id);
      } else if (act === "closeall") {
        for (const x of tabs.slice()) await closeTab(x.id);
      } else if (act === "copypath") {
        if (!t.path) { setStatus("这个标签还没有保存过文件", true); return; }
        try { await navigator.clipboard.writeText(t.path); showToast("已复制路径"); }
        catch (err) { setStatus("路径：" + t.path); }
      } else if (act === "reveal") {
        if (!t.path) { setStatus("这个标签还没有保存过文件", true); return; }
        try { await tauriInvoke("open_containing_folder", { path: t.path }); }
        catch (err) { setStatus("打开位置失败：" + err, true); }
      }
    });
  }
  /* 标签快捷键：Ctrl+Tab / Ctrl+Shift+Tab 切换，Ctrl+W 关闭，Ctrl+S 在源码栏也生效。
     editor 自己的 keydown 已处理 Ctrl+S 等，故此处跳过已 preventDefault 的事件。 */
  document.addEventListener("keydown", function (e) {
    if (e.defaultPrevented) return;
    if (!(e.ctrlKey || e.metaKey)) return;
    const k = e.key.toLowerCase();
    if (k === "s") { e.preventDefault(); saveFile(); }
    else if (k === "w") { e.preventDefault(); const t = activeTab(); if (t) closeTab(t.id); }
    else if (k === "tab") { e.preventDefault(); cycleTab(e.shiftKey ? -1 : 1); }
    else if (k === "f" && !e.shiftKey && !e.altKey) { e.preventDefault(); openFindBar(false); }
    else if (k === "h" && !e.shiftKey && !e.altKey) { e.preventDefault(); openFindBar(true); }
  });

  /* =====================================================================
   * 工具函数：HTML 转义、URL 安全校验、时间戳
   * ===================================================================== */

  function escapeHtml(value) {
    return String(value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
  }

  function escapeAttr(value) {
    return escapeHtml(value)
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  /** 链接地址安全校验（scheme 白名单） */
  function isSafeLink(url) {
    const raw = String(url).trim();
    if (/^(\/|\.\/|\.\.\/)/.test(raw)) return true;   // 相对路径
    if (/^(https?:|mailto:)/i.test(raw)) return true; // http(s) / mailto
    return false;
  }

  /** 图片地址安全校验（scheme 白名单 + 受限 MIME） */
  function isSafeImage(url) {
    const raw = String(url).trim();
    if (/^(\/|\.\/|\.\.\/)/.test(raw)) return true;
    if (/^https?:/i.test(raw)) return true;
    if (/^data:image\/(png|jpe?g|gif|webp|bmp);/i.test(raw)) return true;
    // 裸相对路径（如 assets/logo.png）：无 scheme 冒号、非协议相对 // —— 交由 resolveLocalImages 按文档目录解析
    if (/^[^:\s]+$/.test(raw) && !/^\/\//.test(raw)) return true;
    return false;
  }

  function fileStamp() {
    const d = new Date();
    const p = (n) => String(n).padStart(2, "0");
    return (
      d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + "-" +
      p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds())
    );
  }

  /* =====================================================================
   * Tauri 封装：弹窗确认 / 提示（优先用 dialog 插件，回退原生）
   * ===================================================================== */
  function uiConfirm(msg) {
    if (TAURI && TAURI.dialog && TAURI.dialog.ask) {
      return TAURI.dialog.ask(msg, { title: "确认" });
    }
    return Promise.resolve(window.confirm(msg));
  }
  function uiAlert(msg) {
    if (TAURI && TAURI.dialog && TAURI.dialog.message) {
      return TAURI.dialog.message(msg, { title: "提示" });
    }
    window.alert(msg);
    return Promise.resolve();
  }

  /* =====================================================================
   * 选区与光标工具
   * ===================================================================== */
  function getCaretOffset() {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return 0;
    const range = sel.getRangeAt(0).cloneRange();
    const pre = range.cloneRange();
    pre.selectNodeContents(editor);
    pre.setEnd(range.endContainer, range.endOffset);
    return pre.toString().length;
  }

  function setCaretOffset(offset) {
    const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT, null);
    let charIndex = 0;
    let target = null;
    let targetOffset = 0;
    let node;
    while ((node = walker.nextNode())) {
      const len = node.textContent.length;
      if (charIndex + len >= offset) {
        target = node;
        targetOffset = offset - charIndex;
        break;
      }
      charIndex += len;
    }
    const sel = window.getSelection();
    sel.removeAllRanges();
    const range = document.createRange();
    if (target) {
      range.setStart(target, Math.min(targetOffset, target.textContent.length));
      range.collapse(true);
    } else {
      range.selectNodeContents(editor);
      range.collapse(false);
    }
    sel.addRange(range);
  }

  function saveSelection() {
    const sel = window.getSelection();
    if (sel && sel.rangeCount) {
      savedRange = sel.getRangeAt(0).cloneRange();
    }
  }

  function restoreSelection() {
    if (!savedRange) return;
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(savedRange);
  }

  /* =====================================================================
   * 历史栈：快照、提交、合并、撤销/重做
   * ===================================================================== */
  function takeSnapshot() {
    if (sourceMode) {
      // 纯源码模式下，右侧 textarea 是唯一可编辑区，撤销栈以源码文本为准
      return { html: sourceView.value, caret: sourceView.selectionStart || 0, source: true };
    }
    return { html: editor.innerHTML, caret: getCaretOffset() };
  }

  function commitHistory() {
    const snapshot = takeSnapshot();
    const current = history[historyIndex];
    if (current && current.html === snapshot.html) {
      current.caret = snapshot.caret;
      return;
    }
    if (historyIndex < history.length - 1) {
      history = history.slice(0, historyIndex + 1);
    }
    history.push(snapshot);
    if (history.length > MAX_HISTORY) {
      history.shift();
    }
    if (snapshot.html.length > SNAPSHOT_SIZE_WARN && history.length > LARGE_MODE_KEEP) {
      history = history.slice(history.length - LARGE_MODE_KEEP);
    }
    historyIndex = history.length - 1;
  }

  function recordInput() {
    const now = Date.now();
    if (lastWasCommand) {
      commitHistory();
      lastWasCommand = false;
    } else if (historyIndex >= 0 && now - lastChangeTs < COALESCE_MS) {
      history[historyIndex] = takeSnapshot();
    } else {
      commitHistory();
    }
    lastChangeTs = now;
  }

  function undo() {
    if (historyIndex <= 0) return;
    historyIndex--;
    restoreSnapshot(history[historyIndex]);
  }

  function redo() {
    if (historyIndex >= history.length - 1) return;
    historyIndex++;
    restoreSnapshot(history[historyIndex]);
  }

  function restoreSnapshot(snapshot) {
    suppressInput = true;
    if (snapshot.source) {
      // 纯源码模式：恢复源码文本与光标，并刷新语法高亮
      sourceView.value = snapshot.html;
      try { sourceView.setSelectionRange(snapshot.caret, snapshot.caret); } catch (e) {}
      scheduleHighlight();
    } else {
      editor.innerHTML = snapshot.html;
      refreshAfterRender();
      scheduleOutline();
      setCaretOffset(snapshot.caret);
    }
    lastWasCommand = true;
    updatePlaceholder();
    scheduleAutosave();
    refreshDirtyMark();   // 撤销/重做可能越过已保存基线（撤回到保存点则标记消失）
    if (splitMode) scheduleSyncEditorToSource(); // 撤销/重做后同步源码栏
    setTimeout(function () { suppressInput = false; }, 0);
  }

  /* =====================================================================
   * 占位提示
   * ===================================================================== */
  function isEditorEmpty() {
    const text = editor.textContent.replace(/ /g, "").trim();
    const hasBlock = editor.querySelector(
      "img, table, hr, pre, blockquote, ul, ol"
    );
    return text === "" && !hasBlock;
  }

  function updatePlaceholder() {
    if (document.activeElement === editor) {
      editor.classList.remove("is-empty");
    } else {
      editor.classList.toggle("is-empty", isEditorEmpty());
    }
  }

  /* =====================================================================
   * 格式化命令封装
   * ===================================================================== */
  function runCommand(command, value) {
    editor.focus();
    const before = editor.innerHTML;
    suppressInput = true;
    document.execCommand(command, false, value);
    if (editor.innerHTML !== before) {
      commitHistory();
    }
    lastWasCommand = true;
    updatePlaceholder();
    updateToolbarState();
    setTimeout(function () { suppressInput = false; }, 0);
  }

  function formatCommand(command, value) {
    runCommand(command, value);
  }

  function toggleBlock(tag) {
    editor.focus();
    const current = getCurrentBlockTag();
    const target = current === tag ? "P" : tag;
    runCommand("formatBlock", "<" + target + ">");
  }

  /** 工具栏「任务清单」：光标所在列表项在普通项 ↔ GFM 任务项之间来回切换。
      不在列表里就先转成圆点列表，省掉「先建列表再套勾选框」两步。 */
  function caretListItem() {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return null;
    let n = sel.anchorNode;
    if (!n) return null;
    if (n.nodeType === Node.TEXT_NODE) n = n.parentElement;
    while (n && n !== editor) {
      if (n.nodeName === "LI") return n;
      n = n.parentElement;
    }
    return null;
  }

  function toggleTaskItem() {
    editor.focus();
    let li = caretListItem();
    if (!li) {
      runCommand("insertUnorderedList");
      li = caretListItem();
      if (!li) return;
    }
    // 松列表的 li 里包着 <p>，勾选框要落在文字所在的那层
    const host = (li.firstElementChild && li.firstElementChild.nodeName === "P")
      ? li.firstElementChild : li;
    const existing = host.querySelector(":scope > .md-task");
    if (existing) {
      const next = existing.nextSibling;
      existing.remove();
      // 去掉为勾选框补的那个前导空格，恢复纯文本列表项
      if (next && next.nodeType === Node.TEXT_NODE) {
        next.textContent = next.textContent.replace(/^\s+/, "");
      }
    } else {
      const span = document.createElement("span");
      span.className = "md-task";
      span.setAttribute("data-md-task", "0");
      span.setAttribute("role", "checkbox");
      span.setAttribute("aria-checked", "false");
      span.setAttribute("contenteditable", "false");
      span.textContent = "\u200b";
      host.insertBefore(span, host.firstChild);
      const next = span.nextSibling;
      if (!(next && next.nodeType === Node.TEXT_NODE && /^\s/.test(next.textContent))) {
        host.insertBefore(document.createTextNode(" "), next);
      }
    }
    editor.dispatchEvent(new Event("input", { bubbles: true }));
  }

  function getCurrentBlockTag() {
    const sel = window.getSelection();
    if (!sel || !sel.anchorNode) return null;
    let node =
      sel.anchorNode.nodeType === Node.TEXT_NODE
        ? sel.anchorNode.parentElement
        : sel.anchorNode;
    while (node && node !== editor) {
      if (node.matches("H1,H2,H3,H4,H5,H6,P,BLOCKQUOTE,LI")) {
        return node.tagName;
      }
      node = node.parentElement;
    }
    return null;
  }

  function insertHTML(html) {
    runCommand("insertHTML", html);
  }

  function insertImage(src) {
    insertHTML('<img src="' + escapeAttr(src) + '" alt="">');
  }

  /* =====================================================================
   * 工具栏按钮高亮状态
   * ===================================================================== */
  function updateToolbarState() {
    if (!editor.contains(window.getSelection().anchorNode)) return;
    const setActive = (sel, on) => {
      const btn = toolbar.querySelector(sel);
      if (btn) btn.classList.toggle("active", on);
    };
    setActive('[data-cmd="bold"]', document.queryCommandState("bold"));
    setActive('[data-cmd="italic"]', document.queryCommandState("italic"));
    setActive('[data-cmd="underline"]', document.queryCommandState("underline"));
    setActive('[data-cmd="insertUnorderedList"]', document.queryCommandState("insertUnorderedList"));
    setActive('[data-cmd="insertOrderedList"]', document.queryCommandState("insertOrderedList"));
    const block = getCurrentBlockTag();
    toolbar.querySelectorAll("[data-block]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.block === block);
    });
  }

  /* =====================================================================
   * 对话框：链接 / 图片
   * ===================================================================== */
  const linkDialog = document.getElementById("link-dialog");
  const linkUrlInput = document.getElementById("link-url");
  const imageDialog = document.getElementById("image-dialog");
  const imagePickBtn = document.getElementById("image-pick");
  const imageUrlInput = document.getElementById("image-url");

  function openModal(modal) {
    if (!modal) return;
    if (modal.open) return;                 // showModal 对已打开的 dialog 会抛 InvalidStateError
    if (typeof modal.showModal === "function") modal.showModal();
    else modal.classList.remove("hidden");  // 极旧 WebView2 兜底
  }
  function closeModal(modal) {
    if (!modal) return;
    if (typeof modal.close === "function") { if (modal.open) modal.close(); }
    else modal.classList.add("hidden");
  }

  function handleLink() {
    saveSelection();
    const sel = window.getSelection();
    const anchor =
      sel.anchorNode && sel.anchorNode.parentElement
        ? sel.anchorNode.parentElement.closest("a")
        : null;
    linkUrlInput.value = anchor ? anchor.getAttribute("href") || "" : "";
    openModal(linkDialog);
    linkUrlInput.focus();
  }

  document.getElementById("link-ok").addEventListener("click", function () {
    const url = linkUrlInput.value.trim();
    closeModal(linkDialog);
    if (!url) return;
    if (!isSafeLink(url)) {
      uiAlert("不支持的链接协议，已阻止 javascript: 等危险链接。");
      return;
    }
    editor.focus();
    restoreSelection();
    const sel = window.getSelection();
    const anchor =
      sel.anchorNode && sel.anchorNode.parentElement
        ? sel.anchorNode.parentElement.closest("a")
        : null;
    if (anchor) {
      suppressInput = true;
      anchor.setAttribute("href", url);
      if (!anchor.getAttribute("target")) anchor.setAttribute("target", "_blank");
      anchor.setAttribute("rel", "noopener noreferrer");
      commitHistory();
      lastWasCommand = true;
      setTimeout(function () { suppressInput = false; }, 0);
    } else if (sel && !sel.isCollapsed) {
      const before = editor.innerHTML;
      suppressInput = true;
      document.execCommand("createLink", false, escapeAttr(url));
      editor.querySelectorAll('a[href="' + escapeAttr(url) + '"]').forEach((a) => {
        a.setAttribute("target", "_blank");
        a.setAttribute("rel", "noopener noreferrer");
      });
      if (editor.innerHTML !== before) commitHistory();
      lastWasCommand = true;
      setTimeout(function () { suppressInput = false; }, 0);
    } else {
      insertHTML(
        '<a href="' + escapeAttr(url) +
          '" target="_blank" rel="noopener noreferrer">' +
          escapeHtml(url) + "</a>&nbsp;"
      );
    }
    updatePlaceholder();
  });

  function handleImage() {
    saveSelection();
    imageUrlInput.value = "";
    pendingImageDataUrl = null;
    imagePickBtn.textContent = "选择本地图片…";
    openModal(imageDialog);
  }

  // 本地图片选择（Tauri 对话框 + Rust base64 读取）
  imagePickBtn.addEventListener("click", async function () {
    if (!TAURI) {
      uiAlert("当前环境不支持选择本地图片，请填写图片 URL。");
      return;
    }
    let p;
    try {
      p = await tauriOpen({
        multiple: false,
        filters: [{ name: "图片", extensions: ["png", "jpg", "jpeg", "gif", "webp", "bmp"] }],
      });
    } catch (e) {
      return;
    }
    if (!p) return;
    try {
      const img = await tauriInvoke("read_image_base64", { path: p });
      pendingImageDataUrl = "data:" + img.mime + ";base64," + img.data;
      imagePickBtn.textContent = "已选择：" + p.split(/[\\/]/).pop();
    } catch (e) {
      uiAlert("读取图片失败：" + e);
    }
  });

  document.getElementById("image-ok").addEventListener("click", function () {
    const url = imageUrlInput.value.trim();
    // 对话框期间焦点在 <dialog> 里，选区已失效：必须先把焦点还回编辑器并恢复选区，
    // 否则 insertHTML 落到 body 或上一次的旧位置——表现为「选完图片什么都没插进去」。
    // 本地图片分支原先漏了这两步，只有 URL 分支有。
    function insertAtCursor(src) {
      editor.focus();
      restoreSelection();
      insertImage(src);
    }
    closeModal(imageDialog);
    if (pendingImageDataUrl) {
      if (!isSafeImage(pendingImageDataUrl)) {
        uiAlert("仅支持 png/jpeg/gif/webp/bmp 图片。");
        pendingImageDataUrl = null;
        imagePickBtn.textContent = "选择本地图片…";
        return;
      }
      insertAtCursor(pendingImageDataUrl);
      pendingImageDataUrl = null;
      imagePickBtn.textContent = "选择本地图片…";
    } else if (url) {
      if (!isSafeImage(url)) {
        uiAlert("图片地址需以 http(s):// 或受限的 data:image 开头，或使用本地上传。");
        return;
      }
      insertAtCursor(url);
    } else {
      uiAlert("请选择本地图片或填写图片 URL。");
    }
    resolveLocalImages(editor);
  });

  /* =====================================================================
   * 视频嵌入：本地视频转 base64 / 外链直链或嵌入页
   * ===================================================================== */
  const videoDialog = document.getElementById("video-dialog");
  const videoPickBtn = document.getElementById("video-pick");
  const videoUrlInput = document.getElementById("video-url");
  let pendingVideoDataUrl = null;

  function handleVideo() {
    saveSelection();
    videoUrlInput.value = "";
    pendingVideoDataUrl = null;
    videoPickBtn.textContent = "选择本地视频…";
    openModal(videoDialog);
  }

  videoPickBtn.addEventListener("click", async function () {
    if (!TAURI) {
      uiAlert("当前环境不支持选择本地视频，请填写视频链接。");
      return;
    }
    let p;
    try {
      p = await tauriOpen({
        multiple: false,
        filters: [{ name: "视频", extensions: ["mp4", "webm", "ogg", "ogv", "mov", "avi"] }],
      });
    } catch (e) { return; }
    if (!p) return;
    try {
      const v = await tauriInvoke("read_image_base64", { path: p });
      pendingVideoDataUrl = "data:" + v.mime + ";base64," + v.data;
      videoPickBtn.textContent = "已选择：" + p.split(/[\\/]/).pop();
    } catch (e) { uiAlert("读取视频失败：" + e); }
  });

  document.getElementById("video-ok").addEventListener("click", function () {
    const url = videoUrlInput.value.trim();
    closeModal(videoDialog);
    if (pendingVideoDataUrl) {
      if (!/^data:video\//i.test(pendingVideoDataUrl)) {
        uiAlert("仅支持常见视频格式。");
        pendingVideoDataUrl = null;
        videoPickBtn.textContent = "选择本地视频…";
        return;
      }
      insertVideo(pendingVideoDataUrl, true);
      pendingVideoDataUrl = null;
      videoPickBtn.textContent = "选择本地视频…";
    } else if (url) {
      if (!/^https?:/i.test(url)) {
        uiAlert("视频地址需以 http(s):// 开头，或使用本地上传。");
        return;
      }
      insertVideo(url, false);
    } else {
      uiAlert("请选择本地图片或填写视频链接。");
    }
  });

  function insertVideo(url, isData) {
    let html;
    if (isData) {
      html = '<video controls src="' + escapeAttr(url) + '"></video>';
    } else if (/\.(mp4|webm|ogg|ogv|mov|avi)(\?|#|$)/i.test(url)) {
      html = '<video controls src="' + escapeAttr(url) + '"></video>';
    } else {
      html = '<iframe src="' + escapeAttr(url) +
        '" width="640" height="360" frameborder="0" allowfullscreen allow="autoplay; encrypted-media"></iframe>';
    }
    insertHTML(html);
  }

  // 取消按钮：关闭其所在的 dialog（用 closest 而非写死，避免漏掉 video / toolbar-settings 等弹窗）
  document.querySelectorAll("[data-close]").forEach((btn) => {
    btn.addEventListener("click", function () {
      const modal = btn.closest("dialog");
      if (modal) closeModal(modal);
    });
  });

  [linkDialog, imageDialog, videoDialog, toolbarSettingsModal].forEach((modal) => {
    if (!modal) return;
    modal.addEventListener("click", function (e) {
      if (e.target === modal) closeModal(modal);
    });
  });

  /* =====================================================================
   * 媒体插入：表格 / 代码块 / 分割线
   * ===================================================================== */
  function buildTable(rows, cols) {
    let html = '<table><tbody>';
    for (let r = 0; r < rows; r++) {
      html += "<tr>";
      for (let c = 0; c < cols; c++) {
        html += "<td>&nbsp;</td>";
      }
      html += "</tr>";
    }
    html += "</tbody></table>";
    return html;
  }

  function insertTable() { insertHTML(buildTable(3, 3)); }
  function insertCodeBlock() { insertHTML('<pre><code>// 在此输入代码\n</code></pre>'); }
  function insertHr() { insertHTML("<hr>"); }

  /* =====================================================================
   * 表格行/列编辑：光标进入表格时显示浮动工具条，支持增/删 行、列
   * 依赖 serializeMarkdown 的 gfmTable 规则，改动可被写回 .md
   * ===================================================================== */
  const tableEditBar = document.createElement("div");
  tableEditBar.className = "table-edit-bar";
  tableEditBar.innerHTML =
    '<button data-tbl="row-above" data-tip="在上方插入行">＋行↑</button>' +
    '<button data-tbl="row-below" data-tip="在下方插入行">＋行↓</button>' +
    '<button data-tbl="row-del" data-tip="删除本行">－行</button>' +
    '<span class="sep"></span>' +
    '<button data-tbl="col-left" data-tip="在左侧插入列">＋列←</button>' +
    '<button data-tbl="col-right" data-tip="在右侧插入列">＋列→</button>' +
    '<button data-tbl="col-del" data-tip="删除本列">－列</button>';
  document.body.appendChild(tableEditBar);

  function cellFromSelection() {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return null;
    let n = sel.anchorNode;
    while (n && n.nodeType !== 1) n = n.parentNode;
    return n ? n.closest("td,th") : null;
  }

  function placeCaretIn(el) {
    if (!el) return;
    const r = document.createRange();
    r.selectNodeContents(el);
    r.collapse(true);
    const s = window.getSelection();
    s.removeAllRanges();
    s.addRange(r);
  }

  function tblInsertRow(offset) {
    const cell = cellFromSelection();
    if (!cell) return;
    const tr = cell.closest("tr");
    if (!tr || !tr.parentNode) return;
    const cols = tr.cells.length;
    const newTr = document.createElement("tr");
    for (let i = 0; i < cols; i++) newTr.appendChild(document.createElement("td"));
    tr.parentNode.insertBefore(newTr, offset < 0 ? tr : tr.nextSibling);
    placeCaretIn(newTr.cells[cell.cellIndex] || newTr.firstElementChild);
  }

  function tblDeleteRow() {
    const cell = cellFromSelection();
    if (!cell) return;
    const tr = cell.closest("tr");
    if (!tr || !tr.parentNode) return;
    if (tr.parentNode.querySelectorAll("tr").length <= 1) return; // 至少保留一行
    const idx = cell.cellIndex;
    const sib = tr.previousElementSibling || tr.nextElementSibling;
    tr.parentNode.removeChild(tr);
    if (sib) placeCaretIn(sib.cells[Math.min(idx, sib.cells.length - 1)] || sib);
  }

  function tblInsertCol(offset) {
    const cell = cellFromSelection();
    if (!cell) return;
    const table = cell.closest("table");
    if (!table) return;
    const idx = cell.cellIndex + (offset < 0 ? 0 : 1);
    const rows = table.rows;
    for (let i = 0; i < rows.length; i++) {
      const tr = rows[i];
      const isHeader = tr.parentElement.tagName === "THEAD" ||
        (i === 0 && !table.querySelector("thead"));
      const td = document.createElement(isHeader ? "th" : "td");
      if (idx >= tr.cells.length) tr.appendChild(td);
      else tr.insertBefore(td, tr.cells[idx]);
    }
    const row = cell.closest("tr");
    if (row && row.cells[idx]) placeCaretIn(row.cells[idx]);
  }

  function tblDeleteCol() {
    const cell = cellFromSelection();
    if (!cell) return;
    const table = cell.closest("table");
    if (!table) return;
    const idx = cell.cellIndex;
    const rows = table.rows;
    if (rows.length && rows[0].cells.length <= 1) return; // 至少保留一列
    for (let i = 0; i < rows.length; i++) {
      if (rows[i].cells[idx]) rows[i].deleteCell(idx);
    }
    const row = cell.closest("tr");
    if (row && row.cells.length) {
      const ni = Math.min(idx, row.cells.length - 1);
      placeCaretIn(row.cells[ni]);
    }
  }

  function updateTableEditBar() {
    const inMd = currentFile && currentFile.kind === "markdown";
    const cell = (editor && editor.isContentEditable && inMd) ? cellFromSelection() : null;
    tableEditBar.classList.toggle("show", !!cell);
  }

  tableEditBar.addEventListener("click", function (e) {
    const btn = e.target.closest("button[data-tbl]");
    if (!btn) return;
    switch (btn.getAttribute("data-tbl")) {
      case "row-above": tblInsertRow(-1); break;
      case "row-below": tblInsertRow(1); break;
      case "row-del": tblDeleteRow(); break;
      case "col-left": tblInsertCol(-1); break;
      case "col-right": tblInsertCol(1); break;
      case "col-del": tblDeleteCol(); break;
    }
    updateTableEditBar();
  });

  document.addEventListener("selectionchange", updateTableEditBar);

  /* =====================================================================
   * 表情输入（HTML / Markdown 工具栏）
   * ===================================================================== */
  const EMOJIS = [
    { e: "😀", k: "smile grin happy 笑" }, { e: "😁", k: "grin 大笑" }, { e: "😂", k: "joy lol 笑哭" },
    { e: "🤣", k: "rofl 笑翻" }, { e: "😊", k: "blush smile 微笑" }, { e: "😍", k: "heart eyes 爱" },
    { e: "😘", k: "kiss 飞吻" }, { e: "😎", k: "cool sunglasses 酷" }, { e: "🤔", k: "think 思考" },
    { e: "😅", k: "sweat 尴尬" }, { e: "😉", k: "wink 眨眼" }, { e: "🙂", k: "slight smile" },
    { e: "🙃", k: "upside down 倒脸" }, { e: "😴", k: "sleep 睡" }, { e: "😇", k: "angel 天使" },
    { e: "🥳", k: "party 庆祝" }, { e: "😢", k: "cry 哭" }, { e: "😭", k: "sob 大哭" },
    { e: "😡", k: "angry 生气" }, { e: "🤯", k: "mind blown 震惊" }, { e: "😱", k: "scream 尖叫" },
    { e: "🤗", k: "hug 拥抱" }, { e: "🤝", k: "handshake 握手" }, { e: "👍", k: "thumbs up 赞 好" },
    { e: "👎", k: "thumbs down 踩" }, { e: "👏", k: "clap 鼓掌" }, { e: "🙌", k: "raised hands 欢呼" },
    { e: "💪", k: "muscle 加油 强" }, { e: "🙏", k: "pray 拜托 谢谢" }, { e: "👌", k: "ok 好" },
    { e: "✌️", k: "victory peace 耶" }, { e: "🤞", k: "fingers crossed 好运" }, { e: "👋", k: "wave 你好 拜拜" },
    { e: "❤️", k: "heart 红心 爱" }, { e: "🧡", k: "orange heart" }, { e: "💛", k: "yellow heart" },
    { e: "💚", k: "green heart" }, { e: "💙", k: "blue heart" }, { e: "💜", k: "purple heart" },
    { e: "🖤", k: "black heart" }, { e: "💔", k: "broken heart" }, { e: "💯", k: "hundred 满分" },
    { e: "⭐", k: "star 星" }, { e: "🌟", k: "glowing star" }, { e: "✨", k: "sparkles 闪" },
    { e: "🔥", k: "fire 火 热" }, { e: "🌈", k: "rainbow 彩虹" }, { e: "☀️", k: "sun 太阳" },
    { e: "🌙", k: "moon 月亮" }, { e: "⚡", k: "lightning 闪电" }, { e: "❄️", k: "snow 雪" },
    { e: "🌸", k: "blossom 花" }, { e: "🌹", k: "rose 玫瑰" }, { e: "🍀", k: "clover 幸运" },
    { e: "🎉", k: "tada 庆祝" }, { e: "🎊", k: "confetti 庆祝" }, { e: "🎁", k: "gift 礼物" },
    { e: "🏆", k: "trophy 奖杯" }, { e: "💡", k: "bulb 想法 提示" }, { e: "📌", k: "pin 钉" },
    { e: "✅", k: "check 完成 对" }, { e: "❌", k: "cross 错 否" }, { e: "⚠️", k: "warning 警告" },
    { e: "❓", k: "question 问" }, { e: "❗", k: "exclamation 感叹" }, { e: "💬", k: "speech 评论" },
    { e: "📝", k: "memo 笔记 写" }, { e: "📌", k: "pushpin 标记" }, { e: "🔔", k: "bell 通知" },
    { e: "💰", k: "money 钱" }, { e: "💡", k: "idea 想法" }, { e: "🚀", k: "rocket 火箭 快" },
    { e: "⏰", k: "alarm 闹钟 时间" }, { e: "📅", k: "calendar 日历" }, { e: "🔍", k: "search 搜索" },
    { e: "💻", k: "laptop 电脑" }, { e: "📱", k: "phone 手机" }, { e: "📖", k: "book 书 读" },
    { e: "🍎", k: "apple 苹果" }, { e: "☕", k: "coffee 咖啡" }, { e: "🍺", k: "beer 啤酒" },
    { e: "🏠", k: "home 家" }, { e: "🌍", k: "earth 地球 全球" }, { e: "👀", k: "eyes 看" },
    { e: "🐱", k: "cat 猫" }, { e: "🐶", k: "dog 狗" }, { e: "🐰", k: "rabbit 兔" }, { e: "🐼", k: "panda 熊猫" },
  ];
  const emojiDialog = document.getElementById("emoji-dialog");

  function openEmojiDialog() {
    const grid = document.getElementById("emoji-grid");
    if (grid && !grid.dataset.built) { buildEmojiGrid(grid); grid.dataset.built = "1"; }
    if (emojiDialog) openModal(emojiDialog);
    const search = document.getElementById("emoji-search");
    if (search) { search.value = ""; filterEmoji(""); search.focus(); }
  }
  function buildEmojiGrid(grid) {
    EMOJIS.forEach(function (item) {
      const s = document.createElement("button");
      s.type = "button";
      s.className = "emoji-cell";
      s.textContent = item.e;
      s.dataset.k = item.k;
      s.dataset.tip = item.k; s.setAttribute('aria-label', item.k);
      s.addEventListener("click", function () {
        insertEmoji(item.e);
        if (emojiDialog) closeModal(emojiDialog);
      });
      grid.appendChild(s);
    });
  }
  function filterEmoji(q) {
    const grid = document.getElementById("emoji-grid");
    if (!grid) return;
    q = (q || "").trim().toLowerCase();
    grid.querySelectorAll(".emoji-cell").forEach(function (c) {
      const hit = !q || (c.dataset.k || "").toLowerCase().indexOf(q) >= 0 || c.textContent.indexOf(q) >= 0;
      c.style.display = hit ? "" : "none";
    });
  }
  function insertEmoji(ch) {
    if (sourceMode) insertAtCaretSource(ch);
    else insertAtCaretEditor(ch);
  }
  function insertAtCaretEditor(text) {
    editor.focus();
    const sel = window.getSelection();
    if (sel && sel.rangeCount && editor.contains(sel.anchorNode)) {
      const range = sel.getRangeAt(0);
      range.deleteContents();
      const node = document.createTextNode(text);
      range.insertNode(node);
      range.setStartAfter(node);
      range.collapse(true);
      sel.removeAllRanges();
      sel.addRange(range);
    } else {
      document.execCommand("insertText", false, text);
    }
    commitHistory();
    updatePlaceholder();
    scheduleAutosave();
    // 手动 DOM 插入不触发 input 事件，下面这些原本由 input 处理器负责的同步要补齐
    invalidateSplitMap();
    invalidateFind();
    refreshDirtyMark();
    scheduleStatus();
    if (currentFile && currentFile.kind === "markdown") scheduleOutline();
    if (splitMode) scheduleSyncEditorToSource(); // 手动 DOM 插入不触发 input，需显式同步
  }
  function insertAtCaretSource(text) {
    const s = sourceView.selectionStart || 0;
    const e = sourceView.selectionEnd || 0;
    const v = sourceView.value;
    sourceView.value = v.slice(0, s) + text + v.slice(e);
    const pos = s + text.length;
    sourceView.selectionStart = sourceView.selectionEnd = pos;
    // 同上：直接改 value 不触发 input，补齐失效与脏标记
    invalidateSplitMap();
    invalidateFind();
    refreshDirtyMark();
    scheduleAutosave();
    scheduleHighlight();
    scheduleStatus();
  }
  const emojiSearch = document.getElementById("emoji-search");
  if (emojiSearch) emojiSearch.addEventListener("input", function () { filterEmoji(emojiSearch.value); });

  /* =====================================================================
   * 导出与自动保存
   * ===================================================================== */
  function buildExportDocument() {
    const content = taskChipsToInputs(serializedEditorHtml(true));
    // 网页标题跟随当前文件名（无文件时退回"导出文档"）
    let pageTitle = "导出文档";
    if (currentFile && currentFile.path) {
      const _n = currentFile.path.split(/[\\/]/).pop() || "";
      const _stem = _n.replace(/\.[^.]+$/, "").trim();
      if (_stem) pageTitle = _stem;
    }
    /* 导出跟随「设置 → 编辑器」的排版：所见即所得。
       取绝对值，不乘 zoom —— 窗口缩放只影响屏幕，不该改变产出的字号； */
    const cfg = getConfig();
    const exSize = clampNum(cfg.editorFontSize, 12, 24, 16);
    const exLh = clampNum(cfg.editorLineHeight, 1.2, 2.2, 1.7);
    const exPara = clampNum(cfg.paraSpacing, 0.2, 1.2, 0.6);
    const exFont = fontStackOf("body", cfg.editorFontFamily)
      || '-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"Helvetica Neue",Arial,"PingFang SC","Microsoft YaHei",sans-serif';
    const exMono = fontStackOf("source", cfg.sourceFontFamily) || "Consolas,Menlo,monospace";
    return (
      '<!DOCTYPE html>\n' +
      '<html lang="zh-CN">\n' +
      "<head>\n" +
      '<meta charset="UTF-8">\n' +
      '<meta name="viewport" content="width=device-width, initial-scale=1.0">\n' +
      "<title>" + pageTitle + "</title>\n" +
      "<style>\n" +
      "  body{font-family:" + exFont + ";" +
      "font-size:" + exSize + "px;line-height:" + exLh + ";" +
      "color:#1f2937;max-width:800px;margin:40px auto;padding:0 20px;}\n" +
      "  h1,h2,h3,h4,h5,h6{line-height:1.3;margin:1.2em 0 .6em;}\n" +
      "  h1{font-size:2em;} h2{font-size:1.6em;} h3{font-size:1.3em;} h4{font-size:1.1em;}\n" +
      "  p{margin:" + exPara + "em 0;}\n" +
      "  a{color:#2563eb;}\n" +
      "  blockquote{border-left:4px solid #d1d5db;margin:1em 0;padding:.4em 1em;" +
      "color:#4b5563;background:#f9fafb;}\n" +
      "  code{background:#f3f4f6;padding:.15em .4em;border-radius:4px;" +
      "font-family:" + exMono + ";font-size:.9em;}\n" +
      "  pre{background:#f3f4f6;padding:12px;border-radius:6px;overflow:auto;" +
      "tab-size:" + clampNum(cfg.tabSize, 2, 8, 4) + ";}\n" +
      "  pre code{background:none;padding:0;}\n" +
      "  table{border-collapse:collapse;width:100%;margin:1em 0;}\n" +
      "  td,th{border:1px solid #d1d5db;padding:8px;}\n" +
      "  img{max-width:100%;height:auto;}\n" +
      "  hr{border:none;border-top:1px solid #d1d5db;margin:1.5em 0;}\n" +
      "  ul,ol{margin:" + exPara + "em 0;padding-left:1.6em;}\n" +
      "</style>\n" +
      "</head>\n" +
      "<body>\n" +
      content +
      "\n</body>\n</html>"
    );
  }

  /** 导出为自包含 HTML：在 Tauri 下走保存对话框+命令，确保真正落盘 */
  /* =====================================================================
   * 导出按钮下拉菜单：把「导出为网页」与「导出为图片」合并到一个入口
   *  - 点击主按钮弹出菜单；再次点击 / 点外部 / Esc 关闭
   * ===================================================================== */
  let exportMenuEl = null;
  let exportMenuBtnEl = null;
  function closeExportMenu() {
    if (exportMenuEl) { exportMenuEl.remove(); exportMenuEl = null; }
    exportMenuBtnEl = null;
    document.removeEventListener("click", onExportMenuOutside, true);
    document.removeEventListener("keydown", onExportMenuKey, true);
  }
  function onExportMenuOutside(e) {
    if (exportMenuEl && !exportMenuEl.contains(e.target) &&
        exportMenuBtnEl && !exportMenuBtnEl.contains(e.target)) {
      closeExportMenu();
    }
  }
  function onExportMenuKey(e) { if (e.key === "Escape") closeExportMenu(); }
  function toggleExportMenu(btn, e) {
    if (exportMenuEl) { closeExportMenu(); return; }
    if (e && e.stopPropagation) e.stopPropagation();
    exportMenuBtnEl = btn;
    const menu = document.createElement("div");
    menu.className = "tb-dropdown";
    menu.setAttribute("role", "menu");
    const items = [
      { label: "导出为网页", desc: "导出为 HTML 文件", fn: exportHTML },
      { label: "导出为图片", desc: "导出为 PNG / JPEG 长图", fn: openExportImage },
    ];
    items.forEach(function (it) {
      const row = document.createElement("button");
      row.type = "button";
      row.className = "tb-dropdown-item";
      row.setAttribute("role", "menuitem");
      row.innerHTML = '<span class="tb-dd-label">' + it.label + '</span>' +
                      '<span class="tb-dd-desc">' + it.desc + '</span>';
      row.addEventListener("click", function (ev) {
        ev.stopPropagation();
        closeExportMenu();
        it.fn();
      });
      menu.appendChild(row);
    });
    document.body.appendChild(menu);
    const r = btn.getBoundingClientRect();
    menu.style.left = Math.max(8, r.left) + "px";
    menu.style.top = (r.bottom + 4) + "px";
    exportMenuEl = menu;
    // 延迟注册外部点击/Esc 关闭，避免本次点击立即触发
    setTimeout(function () {
      document.addEventListener("click", onExportMenuOutside, true);
      document.addEventListener("keydown", onExportMenuKey, true);
    }, 0);
  }

  /* ---------- 「另存为」拆分按钮：主体=按默认编码另存，箭头=下拉选编码另存 ----------
   * 挂 body 根层 fixed（z60），不走 toolbar 的 stacking context（见 CSS 顶部层级规范）。 */
  let saveAsMenuEl = null;
  let saveAsMenuBtnEl = null;
  function closeSaveAsMenu() {
    if (saveAsMenuEl) { saveAsMenuEl.remove(); saveAsMenuEl = null; }
    saveAsMenuBtnEl = null;
    document.removeEventListener("click", onSaveAsMenuOutside, true);
    document.removeEventListener("keydown", onSaveAsMenuKey, true);
  }
  function onSaveAsMenuOutside(e) {
    if (saveAsMenuEl && !saveAsMenuEl.contains(e.target) &&
        saveAsMenuBtnEl && !saveAsMenuBtnEl.contains(e.target)) closeSaveAsMenu();
  }
  function onSaveAsMenuKey(e) { if (e.key === "Escape") closeSaveAsMenu(); }
  function toggleSaveAsMenu(btn, e) {
    if (saveAsMenuEl) { closeSaveAsMenu(); return; }
    if (exportMenuEl) closeExportMenu();   // 两个下拉互斥
    if (e && e.stopPropagation) e.stopPropagation();
    saveAsMenuBtnEl = btn;
    const menu = document.createElement("div");
    menu.className = "tb-dropdown";
    menu.setAttribute("role", "menu");
    // 只保留「更改编码另存」：按默认编码另存 = 直接点主按钮，菜单里再放一份是冗余。
    const items = [
      { label: "更改编码另存", desc: "先选编码 / BOM，再选路径", mode: "pick",
        fn: function () { saveFileAs({ pickEncoding: true, openInNewTab: true }); } },
    ];
    items.forEach(function (it) {
      const row = document.createElement("button");
      row.type = "button";
      row.className = "tb-dropdown-item";
      row.setAttribute("role", "menuitem");
      row.setAttribute("data-saveas-mode", it.mode);
      row.innerHTML = '<span class="tb-dd-label">' + it.label + '</span>' +
                      '<span class="tb-dd-desc">' + it.desc + '</span>';
      row.addEventListener("click", function (ev) {
        ev.stopPropagation();
        closeSaveAsMenu();
        it.fn();
      });
      menu.appendChild(row);
    });
    document.body.appendChild(menu);
    const r = btn.getBoundingClientRect();
    // 右对齐到按钮右边缘，避免菜单越出窗口右侧
    menu.style.left = Math.max(8, Math.min(r.right - 210, window.innerWidth - 220)) + "px";
    menu.style.top = (r.bottom + 4) + "px";
    saveAsMenuEl = menu;
    setTimeout(function () {
      document.addEventListener("click", onSaveAsMenuOutside, true);
      document.addEventListener("keydown", onSaveAsMenuKey, true);
    }, 0);
  }

  /** 导出图片弹窗里的限定大小预览缩略图（打开 / 切换格式或清晰度时刷新） */
  async function updateExportImagePreview() {
    const box = document.getElementById("md-img-preview");
    if (!box || !document.body.contains(box)) return; // 弹窗未开或已关，放弃
    const fmtSel = document.getElementById("md-img-format");
    const fmt = (fmtSel && fmtSel.value === "jpeg") ? "jpeg" : "png";
    const sc = parseFloat((document.getElementById("md-img-scale") || {}).value) || 2;
    const previewScale = Math.min(sc, 2); // 预览用上限清晰度，避免大文档卡顿
    box.innerHTML = '<span class="md-img-preview-hint">正在生成预览…</span>';
    try {
      const url = await renderEditorToImage(fmt, previewScale);
      if (!document.body.contains(box)) return;
      box.innerHTML = '<img alt="导出预览" src="' + url + '">';
    } catch (err) {
      if (!document.body.contains(box)) return;
      const msg = (err && err.message) ? err.message : String(err);
      box.innerHTML = '<span class="md-img-preview-hint">⚠ 无法预览：' + msg + '</span>';
    }
  }

  async function exportHTML() {
    await awaitLocalImages();
    const full = buildExportDocument();
    if (TAURI) {
      let path;
      try {
        path = await tauriSave({
          filters: [{ name: "HTML", extensions: ["html"] }],
        });
      } catch (e) {
        setStatus("导出失败：" + e, true);
        return;
      }
      if (!path) return;
      try {
        await tauriInvoke("save_file", { path, kind: "html", content: full });
        setStatus("已导出：" + path);
      } catch (e) {
        setStatus("导出失败：" + e, true);
      }
    } else {
      triggerDownload("document-" + fileStamp() + ".html", full, "text/html;charset=utf-8");
    }
  }

  /* =====================================================================
   * 导出为图片（PNG / JPEG）：把编辑器当前渲染结果栅格化为单张长图
   *  - 零依赖方案：用 SVG <foreignObject> 包裹「带内联样式的 HTML」，
   *    再以 Image 绘到 canvas，最后 toDataURL 落盘（与 PDF 图片导出同链路）
   *  - 适用于 Markdown / HTML 文档的当前渲染结果
   *  - 限制：foreignObject 内只能渲染"自包含"资源（data: URI 图片 /
   *    系统字体）。含外链图片会因跨域污染 canvas 而失败，已做提示
   * ===================================================================== */
  function dataURLToBytes(url) {
    const b64 = (url.split(",")[1]) || "";
    const bin = atob(b64);
    const len = bin.length;
    const arr = new Uint8Array(len);
    for (let i = 0; i < len; i++) arr[i] = bin.charCodeAt(i);
    return arr;
  }
  function bytesToB64(bytes) {
    let bin = "";
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(bin);
  }

  /** 把编辑器当前渲染结果栅格化为图片 data URL */
  async function renderEditorToImage(format, scale) {
    await awaitLocalImages();
    return new Promise(function (resolve, reject) {
      // 复用导出网页的样式与正文，保证"图"与"网页"视觉一致
      const docHtml = buildExportDocument();
      const tpl = document.implementation.createHTMLDocument("export");
      tpl.documentElement.innerHTML = docHtml;
      const styleText = tpl.querySelector("style") ? tpl.querySelector("style").textContent : "";
      const bodyHTML = tpl.body ? tpl.body.innerHTML : "";
      const WIDTH = 820;
      const holder = document.createElement("div");
      holder.style.cssText =
        "box-sizing:border-box;width:" + WIDTH + "px;padding:40px 44px;background:#ffffff;";
      holder.innerHTML = "<style>" + styleText + "</style>" + bodyHTML;

      // 离屏测量尺寸（定位放在 wrapper 上，避免污染序列化后的坐标）
      const wrapper = document.createElement("div");
      wrapper.style.cssText = "position:fixed;left:-100000px;top:0;width:" + WIDTH + "px;";
      wrapper.appendChild(holder);
      document.body.appendChild(wrapper);
      const w = Math.max(1, Math.ceil(holder.scrollWidth));
      const h = Math.max(1, Math.ceil(holder.scrollHeight));
      let xml;
      try { xml = new XMLSerializer().serializeToString(holder); }
      finally { document.body.removeChild(wrapper); }

      // 超大文档保护：限制画布像素总量，避免内存爆掉
      const MAXPX = 120000000; // 1.2 亿像素
      let sc = scale || 2;
      if (w * h * sc * sc > MAXPX) sc = Math.max(1, Math.floor(Math.sqrt(MAXPX / (w * h))));

      const svg =
        '<svg xmlns="http://www.w3.org/2000/svg" width="' + w + '" height="' + h + '">' +
        '<foreignObject x="0" y="0" width="' + w + '" height="' + h + '">' +
        xml +
        "</foreignObject></svg>";
      const url = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
      const canvas = document.createElement("canvas");
      canvas.width = Math.ceil(w * sc);
      canvas.height = Math.ceil(h * sc);
      const ctx = canvas.getContext("2d");
      if (format === "jpeg") { ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, canvas.width, canvas.height); }
      ctx.scale(sc, sc);
      const img = new Image();
      img.onload = function () {
        try {
          ctx.drawImage(img, 0, 0, w, h);
          const mime = format === "jpeg" ? "image/jpeg" : "image/png";
          resolve(canvas.toDataURL(mime, 0.92));
        } catch (e) { reject(e); }
      };
      img.onerror = function () {
        reject(new Error("图片渲染失败：可能包含外链图片或不受支持的样式"));
      };
      img.src = url;
    });
  }

  function openExportImage() {
    const d = document.getElementById("md-export-img-dialog");
    if (d) { openModal(d); updateExportImagePreview(); }
  }
  async function onExportImageOk() {
    const dlg = document.getElementById("md-export-img-dialog");
    if (dlg) closeModal(dlg);
    const fmtSel = document.getElementById("md-img-format");
    const fmt = (fmtSel && fmtSel.value === "jpeg") ? "jpeg" : "png";
    const sc = parseFloat((document.getElementById("md-img-scale") || {}).value) || 2;
    // 默认文件名：跟随当前文档名（无文件时退回 document）
    let stem = "document";
    if (currentFile && currentFile.path) {
      const n = currentFile.path.split(/[\\/]/).pop() || "";
      const s = n.replace(/\.[^.]+$/, "");
      if (s) stem = s;
    }
    const ext = fmt === "jpeg" ? "jpg" : "png";
    let path;
    try {
      path = await tauriSave({
        defaultPath: stem + "." + ext,
        filters: fmt === "jpeg"
          ? [{ name: "JPEG 图片", extensions: ["jpg", "jpeg"] }]
          : [{ name: "PNG 图片", extensions: ["png"] }],
      });
    } catch (e) { setStatus("导出图片失败：" + e, true); return; }
    if (!path) return;
    try {
      const dataUrl = await renderEditorToImage(fmt, sc);
      await tauriInvoke("save_file_bytes", { path: path, data: bytesToB64(dataURLToBytes(dataUrl)) });
      setStatus("已导出图片：" + path);
    } catch (e) {
      const msg = (e && e.message) ? e.message : String(e);
      setStatus("导出图片失败：" + msg, true);
    }
  }

  /* =====================================================================
   * Markdown 幻灯片演示（reveal.js，离线 vendored）
   *  - 仅对 Markdown 文档可用；按「独自成行的 ---」切分幻灯片
   *  - 每页用已 vendored 的 marked 预渲染（与编辑器预览一致），再交给 reveal 播放
   *  - 非破坏性：Esc / 退出按钮返回编辑器，不改源文件
   * ===================================================================== */
  const slidesOverlay = document.getElementById("slides-overlay");
  const slidesContainer = document.getElementById("slides-container");
  let slidesReady = false;
  let lastSlideMarkdown = "";

  /** Markdown → HTML（幻灯片渲染专用）。
   *  坑：vendored marked v4.3.0 导出的是对象（typeof === "object"，仅 .parse 等属性），
   *  直接 marked(str) 会抛 "marked is not a function" —— 曾让幻灯片 catch 后退化成
   *  显示 Markdown 源码（loadMarkdown 用 .parse 所以编辑器本身正常，极具迷惑性）。
   *  统一走此函数：优先 .parse → 退回直接调用 → 再退转义纯文本。 */
  function mdToHtml(md) {
    try {
      if (window.marked && typeof window.marked.parse === "function") return window.marked.parse(md);
      if (typeof window.marked === "function") return window.marked(md);
    } catch (e) { /* 落入下方纯文本分支 */ }
    return escapeHtml(md).replace(/\n/g, "<br>");
  }

  function splitSlides(md) {
    const lines = md.split(/\r?\n/);
    const chunks = [];
    let cur = [];
    for (let i = 0; i < lines.length; i++) {
      // 分隔线兼容 --- / *** / ___ 及带空格变体：幻灯片内容经 turndown 往返，
      // <hr> 会被序列化成 "* * *"，只认 "---" 会漏页（整篇挤成一页）
      if (/^\s*([-*_])(?:\s*\1){2,}\s*$/.test(lines[i])) { chunks.push(cur.join("\n")); cur = []; }
      else cur.push(lines[i]);
    }
    chunks.push(cur.join("\n"));
    const nonEmpty = chunks.filter(function (c) { return c.trim().length; });
    return nonEmpty.length ? nonEmpty : chunks;
  }

  function buildSlideSections(md) {
    if (!slidesContainer) return;
    const slides = splitSlides(md);
    slidesContainer.replaceChildren();
    slides.forEach(function (chunk) {
      const section = document.createElement("section");
      section.innerHTML = mdToHtml(chunk);
      slidesContainer.appendChild(section);
    });
    lastSlideMarkdown = md;
  }

  function updateSlideIndicator() {
    const ind = document.getElementById("slides-indicator");
    if (!ind || !window.Reveal) return;
    const idx = window.Reveal.getIndices ? window.Reveal.getIndices() : { h: 0 };
    const total = window.Reveal.getTotalSlides ? window.Reveal.getTotalSlides() : 1;
    ind.textContent = (idx.h + 1) + " / " + total;
  }

  async function presentSlides() {
    if (!currentFile || currentFile.kind !== "markdown") {
      showToast("幻灯片演示仅适用于 Markdown 文档", true);
      return;
    }
    const md = serializeMarkdown();
    if (!md || !md.trim()) { showToast("当前文档没有可演示的内容", true); return; }
    buildSlideSections(md);
    if (slidesOverlay) slidesOverlay.classList.remove("hidden");
    if (!window.Reveal) { showToast("演示组件未能加载（reveal.js 缺失）", true); return; }
    // reveal 初始化会给 <html> 加 reveal-full-page、给 body 加 reveal-viewport；
    // closeSlides 会移除它们（避免退出后应用留白底/锁滚动），重开时需补回
    document.documentElement.classList.add("reveal-full-page");
    document.body.classList.add("reveal-viewport");
    if (!slidesReady) {
      slidesReady = true;
      requestAnimationFrame(function () {
        const r = window.Reveal;
        r.initialize({
          hash: false, controls: true, progress: true,
          slideNumber: "c/t", center: true, transition: "slide",
          keyboard: true,
        });
        r.on("slidechanged", updateSlideIndicator);
        r.on("ready", updateSlideIndicator);
        updateSlideIndicator();
      });
    } else {
      window.Reveal.sync();
      window.Reveal.slide(0, 0);
      updateSlideIndicator();
    }
  }

  function closeSlides() {
    if (slidesOverlay) slidesOverlay.classList.add("hidden");
    // 移除 reveal 打在 html/body 上的类：否则退出演示后应用留白底（body 的
    // reveal-viewport 白底）且 html 被锁 overflow:hidden
    document.documentElement.classList.remove("reveal-full-page");
    document.body.classList.remove("reveal-viewport");
  }

  async function exportSlides() {
    if (!currentFile || currentFile.kind !== "markdown") {
      showToast("导出幻灯片仅适用于 Markdown 文档", true);
      return;
    }
    const md = lastSlideMarkdown || serializeMarkdown();
    const slides = splitSlides(md);
    let sectionsHtml = "";
    slides.forEach(function (chunk) {
      sectionsHtml += "<section>" + mdToHtml(chunk) + "</section>\n";
    });
    let revealCss = "", themeCss = "", revealJs = "";
    try {
      revealCss = await (await fetch("vendor/reveal/reveal.css")).text();
      themeCss = await (await fetch("vendor/reveal/theme/white.css")).text();
      revealJs = await (await fetch("vendor/reveal/reveal.js")).text();
    } catch (e) { /* 退化：保留相对引用，用户在原程序目录打开仍可用 */ }
    const title = (currentFile && currentFile.path) ? currentFile.path.split(/[\\/]/).pop() : "slides";
    const doc =
      '<!DOCTYPE html>\n<html lang="zh-CN">\n<head>\n<meta charset="utf-8">\n' +
      "<title>" + title + " - 幻灯片</title>\n" +
      "<style>\n" + revealCss + "\n" + themeCss + "\n" +
      ".reveal .slides section{text-align:left}\n" +
      "</style>\n</head>\n<body>\n" +
      '<div class="reveal"><div class="slides">\n' + sectionsHtml + "</div></div>\n" +
      "<script>" + revealJs + "<\/script>\n" +
      '<script>Reveal.initialize({slideNumber:"c/t",center:true,transition:"slide",controls:true,progress:true});<\/script>\n' +
      "</body>\n</html>";
    let path;
    try {
      path = await tauriSave({ filters: [{ name: "HTML 幻灯片", extensions: ["html"] }] });
    } catch (e) { showToast("已取消导出", false); return; }
    if (!path) return;
    try {
      await tauriInvoke("save_file", { path: path, kind: "html", content: doc });
      showToast("已导出幻灯片：" + path);
    } catch (e) { showToast("导出失败：" + e, true); }
  }

  // 演示态按钮绑定（一次性）
  const slidesPrev = document.getElementById("slides-prev");
  const slidesNext = document.getElementById("slides-next");
  const slidesClose = document.getElementById("slides-close");
  const slidesExport = document.getElementById("slides-export");
  if (slidesPrev) slidesPrev.addEventListener("click", function () { if (window.Reveal) window.Reveal.prev(); });
  if (slidesNext) slidesNext.addEventListener("click", function () { if (window.Reveal) window.Reveal.next(); });
  if (slidesClose) slidesClose.addEventListener("click", closeSlides);
  if (slidesExport) slidesExport.addEventListener("click", exportSlides);
  const mdExportImgOk = document.getElementById("md-export-img-ok");
  if (mdExportImgOk) mdExportImgOk.addEventListener("click", onExportImageOk);
  const mdImgFmt = document.getElementById("md-img-format");
  const mdImgScale = document.getElementById("md-img-scale");
  if (mdImgFmt) mdImgFmt.addEventListener("change", updateExportImagePreview);
  if (mdImgScale) { mdImgScale.addEventListener("input", updateExportImagePreview); mdImgScale.addEventListener("change", updateExportImagePreview); }
  // Esc 退出演示（捕获阶段拦截，避免 reveal 抢占）
  document.addEventListener("keydown", function (e) {
    if (slidesOverlay && !slidesOverlay.classList.contains("hidden") && e.key === "Escape") {
      e.preventDefault(); e.stopPropagation(); closeSlides();
    }
  }, true);

  async function clearDraft() {
    const ok = await uiConfirm("确定要清空当前内容吗？此操作不可撤销。");
    if (!ok) return;
    localStorage.removeItem(STORAGE_KEY);
    if (textMode && sourceView && !(currentFile && currentFile.readOnly)) {
      sourceView.value = "";
      refreshDirtyMark();
      sourceView.focus();
    } else {
      editor.replaceChildren();
    }
    history = [takeSnapshot()];
    historyIndex = 0;
    lastWasCommand = true;
    lastChangeTs = Date.now();
    updatePlaceholder();
    if (!textMode) editor.focus();
  }

  function scheduleAutosave() {
    // 多标签下 localStorage 单槽草稿会互相覆盖（且重启只恢复文件路径、不恢复未保存内容），
    // 故不再写入；未保存内容改由「关闭标签 / 关窗时在系统临时目录留副本」兜底。
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
  }

  /* =====================================================================
   * 本地文件：打开 / 保存（Tauri invoke + dialog）
   * ===================================================================== */
  function setStatus(msg, isError) {
    const el = document.getElementById("status");
    if (el) {
      el.textContent = msg || "";
      el.classList.toggle("status-error", !!isError);
    }
    if (msg) showToast(msg, isError);
  }

  /* 主程序（HTML/Markdown 编辑器）状态栏：字数 / 只读 / 光标位置。
   * 直接写 #status（不走 setStatus，避免每次输入都弹 Toast）。
   * PDF 模式下由 pdf.js 接管状态栏，这里直接返回。 */
  let statusTimer = null;
  /** 把光标前的纯文本换算为 1-based「行 / 字符」；忽略 \r，兼容 CRLF 文件。
   *  换行统计用 indexOf 逐段跳（native 扫描），避免大文件逐字符循环卡死主线程。
   *  @param {string} text 全文
   *  @param {number} [end] 只统计 [0,end)；传光标位置可免去 slice() 的大字符串拷贝 */
  function offsetToLineCol(text, end) {
    if (typeof end !== "number" || end < 0) end = text.length;
    if (end > text.length) end = text.length;
    if (end === 0) return { line: 1, col: 1 };
    let line = 1, pos = text.indexOf("\n");
    while (pos !== -1 && pos < end) { line++; pos = text.indexOf("\n", pos + 1); }
    const start = text.lastIndexOf("\n", end - 1) + 1;   // 当前行起点（最后换行之后）
    let col = 1;
    for (let i = start; i < end; i++) if (text.charCodeAt(i) !== 13) col++;
    return { line: line, col: col };
  }
  function updateEditorStatus() {
    if (window.__pdfActive || window.__epubActive) return;
    const el = document.getElementById("status");
    if (!el) return;
    const isText = !!(currentFile && currentFile.kind === "text");
    // 纯文本模式下内容在源码栏，富文本编辑区是空的
    const text = isText
      ? (sourceView ? sourceView.value : "")
      : (editor && editor.innerText ? editor.innerText : "");
    // 字数只需去空白后的长度：原先还跑 cjk/en 两次全量 match，但结果从未显示，
    // 对大文件是纯浪费（3.2MB × 2 次正则 + 大数组）。行列改由 offsetToLineCol 原生扫描。
    const chars = text.replace(/\s/g, "").length;
    let pos = "";
    try {
      let lc = null;
      // 纯文本 / 源码模式（含分栏焦点在源码栏）以 textarea 为准，其余以富文本选区为准
      const inSource = !!sourceView && (isText || sourceMode || isSourceFocused());
      if (inSource) {
        // 传 end 而非 slice()：避免为统计行列再拷贝一份大字符串
        lc = offsetToLineCol(sourceView.value, sourceView.selectionStart || 0);
      } else {
        const sel = window.getSelection();
        if (sel && sel.rangeCount && sel.anchorNode && editor.contains(sel.anchorNode)) {
          const range = sel.getRangeAt(0);
          const pre = range.cloneRange();
          pre.selectNodeContents(editor);
          pre.setEnd(range.endContainer, range.endOffset);
          lc = offsetToLineCol(pre.toString());
        }
      }
      if (lc) pos = "　行 " + lc.line + "，字符 " + lc.col;
    } catch (e) {}
    const ro = (currentFile && currentFile.readOnly) ? "　只读" : "";
    el.textContent = "字数 " + chars + ro + pos;
    el.classList.remove("status-error");
  }
  function scheduleStatus() {
    if (statusTimer) clearTimeout(statusTimer);
    statusTimer = setTimeout(updateEditorStatus, 150);
  }

  /* 顶部 Toast 提示：显示后自动隐藏，可点击关闭 */
  let toastTimer = null;
  function showToast(msg, isError) {
    const el = document.getElementById("toast");
    if (!el) return;
    el.textContent = msg || "";
    el.classList.toggle("toast-error", !!isError);
    el.classList.add("show");
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove("show"); }, 2600);
  }

  /* =====================================================================
   * 打开大文件的加载提示
   * 慢在两处：① IPC 读取/传输（await 期间浏览器空闲，但界面毫无变化）；
   *          ② 读回后的同步渲染（塞 textarea + 快照 + 字数统计，主线程被占满）。
   * 遮罩必须在读取「前」就 schedule（覆盖①），并在同步渲染「前」await 一帧真正
   * 绘制出来（覆盖②）——否则同步代码占满主线程，遮罩即使 .classList 去掉也画不出。
   * 延迟 LARGE_OPEN_DELAY 显示：小文件秒开不闪，慢/大文件才出现。
   * ===================================================================== */
  const LARGE_OPEN_BYTES = 512 * 1024;   // ≥0.5MB 视为大文件
  const LARGE_OPEN_DELAY = 160;          // 超过此毫秒数才亮遮罩，避免秒开闪烁
  let openLoadingTimer = null;
  let openLoadingShown = false;

  function clearOpenLoading() {
    if (openLoadingTimer) { clearTimeout(openLoadingTimer); openLoadingTimer = null; }
    const el = document.getElementById("open-loading");
    if (el) el.classList.add("hidden");
    openLoadingShown = false;
  }
  function showOpenLoadingNow(msg) {
    if (openLoadingTimer) { clearTimeout(openLoadingTimer); openLoadingTimer = null; }
    const txt = document.getElementById("open-loading-text");
    if (txt && msg) txt.textContent = msg;
    const el = document.getElementById("open-loading");
    if (el) el.classList.remove("hidden");
    openLoadingShown = true;
  }
  /** 读取前调用：延迟 LARGE_OPEN_DELAY 后才亮遮罩 */
  function scheduleOpenLoading(msg) {
    clearOpenLoading();
    openLoadingTimer = setTimeout(function () { showOpenLoadingNow(msg); }, LARGE_OPEN_DELAY);
  }
  /** 让浏览器真正绘制一帧（双 rAF），同步渲染前的最后一口气。
   *  兜底 setTimeout：窗口最小化/后台时 rAF 暂停，不能让打开流程永久卡死。 */
  function nextPaint() {
    return new Promise(function (resolve) {
      let done = false;
      const finish = function () { if (!done) { done = true; resolve(); } };
      requestAnimationFrame(function () { requestAnimationFrame(finish); });
      setTimeout(finish, 120);
    });
  }
  /** 统计换行符行数（O(n)，不建数组） */
  function countLines(s) {
    let n = 1;
    for (let i = 0; i < s.length; i++) if (s.charCodeAt(i) === 10) n++;
    return n;
  }
  /** 字节数按 UTF-8 计（中文 3 字节），比字符数更贴近文件大小 */
  function formatBytes(n) {
    if (n >= 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + " MB";
    if (n >= 1024) return (n / 1024).toFixed(0) + " KB";
    return n + " B";
  }

  /** 递归移除所有 on* 事件处理属性（防 XSS） */
  function stripOnAttributes(root) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT, null);
    const toStrip = [];
    let node;
    while ((node = walker.nextNode())) {
      const attrs = node.attributes;
      for (let i = 0; i < attrs.length; i++) {
        if (/^on/i.test(attrs[i].name)) toStrip.push([node, attrs[i].name]);
      }
    }
    toStrip.forEach(function (pair) { pair[0].removeAttribute(pair[1]); });
  }

  /** 将 HTML 文本中的 <style> 注入页面，使编辑区所见即所得 */
  /** 把页面 CSS 限制到编辑区内（防止 body / * / #toolbar 等全局选择器污染整个应用外壳）。
    用浏览器原生 CSSOM 解析后改写选择器，相比 @scope 能正确处理 @media/@keyframes/@font-face/@layer 等顶层规则；
    解析失败则回退为原样注入（不阻断编辑）。 */
  function scopeCss(rawCss) {
    const css = String(rawCss || "");
    if (!css.trim()) return css;
    const style = document.createElement("style");
    document.head.appendChild(style);
    style.textContent = css;
    let out = "", imports = "";
    try {
      const sheet = style.sheet;
      if (!sheet) throw new Error("no sheet");
      const rules = sheet.cssRules;
      for (let i = 0; i < rules.length; i++) {
        const rule = rules[i];
        const t = rule.type;
        if (t === CSSRule.STYLE_RULE) {
          out += prefixSelector(rule.selectorText) + " { " + rule.style.cssText + " }\n";
        } else if (rule.cssRules &&
                   t !== CSSRule.KEYFRAMES_RULE &&
                   t !== CSSRule.FONT_FACE_RULE) {
          // 分组型 at-rule（@media / @supports / @container / @layer / 嵌套等）：
          // 递归改写内层选择器，外层用 cssText 的头部原样保留。
          let inner = "";
          for (let j = 0; j < rule.cssRules.length; j++) {
            inner += serializeScopedRule(rule.cssRules[j]) + "\n";
          }
          const head = rule.cssText.slice(0, rule.cssText.indexOf("{")).trim();
          out += head + " {\n" + inner + "}\n";
        } else {
          // @import / @charset / @font-face / @keyframes 等：保持原样（全局、无害）。
          // @import / @charset 必须位于样式表顶部，单独前置。
          const txt = rule.cssText;
          if (/^@import/i.test(txt) || /^@charset/i.test(txt)) imports += txt + "\n";
          else out += txt + "\n";
        }
      }
    } catch (e) {
      document.head.removeChild(style);
      return css; // 解析失败：回退原样注入
    }
    document.head.removeChild(style);
    return imports + out;
  }

  function serializeScopedRule(rule) {
    if (rule.type === CSSRule.STYLE_RULE) {
      return prefixSelector(rule.selectorText) + " { " + rule.style.cssText + " }";
    }
    if (rule.cssRules && rule.type !== CSSRule.KEYFRAMES_RULE && rule.type !== CSSRule.FONT_FACE_RULE) {
      let inner = "";
      for (let j = 0; j < rule.cssRules.length; j++) inner += serializeScopedRule(rule.cssRules[j]) + "\n";
      const head = rule.cssText.slice(0, rule.cssText.indexOf("{")).trim();
      return head + " {\n" + inner + "}";
    }
    return rule.cssText; // @keyframes / @font-face 等保持原样
  }

  function prefixSelector(sel) {
    return sel.split(",").map(function (s) {
      s = s.trim();
      if (!s) return s;
      // html / :root / * 等文档级选择器加了 #editor 前缀也不会匹配（编辑区内无这些元素），
      // 自然失效、不污染应用；标签 / 类 / id 选择器则被锁定在 #editor 内。
      return "#editor " + s;
    }).join(", ");
  }

  function injectFileStyle(root) {
    const old = document.getElementById("file-style");
    if (old) old.remove();
    if (!root) return;
    let css = "";
    // 同时扫描 head 与 body 内嵌的 <style>/<link>，避免 body 内样式绕过隔离泄漏到应用外壳
    root.querySelectorAll("style, link[rel='stylesheet']").forEach(function (s) {
      css += (s.textContent || "") + "\n";
      s.remove();
    });
    if (!css.trim()) return;
    // 页面 CSS 经选择器前缀改写锁在 #editor 内，杜绝全局选择器污染应用外壳；
    // 弹窗/遮罩覆盖菜单的问题另由 .editor 的 `contain: paint` 解决。
    const scoped = scopeCss(css);
    const el = document.createElement("style");
    el.id = "file-style";
    el.textContent = scoped;
    document.head.appendChild(el);
  }

  /** 解析并加载 HTML 文本到编辑区（剥离 script/on*，保留样式与标题） */
  function loadHtmlDocument(text) {
    editor.contentEditable = "true";
    closeMdOutline();
    const doc = new DOMParser().parseFromString(text, "text/html");
    doc.querySelectorAll("script").forEach(function (s) { s.remove(); });
    stripOnAttributes(doc.documentElement);
    loadedHead = doc.head ? doc.head.innerHTML : "";
    loadedTitle = doc.title || "";
    injectFileStyle(doc.documentElement);   // 全文档(head+body)样式限定到 #editor，含 body 内嵌 <style>
    if (loadedTitle) setDocTitle(loadedTitle);
    editor.innerHTML = doc.body ? doc.body.innerHTML : "";
    history = [takeSnapshot()];
    historyIndex = 0;
    lastWasCommand = true;
    lastChangeTs = Date.now();
    updatePlaceholder();
    updateToolbarState();
    resolveLocalImages(editor);
    scheduleAutosave();
  }

  /** 把任意 HTML 字符串净化（去 script / on*）后返回 body 内部 HTML */
  function sanitizeHtmlString(html) {
    const doc = new DOMParser().parseFromString(html, "text/html");
    doc.querySelectorAll("script").forEach(function (s) { s.remove(); });
    stripOnAttributes(doc.documentElement);
    return doc.body ? doc.body.innerHTML : "";
  }

  /** 加载 Markdown 文本：marked 渲染为 HTML 后净化注入编辑区 */
  /** 加载 SVG 文件：左侧 editor 作为只读预览，右侧 source-view 作为可编辑源码，默认进入分栏 */
  function loadSvg(svgText) {
    editor.contentEditable = "false"; // 预览只读，编辑在右侧源码区进行
    closeMdOutline();
    // 内联渲染（保留动画/渐变等）：SVG 内嵌 <style>/<link> 经 injectFileStyle 限定到 #editor 防泄漏，其余交给 contenteditable
    const svgDoc = new DOMParser().parseFromString(svgText, "text/html");
    svgDoc.querySelectorAll("script").forEach(function (s) { s.remove(); });
    stripOnAttributes(svgDoc.documentElement);
    injectFileStyle(svgDoc.documentElement);
    editor.innerHTML = svgDoc.body ? svgDoc.body.innerHTML : "";
    sourceView.value = svgText;
    enterSplitMode();
    updatePlaceholder();
    updateToolbarState();
  }

  /* =====================================================================
   * JSON 表格视图（kind:"json"）
   * ---------------------------------------------------------------------
   * 设计（2026-10-27 与用户定稿）：
   *  - 单一真相源 = 解析后的对象树 currentJson；表格只是它的视图，单元格
   *    带 data-path（\x1f 分段，key 含 . 也不会误分段）定位树节点。
   *  - 右侧源码栏 = 原始 JSON 文本（"源码即真相"，与 SVG 同款签名语义）：
   *    打开时原样保留（不重排版，避免"打开即脏"）；保存写回该文本。
   *  - 双击叶子单元格（string/number/boolean）编辑 → 严格保原类型改树 →
   *    序列化回写源码栏；嵌套 object/array 与 null 只读（走原文改）。
   *  - 无结构性编辑（不增删行/列/key），确保不丢信息。
   * ===================================================================== */
  let currentJson = null;
  let jsonOk = false;
  /** 原文含行注释、块注释或尾逗号：表格只读，避免整篇重排把注释冲掉 */
  let jsonHasComments = false;
  const JSON_PATH_SEP = "\x1f";

  /** 去掉 JSON 文本里的 // 与块注释（字符串内部原样保留）。
   *  只用于生成「可解析副本」，原文不动——保存仍写回带注释的 sourceView.value。 */
  function stripJsonComments(text) {
    let out = "", i = 0, inStr = false, esc = false;
    while (i < text.length) {
      const c = text[i], n = text[i + 1];
      if (inStr) {
        out += c;
        if (esc) esc = false;
        else if (c === "\\") esc = true;
        else if (c === '"') inStr = false;
        i++; continue;
      }
      if (c === '"') { inStr = true; out += c; i++; continue; }
      if (c === "/" && n === "/") { while (i < text.length && text[i] !== "\n") i++; continue; }
      if (c === "/" && n === "*") {
        i += 2;
        while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i++;
        i += 2; continue;
      }
      out += c; i++;
    }
    return out;
  }

  /** 去掉对象 / 数组末尾多余的逗号（字符串内部原样保留） */
  function stripJsonTrailingCommas(text) {
    let out = "", i = 0, inStr = false, esc = false;
    while (i < text.length) {
      const c = text[i];
      if (inStr) {
        out += c;
        if (esc) esc = false;
        else if (c === "\\") esc = true;
        else if (c === '"') inStr = false;
        i++; continue;
      }
      if (c === '"') { inStr = true; out += c; i++; continue; }
      if (c === ",") {
        let j = i + 1;
        while (j < text.length && /\s/.test(text[j])) j++;
        if (text[j] === "}" || text[j] === "]") { i++; continue; }
      }
      out += c; i++;
    }
    return out;
  }

  /** JSON / JSONC 容错解析：先按严格 JSON，失败再剥注释与尾逗号重试。
   *  返回 { ok, data, error, hadComments }；hadComments 用于决定表格能否改值。 */
  function parseJsonLoose(raw) {
    try { return { ok: true, data: JSON.parse(raw), error: null, hadComments: false }; }
    catch (e) {
      const noComment = stripJsonComments(raw);
      const relaxed = stripJsonTrailingCommas(noComment);
      if (relaxed === raw) return { ok: false, data: null, error: e, hadComments: false };
      try { return { ok: true, data: JSON.parse(relaxed), error: null, hadComments: true }; }
      catch (e2) { return { ok: false, data: null, error: e2, hadComments: true }; }
    }
  }

  /** 按路径取值；path 段为 \x1f 分隔，数字段表示数组下标 */
  function jsonGetByPath(obj, path) {
    let cur = obj;
    const segs = String(path).split(JSON_PATH_SEP);
    for (let i = 0; i < segs.length; i++) {
      if (cur === null || typeof cur !== "object") return undefined;
      cur = Array.isArray(cur) ? cur[Number(segs[i])] : cur[segs[i]];
    }
    return cur;
  }

  /** 按路径写值（路径由渲染时生成，中间节点必然存在） */
  function jsonSetByPath(obj, path, value) {
    const segs = String(path).split(JSON_PATH_SEP);
    let cur = obj;
    for (let i = 0; i < segs.length - 1; i++) {
      cur = Array.isArray(cur) ? cur[Number(segs[i])] : cur[segs[i]];
      if (cur === null || typeof cur !== "object") return false;
    }
    const last = segs[segs.length - 1];
    if (Array.isArray(cur)) cur[Number(last)] = value;
    else cur[last] = value;
    return true;
  }

  /** 嵌套值单元格预览（紧凑 JSON，超长截断） */
  function jsonPreview(v) {
    let s;
    try { s = JSON.stringify(v); } catch (e) { s = String(v); }
    if (s.length > 80) s = s.slice(0, 77) + "…";
    return s;
  }

  /** 单元格 HTML：叶子带 data-path 可编辑；嵌套/null 只读 */
  function jsonCellHtml(v, path, missing) {
    if (missing) return '<td class="json-cell json-missing"></td>';
    const t = v === null ? "null" : typeof v;
    if (t === "object") {
      return '<td class="json-cell json-nested" data-nested="1" title="嵌套值请在右侧原文中修改">' + escapeHtml(jsonPreview(v)) + "</td>";
    }
    const editable = (t === "string" || t === "number" || t === "boolean")
      ? ' data-path="' + escapeHtml(path) + '"' : "";
    const tip = t === "null" ? ' title="null 值请在右侧原文中修改"' : "";
    return '<td class="json-cell json-' + t + '"' + editable + tip + ">" + escapeHtml(t === "string" ? v : String(v)) + "</td>";
  }

  /** 对象表格：行 = 数组元素（或单对象），列 = key 并集（按首次出现顺序） */
  function jsonObjTable(rows, single) {
    const cols = [];
    const seen = {};
    rows.forEach(function (r) {
      Object.keys(r).forEach(function (k) { if (!seen[k]) { seen[k] = true; cols.push(k); } });
    });
    let h = '<table class="json-table"><thead><tr>';
    if (!single) h += '<th class="json-idx">#</th>';
    cols.forEach(function (k) { h += "<th>" + escapeHtml(k) + "</th>"; });
    h += "</tr></thead><tbody>";
    rows.forEach(function (r, i) {
      h += "<tr>";
      if (!single) h += '<td class="json-idx">' + (i + 1) + "</td>";
      cols.forEach(function (k) {
        const has = Object.prototype.hasOwnProperty.call(r, k);
        const path = single ? k : (String(i) + JSON_PATH_SEP + k);
        h += jsonCellHtml(r[k], path, !has);
      });
      h += "</tr>";
    });
    return h + "</tbody></table>";
  }

  /** 标量/混合数组 → 两列列表（# / 值），叶子值仍可编辑 */
  function jsonScalarList(arr) {
    let h = '<table class="json-table json-list"><thead><tr><th class="json-idx">#</th><th>值</th></tr></thead><tbody>';
    arr.forEach(function (v, i) {
      h += '<tr><td class="json-idx">' + (i + 1) + "</td>" + jsonCellHtml(v, String(i), false) + "</tr>";
    });
    return h + "</tbody></table>";
  }

  /** 智能识别根结构并渲染 */
  function renderJsonView(data) {
    if (Array.isArray(data)) {
      if (!data.length) return '<div class="json-scalar json-empty">（空数组）</div>';
      const allObj = data.every(function (x) { return x && typeof x === "object" && !Array.isArray(x); });
      if (allObj) return jsonObjTable(data, false);
      return jsonScalarList(data);
    }
    if (data && typeof data === "object") return jsonObjTable([data], true);
    return '<div class="json-scalar">' + escapeHtml(JSON.stringify(data)) + "</div>";
  }

  /** 按当前树重渲染表格（单元格编辑 / 源码回填后调用） */
  function renderJsonTable() {
    if (!jsonOk) return;
    editor.innerHTML = renderJsonView(currentJson);
  }

  /** JSON 文档加载：渲染表格 + 右侧原文分栏（解析失败时给出可修正的原文视图） */
  function loadJson(raw) {
    editor.contentEditable = "false";
    closeMdOutline();
    const parsed = parseJsonLoose(raw);
    if (!parsed.ok) {
      jsonOk = false;
      jsonHasComments = false;
      currentJson = null;
      const msg = String((parsed.error && parsed.error.message) || parsed.error);
      editor.innerHTML = '<div class="json-error">⚠️ JSON 解析失败（' + escapeHtml(msg) + '）<br>请在右侧原文中修正后保存。</div>';
      sourceView.value = raw;
      enterSplitMode();
      updatePlaceholder();
      updateToolbarState();
      setStatus("JSON 解析失败，请在右侧原文修正", true);
      return;
    }
    jsonOk = true;
    jsonHasComments = parsed.hadComments;
    currentJson = parsed.data;
    editor.innerHTML = renderJsonView(parsed.data);
    sourceView.value = raw;   // 原样保留：与 contentSignature（源码即真相）一致，打开不误报脏
    enterSplitMode();
    updatePlaceholder();
    updateToolbarState();
    if (jsonHasComments) {
      // 注释 / 尾逗号不合严格 JSON 语法：能看能改原文，但不做表格改值，
      // 否则整篇 JSON.stringify 会把注释和用户排版一起冲掉。
      setStatus("已按 JSONC 打开：原文含注释，改值请在右侧原文进行");
    }
  }

  /* =====================================================================
   * 纯文本模式（kind:"text"）
   * ---------------------------------------------------------------------
   * 纯文本不进 WYSIWYG：常驻全屏原文栏（复用 .editor-wrap.source 布局，以及
   * sourceMode 现成的撤销栈 / 脏标记 / 查找 / 自动换行），保存时把
   * sourceView.value 原样写回，不套 HTML 文档骨架。
   * 未知后缀文本：经二进制嗅探通过后按 "text" 打开，可编辑、可写回原文件（不抢系统关联）。
   * ===================================================================== */
  function loadTextFile(res) {
    if (splitMode) exitSplitMode();
    // 全新加载先回到用户的全局换行偏好，避免上一个大文档临时关掉的换行被继承到本文件
    softWrap = getConfig().softWrap !== false;
    sourceView.wrap = softWrap ? "soft" : "off";
    sourceView.classList.toggle("wrap-off", !softWrap);
    // Rust 序列化为 snake_case（read_only），另存为重载时传的是 readOnly，两者都兼容
    const ro = !!(res.readOnly || res.read_only);
    editor.contentEditable = "false";
    closeMdOutline();
    if (editorWrap) editorWrap.classList.add("source");
    toolbar.classList.add("text-mode");
    editor.style.display = "none";
    sourceView.style.display = "block";
    sourceView.value = res.content;
    sourceView.readOnly = ro;
    // 超大文本默认关软换行：行高固定 → CM6 高度估算精准，长滚动条拖动跟手。
    // 只作用于当前文档（softWrap 随标签快照保存/恢复），不写全局配置、不影响其它文件。
    const lineCount = res.content.split("\n").length;
    if (lineCount >= AUTO_NOWRAP_LINES) {
      softWrap = false;
      sourceView.wrap = "off";
      sourceView.classList.add("wrap-off");
      const swb = toolbar.querySelector('[data-action="softwrap"]');
      if (swb) swb.classList.remove("active");
    }
    // 超大文档预热 CM6 行高测量：让总高度尽早收敛，滚动条拖动不漂移。
    // 让出一帧确保 value/wrap 都已落到 CM6，再启动分批预热。
    if (lineCount >= AUTO_NOWRAP_LINES / 2 && typeof window.__CM6_WARM_HEIGHTS__ === "function") {
      setTimeout(function () { window.__CM6_WARM_HEIGHTS__(); }, 0);
    }
    sourceMode = true;
    textMode = true;
    sourceFind = null;
    history = [takeSnapshot()];
    historyIndex = 0;
    lastWasCommand = true;
    lastChangeTs = Date.now();
    updatePlaceholder();
    updateToolbarState();
    sourceView.focus();
    scheduleStatus();
    setStatus(ro
      ? "只读预览：该文件不可直接写回，可用「另存为」保存副本"
      : "已打开文本文件，保存会保留原编码与换行");
  }

  /** 退出纯文本模式（切换到其它文档前调用） */
  function exitTextMode() {
    if (!textMode) return;
    textMode = false;
    toolbar.classList.remove("text-mode");
    sourceView.readOnly = false;
    // applySourceToEditor 对 text 是 no-op，这里借 exitSourceMode 清理显示状态与 sourceMode
    exitSourceMode();
  }

  /** JSON 表格：双击叶子单元格进入编辑（严格保原类型） */
  function onJsonCellDbl(e) {
    if (!currentFile || currentFile.kind !== "json" || !jsonOk) return;
    const td = e.target.closest("td.json-cell[data-path]");
    if (!td || td.dataset.nested || td.querySelector("input,select")) return;
    if (jsonHasComments) {
      setStatus("原文含注释：请在右侧原文中修改，表格改值会重排并丢掉注释", true);
      return;
    }
    const path = td.dataset.path;
    const val = jsonGetByPath(currentJson, path);
    const type = val === null ? "null" : typeof val;
    if (type !== "string" && type !== "number" && type !== "boolean") {
      setStatus("嵌套 / null 值请在右侧原文中修改", true);
      return;
    }
    let input;
    if (type === "boolean") {
      input = document.createElement("select");
      input.innerHTML = '<option value="true">true</option><option value="false">false</option>';
      input.value = String(val);
    } else {
      input = document.createElement("input");
      if (type === "number") { input.type = "number"; input.step = "any"; }
      input.value = val;
    }
    td.textContent = "";
    td.appendChild(input);
    input.focus();
    if (input.select) input.select();
    let done = false;
    const commit = function () {
      if (done) return;
      done = true;
      let nv;
      if (type === "boolean") nv = input.value === "true";
      else if (type === "number") {
        nv = Number(input.value);
        if (input.value.trim() === "" || !isFinite(nv)) { renderJsonTable(); setStatus("请输入有效数字", true); return; }
      } else {
        nv = input.value;
        if (nv === val) { renderJsonTable(); return; }   // 字符串未改动：还原（避免 input 吃掉换行）
      }
      jsonSetByPath(currentJson, path, nv);
      sourceView.value = JSON.stringify(currentJson, null, 2);   // 源码 = 真相，同步回写
      renderJsonTable();
      refreshDirtyMark();
    };
    const cancel = function () {
      if (done) return;
      done = true;
      renderJsonTable();   // 还原显示
    };
    input.addEventListener("blur", commit);
    input.addEventListener("keydown", function (ev) {
      if (ev.key === "Enter") { ev.preventDefault(); if (ev.isComposing || ev.keyCode === 229) return; input.blur(); }
      else if (ev.key === "Escape") { ev.preventDefault(); cancel(); }
    });
  }

  /** 配置 marked：屏蔽 GFM 删除线对 ~ 的误判。
      医学/科学文本常用 ~ 表示“约/范围”（如 1.2~1.5 cm），同一段落出现两处 ~ 时，
      marked 的 ~~ 删除线会把中间整段渲染成 <del>，导致正常内容被加删除线。
      用 inline 扩展把 ~ 当作普通字符，彻底规避误删；标题/加粗/代码/表格等不受影响。 */
  let markedConfigured = false;
  function applyMarkedConfig() {
    if (markedConfigured) return;
    if (!window.marked || !window.marked.use) return;
    window.marked.use({
      extensions: [{
        name: "notilde",
        level: "inline",
        start: function (src) { const i = src.indexOf("~"); return i < 0 ? undefined : i; },
        tokenizer: function (src) {
          const m = /^~+/.exec(src);
          if (m) return { type: "notilde", raw: m[0], text: m[0] };
          return false;
        },
        renderer: function (token) { return token.text; }
      }],
      /* fenced code 语法高亮：用已 vendor 的 highlight.js v11，按 info string 选语言；
         未标注语言时 highlightAuto 兜底，解析失败一律回落纯文本转义，不影响保真。
         class 里的 language-xxx 会被 turndown 读回 ```xxx，往返不丢信息。 */
      renderer: {
        code: function (code, infostring, escaped) {
          const text = String(code == null ? "" : code);
          const tag = String(infostring || "").trim().split(/\s+/)[0].toLowerCase();
          let body;
          try {
            const h = window.hljs;
            if (h && tag && h.getLanguage(tag)) {
              body = h.highlight(text, { language: tag, ignoreIllegals: true }).value;
            } else if (h) {
              body = h.highlightAuto(text).value;
            } else {
              body = escapeHtml(text);
            }
          } catch (e) {
            body = escapeHtml(text);
          }
          return '<pre><code class="hljs' + (tag ? " language-" + escapeHtml(tag) : "")
            + '">' + body + "\n</code></pre>";
        }
      }
    });
    markedConfigured = true;
  }

  function loadMarkdown(mdText, resetHistory) {
    if (resetHistory === undefined) resetHistory = true;
    editor.contentEditable = "true";
    let html;
    try {
      const parsed = (window.marked && window.marked.parse)
        ? window.marked.parse(mdText)
        : window.marked(mdText);
      html = sanitizeHtmlString(parsed);
    } catch (e) {
      html = escapeHtml(mdText).replace(/\n/g, "<br>");
    }
    editor.innerHTML = html;
    refreshAfterRender();
    resolveLocalImages(editor);
    scheduleOutline();
    loadedHead = "";
    loadedTitle = "";
    setDocTitle("墨笺");
    if (resetHistory) {
      // 打开文件 / 跨格式重载 / 源码→可视化：重置撤销栈，当前内容作为首个快照
      history = [takeSnapshot()];
      historyIndex = 0;
    }
    // 注意：分栏“右源码→左渲染”同步时传 resetHistory=false，历史由调用方追加，
    // 否则 loadMarkdown 会清空撤销栈，导致分栏下在右侧源码栏编辑后左侧撤销/重做失效。
    lastWasCommand = true;
    lastChangeTs = Date.now();
    updatePlaceholder();
    updateToolbarState();
    scheduleAutosave();
    scheduleEditorGutter(true);
  }

  /** 把 <table> 序列化为 GFM 表格（| a | b |\n|---|---|）。turndown 核心不支持表格，
      不注册此规则则保存时表格结构会被压成零散文本、丢失行列关系。 */
  function tableToMd(node) {
    const rows = Array.prototype.slice.call(node.rows || []);
    if (!rows.length) return "";
    const clean = function (cell) {
      return (cell.textContent || "").replace(/\r?\n/g, " ").replace(/\|/g, "\\|").trim();
    };
    const numCols = rows.reduce(function (m, tr) { return Math.max(m, tr.cells.length); }, 0);
    if (!numCols) return "";
    const lines = [];
    rows.forEach(function (tr, ri) {
      const cells = Array.prototype.slice.call(tr.cells || []);
      const vals = [];
      for (let i = 0; i < numCols; i++) vals.push(clean(cells[i] || { textContent: "" }));
      lines.push("| " + vals.join(" | ") + " |");
      if (ri === 0) {
        const sep = [];
        for (let i = 0; i < numCols; i++) sep.push("---");
        lines.push("| " + sep.join(" | ") + " |");
      }
    });
    return "\n" + lines.join("\n") + "\n";
  }

  /** 初始化 turndown（规则与 serializeMarkdown 完全一致；懒加载，供分栏块级映射复用） */
  function ensureTurndownService() {
    if (turndownService || !window.TurndownService) return;
    turndownService = new window.TurndownService({
      headingStyle: "atx",
      codeBlockStyle: "fenced",
      bulletListMarker: "-",
    });
    // 非编辑岛（Mermaid / KaTeX）回写为围栏代码块，保证往返零损失
    turndownService.addRule("mdDynamicBlock", {
      filter: function (node) {
        return node.nodeName === "DIV" && node.classList && node.classList.contains("md-block");
      },
      replacement: function (content, node) {
        const lang = node.getAttribute("data-md-lang") || "";
        const src = (node.getAttribute("data-md-source") || "").replace(/\n+$/, "");
        return "\n\n```" + lang + "\n" + src + "\n```\n\n";
      },
    });
    // GFM 任务清单：`- [ ] x` / `- [x] x`。marked 渲染成 <input type=checkbox disabled>，
    // 经 renderTaskItems 换成可点的 <span class="md-task">；这里把它写回 [ ]/[x]，
    // 否则 turndown 会把 checkbox 整个丢掉、勾选状态在保存时无声消失。
    turndownService.addRule("gfmTask", {
      filter: function (node) {
        return node.nodeName === "SPAN" && node.classList && node.classList.contains("md-task");
      },
      replacement: function (content, node) {
        const mark = node.getAttribute("data-md-task") === "1" ? "[x]" : "[ ]";
        const nb = node.nextSibling;
        // 后面本来就有空白（marked 输出 `<input> 文案`）时不重复加空格
        const hasSpace = !!(nb && nb.nodeType === 3 && /^\s/.test(nb.textContent));
        return mark + (hasSpace ? "" : " ");
      },
    });
    // GFM 表格：整表直接转写，避免 turndown 默认行为丢失结构
    turndownService.addRule("gfmTable", {
      filter: "table",
      replacement: function (content, node) { return tableToMd(node); },
    });
    // 图片往返：显示时 src 已被改写为 data URL（见 resolveLocalImages），
    // 但保存必须还原为文档里的原始相对/本地路径，故优先读 data-md-src。
    // addRule 走 unshift（规则数组前端），自动覆盖 turndown 默认 image 规则。
    turndownService.addRule("mdLocalImage", {
      filter: function (node) { return node.nodeName === "IMG"; },
      replacement: function (content, node) {
        const clean = function (a) { return a ? String(a).replace(/(\n+\s*)+/g, "\n") : ""; };
        const alt = clean(node.getAttribute("alt"));
        const src = node.getAttribute("data-md-src") || node.getAttribute("src") || "";
        const title = clean(node.getAttribute("title"));
        const titlePart = title ? ' "' + title + '"' : "";
        return src ? ("![" + alt + "](" + src + titlePart + ")") : "";
      }
    });
  }

  /** 把编辑区内容序列化为 Markdown 文本（turndown） */
  /** 编辑器内容 → Markdown。传 rootHtml 可序列化「非当前标签」的快照 HTML（对比功能要用）。 */
  function serializeMarkdown(rootHtml) {
    const html = (typeof rootHtml === "string") ? rootHtml : editor.innerHTML;
    if (!window.TurndownService) return html; // 退化
    ensureTurndownService();
    return turndownService.turndown(html);
  }

  /** 估算 MD 往返文本丢失比例：比较编辑器 HTML 可见文本 与 序列化后 MD 文本。
   *  turndown 在复杂嵌套下可能静默丢内容，保存前做一次粗粒度核对，差异过大则提示（不阻断保存）。 */
  function estimateMdTextLoss(html, md) {
    const tmp = document.createElement("div");
    tmp.innerHTML = html || "";
    const hText = (tmp.textContent || "").replace(/\s+/g, "");
    const mText = (md || "").replace(/\s+/g, "");
    if (!hText.length) return 0;
    return (hText.length - mText.length) / hText.length;
  }

  /** 检测编辑区中 Markdown 表达不了的格式（保存 .md 后重新打开会丢失），返回中文名列表 */
  function detectMdFormatLoss() {
    const html = editor.innerHTML;
    const out = [];
    if (/<u[\s>]/i.test(html) || /text-decoration[^;">]*underline/i.test(html) || /<font\b/i.test(html)) out.push("下划线");
    if (/<span[^>]*style="[^"]*(color|background)[^"]*"/i.test(html)) out.push("颜色/高亮");
    if (/<video\b/i.test(html)) out.push("视频");
    if (/<iframe\b/i.test(html)) out.push("嵌入网页");
    return out;
  }

  /* ============================ Markdown 动态块（Mermaid / KaTeX 非编辑岛） ============================ */
  let mermaidReady = false, mermaidSeq = 0;

  /** 把 ```mermaid / ```math 围栏块渲染成只读岛；保存时由 turndown 规则还原为围栏块，往返零损失。
      库未加载时保留原始 <pre><code> 退化为纯文本，不阻断编辑。 */
  function renderMdDynamicBlocks(root) {
    if (!root) return Promise.resolve();
    const doc = root.ownerDocument || document;
    // 清理 mermaid 历史遗留的临时节点：mermaid.render 会在 body 留下以 id 命名的临时元素，
    // 解析失败时把 "Syntax error in text" 塞进去且不清空 → 错误框残留在界面。先清掉。
    doc.querySelectorAll('[id^="mmd-"], [id^="dmmd-"]').forEach(function (el) {
      if (el.parentNode) el.parentNode.removeChild(el);
    });
    const blocks = root.querySelectorAll("pre > code");
    const tasks = [];
    blocks.forEach(function (code) {
      const pre = code.parentNode;
      if (!pre || pre.nodeName !== "PRE" || pre.__mdRendered) return;
      const cls = code.className || "";
      const m = cls.match(/language-([\w-]+)/);
      const lang = m ? m[1].toLowerCase() : "";
      if (lang !== "mermaid" && lang !== "math" && lang !== "katex") return;
      const source = (code.textContent || "").trim(); // 去首尾空白，避免尾换行/首行空导致解析失败
      const div = document.createElement("div");
      div.className = "md-block md-" + lang;
      div.setAttribute("data-md-lang", lang);
      div.setAttribute("data-md-source", source);
      div.contentEditable = "false";
      pre.__mdRendered = true; // 立即标记，防止重入重复处理
      if (lang === "mermaid" && window.mermaid) {
        if (!mermaidReady) { try { window.mermaid.initialize({ startOnLoad: false, securityLevel: "loose" }); } catch (e) {} mermaidReady = true; }
        const id = "mmd-" + (mermaidSeq++);
        const cleanupMmd = function () {
          ["d" + id, id].forEach(function (eid) {
            const el = doc.getElementById(eid);
            if (el && el.parentNode) el.parentNode.removeChild(el);
          });
        };
        const fail = function (err) {
          cleanupMmd();
          div.textContent = source;
          div.dataset.tip = "Mermaid 渲染失败：" + (err && err.message ? err.message : String(err)); div.setAttribute('aria-label', "Mermaid 渲染失败：" + (err && err.message ? err.message : String(err)));
          div.classList.add("md-block-error");
          if (pre.parentNode) pre.parentNode.replaceChild(div, pre);
        };
        let p;
        try {
          p = window.mermaid.render(id, source);
        } catch (e) {
          fail(e);
          return;
        }
        tasks.push(p.then(function (res) {
          cleanupMmd();
          div.innerHTML = res.svg || "";
          if (pre.parentNode) pre.parentNode.replaceChild(div, pre);
        }).catch(fail));
      } else if ((lang === "math" || lang === "katex") && window.katex) {
        try {
          div.innerHTML = window.katex.renderToString(source, { displayMode: true, throwOnError: false });
          if (pre.parentNode) pre.parentNode.replaceChild(div, pre);
        } catch (e) {
          div.textContent = source;
          if (pre.parentNode) pre.parentNode.replaceChild(div, pre);
        }
      } else {
        // 对应库缺失：撤销标记，保留原始 <pre><code> 不动
        pre.__mdRendered = false;
      }
    });
    return Promise.all(tasks).catch(function () {});
  }

  /** 关闭代码块 / 内联 code 的原生拼写检查，避免标识符被划红线 */
  function applySpellcheckExceptions(root) {
    if (!root) return;
    root.querySelectorAll("pre, code").forEach(function (el) { el.spellcheck = false; });
  }

  /** 载入 / 同步后统一收尾：渲染动态块 + 关闭代码拼写 */
  /** GFM 任务清单：marked 把 `- [ ] 文案` 渲染成 <li><input type="checkbox" disabled>。
      原生 input 在 contenteditable 里既点不动、turndown 存盘时还会把状态丢掉，
      统一换成可点的 .md-task 标记（内容放一个零宽空格，避免被 turndown 判为空节点而整块忽略）。 */
  function renderTaskItems(root) {
    if (!root) return 0;
    const inputs = root.querySelectorAll('input[type="checkbox"]');
    if (!inputs.length) return 0;
    Array.prototype.forEach.call(inputs, function (inp) {
      const checked = inp.hasAttribute("checked") || inp.checked === true;
      const span = document.createElement("span");
      span.className = "md-task" + (checked ? " checked" : "");
      span.setAttribute("data-md-task", checked ? "1" : "0");
      span.setAttribute("role", "checkbox");
      span.setAttribute("aria-checked", checked ? "true" : "false");
      span.setAttribute("contenteditable", "false");
      span.textContent = "\u200b";
      if (inp.parentNode) inp.parentNode.replaceChild(span, inp);
    });
    return inputs.length;
  }

  /** 切换一个任务项的勾选状态（点击勾选框 / 工具栏按钮共用） */
  function setTaskChecked(span, checked) {
    if (!span) return;
    span.setAttribute("data-md-task", checked ? "1" : "0");
    span.setAttribute("aria-checked", checked ? "true" : "false");
    span.classList.toggle("checked", checked);
  }

  function refreshAfterRender() {
    invalidateSplitMap(); // 编辑区 DOM 整体重建（打开文件/撤销重做）后映射失效
    renderTaskItems(editor);
    renderMdDynamicBlocks(editor).catch(function () {});
    applySpellcheckExceptions(editor);
  }

  /* ============================ Markdown 大纲 ============================ */
  let outlineTimer = null;
  function scheduleOutline() {
    if (outlineTimer) clearTimeout(outlineTimer);
    outlineTimer = setTimeout(buildMdOutline, 250);
  }
  function closeMdOutline() {
    if (editorWrap) editorWrap.classList.remove("outline-open");
    if (mdOutline) mdOutline.classList.add("hidden");
    const olBtn = toolbar.querySelector('[data-action="outline"]');
    if (olBtn) olBtn.classList.remove("active");
    paintEditorGutter();   // 大纲收起后画布回到居中位置，行号栏跟着重算
  }
  function toggleMdOutline() {
    if (!currentFile || currentFile.kind !== "markdown") { showToast("大纲仅对 Markdown 文档可用"); return; }
    const open = editorWrap.classList.toggle("outline-open");
    if (mdOutline) mdOutline.classList.toggle("hidden", !open);
    const olBtn = toolbar.querySelector('[data-action="outline"]');
    if (olBtn) olBtn.classList.toggle("active", open);
    if (open) buildMdOutline();
    paintEditorGutter();   // 大纲展开会挤动画布，行号栏必须贴着新画布左缘
  }
  function buildMdOutline() {
    if (!mdOutlineList) return;
    const heads = editor ? editor.querySelectorAll("h1,h2,h3,h4,h5,h6") : [];
    mdOutlineList.replaceChildren();
    if (!heads.length) {
      const tip = document.createElement("div");
      tip.className = "pdf-outline-empty";
      tip.style.padding = "8px";
      tip.textContent = "（文档无标题）";
      mdOutlineList.appendChild(tip);
      return;
    }
    heads.forEach(function (h, idx) {
      const level = parseInt(h.tagName.substring(1), 10) || 1;
      const a = document.createElement("a");
      a.dataset.idx = String(idx);
      a.style.paddingLeft = (8 + (level - 1) * 12) + "px";
      a.textContent = h.textContent.trim() || ("H" + level);
      a.dataset.tip = a.textContent; a.setAttribute('aria-label', a.textContent);
      a.addEventListener("click", function () {
        const list = editor.querySelectorAll("h1,h2,h3,h4,h5,h6");
        const target = list[idx];
        if (!target) return;
        target.scrollIntoView({ block: "start" });
        try {
          const r = document.createRange(); r.setStart(target, 0); r.collapse(true);
          const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(r);
          editor.focus();
        } catch (e) {}
        mdOutlineList.querySelectorAll("a.active").forEach(function (x) { x.classList.remove("active"); });
        a.classList.add("active");
      });
      mdOutlineList.appendChild(a);
    });
  }

  /** 拼装完整 HTML 文档（源模板 head + 当前编辑内容） */
  /** HTML 片段缩进美化（src/pretty-html.js）。模块没加载时原样返回，绝不让保存失败。 */
  function prettyHtmlFragment(html) {
    if (!html) return "";
    if (!window.MojianPrettyHtml || !window.MojianPrettyHtml.prettyHtml) return html;
    try {
      return window.MojianPrettyHtml.prettyHtml(html);
    } catch (e) {
      return html;
    }
  }

  function buildFullDocumentFrom(bodyHtml) {
    const head = loadedHead && loadedHead.trim()
      ? loadedHead
      : '<meta charset="UTF-8">';
    return (
      '<!DOCTYPE html>\n<html lang="zh-CN">\n<head>\n' +
      head + "\n</head>\n<body>\n" +
      bodyHtml + "\n</body>\n</html>"
    );
  }

  function buildFullDocument() {
    // 正文按层级缩进后再落盘：源码栏看到的排版就是写进文件的样子
    return buildFullDocumentFrom(prettyHtmlFragment(serializedEditorHtml(false)));
  }

  function triggerDownload(filename, content, mime) {
    const blob = new Blob([content], { type: mime || "text/html;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
  }

  function detectKindFromPath(path) {
    const lower = path.toLowerCase();
    if (lower.endsWith(".md") || lower.endsWith(".markdown")) return "markdown";
    if (lower.endsWith(".svg")) return "svg";
    if (lower.endsWith(".json")) return "json";
    if (TEXT_EXT_RE.test(lower)) return "text";
    return "html";
  }

  /** 通过 Tauri 对话框选择文件并打开 */
  async function openFile() {
    if (!TAURI) { setStatus("当前环境不支持文件对话框。", true); return; }
    let selected;
    try {
      selected = await tauriOpen({
        multiple: true,
        filters: [
          { name: "全部支持的文档", extensions: ["html", "htm", "md", "markdown", "json", "pdf", "svg", "epub"].concat(TEXT_EXTENSIONS) },
          { name: "文本文件", extensions: TEXT_EXTENSIONS },
          { name: "所有文件", extensions: ["*"] },
        ],
      });
    } catch (e) {
      setStatus("打开失败：" + e, true);
      return;
    }
    if (!selected) return; // 用户取消
    // 多选：每个文件各开一个标签（同路径已打开则直接激活）
    const list = Array.isArray(selected) ? selected : [selected];
    for (let i = 0; i < list.length; i++) await openPathInTab(list[i]);
  }

  /** 按路径打开文件（供对话框与拖放共用）
   * @param {string} path 文件路径 */
  async function openFileWithPath(path, opts) {
    opts = opts || {};
    if (!TAURI) { setStatus("当前环境不支持文件读取。", true); return false; }
    const lower = path.toLowerCase();
    if (lower.endsWith(".pdf")) {
      if (window.__epubActive) exitEpub();   // 若当前在 EPUB 模式，先退出避免双视图叠加（epub-root 残留会压扁 PDF）
      if (window.PDFApp) window.PDFApp.close();   // 无条件清场，含加载在途的 PDF 视图
      if (window.PDFApp) await window.PDFApp.open(path);   // 等加载完成，加载遮罩不会被外层提前收掉
      currentFile = { path: path, kind: "pdf" };
      refreshSiblings();
      setFilePath(path, true);   // 与 EPUB 分支一致：入口处维护路径与「打开位置」按钮状态（pdf.js 内的 setFilePath 仍会再次同步）
      return true;
    }
    // EPUB：交给 EPUB 只读阅读视图，不走文本编辑器
    if (lower.endsWith(".epub")) {
      if (window.__pdfActive && window.PDFApp) window.PDFApp.close();   // 若当前在 PDF 模式，先退出避免双视图叠加
      if (window.__epubActive) exitEpub();
      currentFile = { path: path, kind: "epub" };
      refreshSiblings();
      openEpub(path);
      return true;
    }
    // 打开其它文档前，先退出 PDF / EPUB / 纯文本模式
    if (window.PDFApp) window.PDFApp.close();
    if (window.__epubActive) exitEpub();
    if (textMode) exitTextMode();
    else if (sourceMode) exitSourceMode();
    else if (splitMode) exitSplitMode();
    editor.contentEditable = "true"; // SVG 模式会把 editor 置为只读，这里恢复可编辑
    // 大文件提示：读取前先 schedule（覆盖 IPC 等待期）。小文件秒开时定时器自动作废，零打扰。
    scheduleOpenLoading("正在打开文件…");
    let res;
    try {
      // 打开已有文件一律让后端按文件自身嗅探（BOM → UTF-8 → GBK），
      // 不能被全局默认值污染——否则「新文件默认编码」设成 UTF-8 后 GBK 文件全部打不开。
      // 只有编码下拉切换重读当前标签时才显式传 encoding（opts.encoding）。
      const enc = opts.encoding || undefined;
      res = await tauriInvoke("open_file", { path, encoding: enc });
    } catch (e) {
      clearOpenLoading();
      setStatus("打开失败：" + e, true);
      return false;
    }
    // 读回后按 UTF-8 体积判断是否大文件。若确认为大（或 IPC 慢导致遮罩已亮），
    // 更新文案并 await 一帧真正绘制——否则接下来的同步渲染占满主线程，遮罩画不出来。
    const sizeBytes = new Blob([res.content]).size;
    const isLargeOpen = sizeBytes >= LARGE_OPEN_BYTES;
    let openLineCount = 0;
    if (isLargeOpen || openLoadingShown) {
      openLineCount = countLines(res.content);
      showOpenLoadingNow("正在载入 " + formatBytes(sizeBytes) + " · " + openLineCount.toLocaleString() + " 行…");
      await nextPaint();
    }
    // 保留原文件格式元数据，保存时原样回传（GBK 不被改 UTF-8、BOM 不丢、CRLF 不被吞）
    currentFile = {
      path: res.path,
      kind: res.kind,
      encoding: res.encoding || "utf-8",
      bom: res.bom || "",
      lineEnding: res.line_ending || res.lineEnding || "lf",
      readOnly: !!(res.read_only || res.readOnly),
    };
    // 编码下拉回显「本文件实际编码」；只改显示不写配置，避免污染其它文件
    if (encodingSelect) {
      encodingSelect.value = currentFile.encoding || "";
      updateEditorStatus();
    }
    renderToolbar();   // 文档类型可能切换（md↔html↔text），重算按钮显隐
    setFilePath(res.path, true);
    refreshSiblings();
    if (res.kind === "markdown") {
      loadMarkdown(res.content);
      savedSignature = serializeMarkdown();   // 以 turndown 序列化结果为基线（与 contentSignature 同表示）
    } else if (res.kind === "json") {
      loadJson(res.content);
      savedSignature = res.content;           // JSON 源码即真相（与 SVG 同款：原文做签名基线）
    } else if (res.kind === "svg") {
      loadSvg(res.content);
      savedSignature = res.content;           // SVG 源码即真相
    } else if (res.kind === "text") {
      loadTextFile(res);
      savedSignature = res.content;           // 纯文本源码即真相（已归一为 LF，与 sourceView.value 同表示）
    } else {
      loadHtmlDocument(res.content);
      savedSignature = serializedEditorHtml(false);   // 归一化 innerHTML（还原本地图片原始 src，与 contentSignature 同表示）
    }
    refreshDirtyMark();   // 新文件载入完成 = 回到基线
    // 全新加载：默认把视图定位到文档起始位置，避免继承上一个文档残留滚动位置
    // （旧文档较短时浏览器会 clamp 到末尾 → 看起来“滚到底部”）。
    // 会话恢复时若带 opts.scroll（上次离开前的滚动位置），则还原到原编辑位置。
    const sc = opts.scroll;
    if (sc) {
      if (editorWrap) editorWrap.scrollTop = sc.wrap || 0;
      if (editor) editor.scrollTop = sc.editor || 0;
      if (sourceView) sourceView.scrollTop = sc.source || 0;
      if (sourceHl) sourceHl.scrollTop = sc.sourceHl || 0;
    } else {
      if (editorWrap) editorWrap.scrollTop = 0;
      if (editor) editor.scrollTop = 0;
      if (sourceView) sourceView.scrollTop = 0;
      if (sourceHl) sourceHl.scrollTop = 0;
    }
    // 渲染完成才收遮罩；大文件给一条完成正反馈，明确告诉用户「打开完了、支持」
    clearOpenLoading();
    if (isLargeOpen || openLineCount) {
      showToast("已打开 " + formatBytes(sizeBytes) + " · " + openLineCount.toLocaleString() + " 行");
    }
    return true;
  }

  /** 取路径所在的目录（兼容 / 与 \\） */
  function dirOf(p) {
    const i = Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\"));
    return i < 0 ? "." : p.slice(0, i);
  }

  /* =====================================================================
   * 本地图片解析：把文档里的相对/本地 <img src> 解析为可显示的 data URL
   * ---------------------------------------------------------------------
   * 背景：编辑器文档的基址是应用自身（tauri.localhost），不是 .md/.html 所在目录，
   * 故相对路径图片会按应用地址请求而 404。这里按 currentFile 所在目录解析出绝对路径，
   * 经 read_image_base64 取字节后改写 src 为 data URL 供显示。
   * 往返保真：原始 src 存入 data-md-src；序列化/签名时统一还原，绝不把 base64 写回源文件。
   * ===================================================================== */
  let lastImageResolve = Promise.resolve();

  /** 把 <img src> 解析为本地绝对路径；非本地（http/data/blob 等）或语义模糊时返回 null */
  function resolveLocalImagePath(src, baseDir) {
    if (!src) return null;
    const s = String(src).trim();
    if (/^(https?:|data:|blob:|mailto:|about:)/i.test(s)) return null; // 远端/内嵌可直接显示
    if (/^file:\/\//i.test(s)) {                                        // file:// → 本地路径
      let p = s.replace(/^file:\/\//i, "");
      try { p = decodeURIComponent(p); } catch (e) {}
      p = p.replace(/^\/([A-Za-z]:)/, "$1");                            // file:///C:/ → C:/
      return p.replace(/\//g, "\\");
    }
    if (/^[A-Za-z]:[\\/]/.test(s) || /^\\\\/.test(s)) {                 // 已是绝对路径（盘符/UNC）
      return s.replace(/\//g, "\\");
    }
    if (/^\/\//.test(s)) return null;                                   // 协议相对，不猜
    if (s.charAt(0) === "/") return null;                               // 根相对语义模糊，不猜
    if (!baseDir) return null;                                          // 空白草稿无目录可依
    const parts = (baseDir + "/" + s).replace(/\\/g, "/").split("/");   // 相对（bare / ./ / ../）
    const out = [];
    for (let i = 0; i < parts.length; i++) {
      const seg = parts[i];
      if (seg === "" || seg === ".") continue;
      if (seg === "..") { if (out.length > 1) out.pop(); continue; }    // 不弹出盘符
      out.push(seg);
    }
    return out.length ? out.join("\\") : null;
  }

  /** 遍历 root 内 <img>，把可解析的本地图片异步取为 data URL 供显示；返回待完成 Promise 集合 */
  function resolveLocalImages(root) {
    if (!root || !TAURI) return [];
    const baseDir = (currentFile && currentFile.path) ? dirOf(currentFile.path) : null;
    const imgs = root.querySelectorAll("img");
    const tasks = [];
    for (let i = 0; i < imgs.length; i++) {
      const img = imgs[i];
      if (img.getAttribute("data-md-img")) continue;          // 已处理/处理中/已失败：一次即可
      const src = img.getAttribute("src");
      const absPath = resolveLocalImagePath(src, baseDir);
      if (!absPath) continue;                                 // 非本地图片，保持原样
      if (!img.hasAttribute("data-md-src")) img.setAttribute("data-md-src", src);
      img.setAttribute("data-md-img", "pending");             // 占位防重复触发
      tasks.push(
        tauriInvoke("read_image_base64", { path: absPath }).then(function (r) {
          if (r && r.mime && r.data) {
            img.src = "data:" + r.mime + ";base64," + r.data;
            img.setAttribute("data-md-img", "1");
          } else {
            img.setAttribute("data-md-img", "err");
          }
        }).catch(function () {
          img.setAttribute("data-md-img", "err");             // 读取失败：保留原始 src（裂图），不影响保存
        })
      );
    }
    if (tasks.length) lastImageResolve = Promise.all(tasks);
    return tasks;
  }

  /** 等待进行中的本地图片解析完成（导出/打印前调用，确保图片已嵌入）；带超时兜底 */
  function awaitLocalImages() {
    const timeout = new Promise(function (res) { setTimeout(res, 4000); });
    return Promise.race([lastImageResolve, timeout]);
  }

  /** 序列化编辑区 HTML：克隆后归一化本地图片，避免把 data URL / data-md-* 写进产物或签名。
   *  keepDataUrl=true → 保留 data URL、仅去 data-md-*（用于自包含导出）；
   *  keepDataUrl=false → 还原原始 src、去 data-md-*（用于保存 / 脏签名，保证往返与稳定）。 */
  function serializedEditorHtml(keepDataUrl) {
    const clone = editor.cloneNode(true);
    const imgs = clone.querySelectorAll("img[data-md-src]");
    for (let i = 0; i < imgs.length; i++) {
      const img = imgs[i];
      if (!keepDataUrl) img.setAttribute("src", img.getAttribute("data-md-src") || "");
      img.removeAttribute("data-md-src");
      img.removeAttribute("data-md-img");
    }
    return clone.innerHTML;
  }

  /** 导出网页 / 打印用：把 .md-task 标记换成原生 checkbox（产物里没有墨笺样式表）。 */
  function taskChipsToInputs(html) {
    if (!html || html.indexOf("md-task") < 0) return html;
    const box = document.createElement("div");
    box.innerHTML = html;
    Array.prototype.forEach.call(box.querySelectorAll("span.md-task"), function (sp) {
      const inp = document.createElement("input");
      inp.setAttribute("type", "checkbox");
      inp.setAttribute("disabled", "");
      if (sp.getAttribute("data-md-task") === "1") inp.setAttribute("checked", "");
      if (sp.parentNode) sp.parentNode.replaceChild(inp, sp);
    });
    return box.innerHTML;
  }

  /** 刷新同目录受支持文件列表（用于上一个 / 下一个导航）；异步，失败时给出提示 */
  async function refreshSiblings() {
    siblingFiles = [];
    siblingIndex = -1;
    if (!currentFile || !currentFile.path) { updateNavButtons(); return; }
    try {
      const list = await tauriInvoke("list_supported_files", { dir: dirOf(currentFile.path) });
      if (Array.isArray(list) && list.length) {
        // 匹配归一化：大小写不敏感（Windows 不区分）+ 分隔符统一为正斜杠（对话框返回的路径可能与 Rust 枚举的 \ 不同）
        const norm = function (p) { return p.replace(/\\/g, "/").toLowerCase(); };
        const normCur = norm(currentFile.path);
        let idx = list.findIndex(function (x) { return norm(x) === normCur; });
        if (idx < 0) {
          // 当前文件未命中（罕见），兜底把自身补进列表末尾，保证至少"上一个"可用
          siblingFiles = list.concat([currentFile.path]);
          idx = siblingFiles.length - 1;
        } else {
          siblingFiles = list;
        }
        siblingIndex = idx;
      }
    } catch (e) {
      // 命令不可用 / 目录不可读：给出可见提示，避免"按钮灰着却不知原因"
      setStatus("无法获取同目录文件列表：" + e, true);
    }
    updateNavButtons();
  }

  /* =====================================================================
   * EPUB 只读阅读视图（Level A：只预览，不编辑）
   * 复用 PDF 模块的"接管主视图"模式：显示 #epub-root、隐藏 #editor-wrap 与主 #toolbar。
   * ===================================================================== */
  let epubChapters = [];
  let epubIndex = -1;
  let epubPath = null;
  let epubCurrentHref = null;  // 当前显示的章节/页面 href（含非 spine 目标），供书签与位置记忆
  let epubSeq = 0;          // 代次令牌：切标签/关窗后作废仍在途的章节加载，防旧内容盖到新视图
  let epubFindMarks = [];   // 当前章节内查找匹配的高亮 <mark> 列表
  let epubFindIndex = -1;   // 当前激活的匹配下标

  function openEpub(path) {
    if (!TAURI) { setStatus("当前环境不支持文件读取。", true); return; }
    const seq = ++epubSeq;
    window.__epubActive = true;
    epubPath = path;
    // 兜底清场：若 PDF 视图仍开着（含加载在途、__pdfActive 尚未置 true 的情况），
    // 直接调 PDFApp.close() 同时收起容器并清理模块状态，防双视图堆叠与残留渲染。
    if (window.PDFApp) window.PDFApp.close();
    const pr = document.querySelector(".pdf-root");
    if (pr) pr.classList.add("hidden");
    const ew = document.getElementById("editor-wrap");
    if (ew) ew.style.display = "none";
    const tb = document.getElementById("toolbar");
    if (tb) tb.classList.add("hidden");
    const root = document.getElementById("epub-root");
    if (root) root.classList.remove("hidden");
    // EPUB 自带顶部信息栏（目录/章节/查找/退出）；主状态栏在此模式下无意义且会顶到页面上方，隐藏之。
    // 全局应用栏（打开位置/设置/主题）保留可见，避免 EPUB 模式下顶部菜单整体丢失；编码选框隐藏（对 EPUB 无意义）。
    updateEncodingVisible();
    const stb = document.querySelector(".status-bar");
    if (stb) stb.classList.add("hidden");
    window.__epubPath = path;   // 供「打开位置」在 EPUB 模式下定位当前文件
    setFilePath(path, true);   // 显示 EPUB 路径并启用「打开位置」按钮（该按钮在全局顶栏 header）
    setStatus("正在解析 EPUB…");
    tauriInvoke("open_epub", { path })
      .then(function (meta) {
        if (seq !== epubSeq || !window.__epubActive || epubPath !== path) return;
        epubChapters = meta.chapters || [];
        const toc = document.getElementById("epub-toc-list");
        if (toc) {
          toc.replaceChildren();
          epubChapters.forEach(function (ch, i) {
            const item = document.createElement("div");
            item.className = "epub-toc-item";
            item.textContent = ch.title;
            item.addEventListener("click", function () { renderEpubChapter(i); });
            toc.appendChild(item);
          });
        }
        if (!epubChapters.length) {
          setStatus("该 EPUB 没有可阅读的章节。", true);
          exitEpub();
          return;
        }
        renderEpubBookmarks();
        epubRestorePosition(path);
      })
      .catch(function (e) {
        if (seq !== epubSeq || !window.__epubActive || epubPath !== path) return;
        setStatus("打开 EPUB 失败：" + e, true);
        exitEpub();
      });
  }

  /** EPUB 阅读视图基础排版（注入 Shadow DOM，供章节内容兜底；出版社自带 <style> 在其后注入、冲突时优先生效）。
      全部用字面色，不依赖应用 CSS 变量（影子树内 :root 变量虽可继承，但字面色更稳）。 */
  const EPUB_BASE_CSS = [
    "img,svg{max-width:100%;height:auto;display:block;margin:12px auto;}",
    "pre{white-space:pre-wrap;background:#f3f4f6;border:1px solid #d1d5db;border-radius:6px;padding:12px 14px;overflow-x:auto;}",
    "a{color:#2563eb;}",
    "blockquote{border-left:4px solid #d1d5db;margin:1em 0;padding:.4em 1em;color:#4b5563;background:#f9fafb;}",
    "table{border-collapse:collapse;width:100%;margin:1em 0;}",
    "td,th{border:1px solid #d1d5db;padding:8px;}",
    "h1,h2,h3,h4,h5,h6{line-height:1.3;margin:1.2em 0 .6em;}",
    "code{background:#f3f4f6;padding:.15em .4em;border-radius:4px;font-family:Consolas,Menlo,monospace;font-size:.9em;}",
    "hr{border:none;border-top:1px solid #d1d5db;margin:1.5em 0;}",
    "ul,ol{margin:.6em 0;padding-left:1.6em;}",
    "mark{background:#ffe58f;color:inherit;border-radius:2px;padding:0 1px;}",
    "mark.current{background:#ff9c3f;}"
  ].join("\n");

  /**
   * 把第三方 HTML 渲染进宿主元素的 Shadow DOM：其内 <style>/<link> 按规范仅作用于影子子树，
   * 结构上不可能泄漏到应用外壳（顶栏/工具栏），同时 100% 保留文档自带排版（表格/字体等）。
   * 仅剥离 <script>/on* 防 XSS；解析失败退回原文（宁可样式泄漏也别丢内容）。
   */
  function renderIntoIsolatedHost(host, html, baseCss) {
    if (!host) return;
    let sr = host.shadowRoot;
    if (!sr) sr = host.attachShadow({ mode: "open" });
    let cleaned = String(html || "");
    try {
      const doc = new DOMParser().parseFromString(cleaned, "text/html");
      doc.querySelectorAll("script").forEach(function (s) { s.remove(); });
      stripOnAttributes(doc.documentElement);
      // 收集 head/body 内全部 <style>/<link>（解析器可能把 <style> 移入 head），内联回影子树，
      // 既保留文档自带排版（表格/字体），又靠 Shadow DOM 封装不泄漏到应用外壳。
      let styles = "";
      doc.querySelectorAll("style, link[rel='stylesheet']").forEach(function (s) {
        styles += s.outerHTML;
        s.remove();
      });
      const bodyHtml = doc.body ? doc.body.innerHTML : doc.documentElement.innerHTML;
      cleaned = styles + bodyHtml;
    } catch (e) { /* 解析失败时保留原文 */ }
    // baseCss 在前、出版社样式在后：冲突时出版社优先生效（保真）
    sr.innerHTML = (baseCss ? "<style>" + baseCss + "</style>" : "") + cleaned;
  }

  /** EPUB 的 href 可能是百分号编码，解码失败则原样返回 */
  function epubDecodeUri(s) {
    try { return decodeURIComponent(String(s || "")); } catch (e) { return String(s || ""); }
  }
  /** 归一化 EPUB ZIP 内相对路径（与 Rust normalize_path 同口径） */
  function epubNormalize(p) {
    const parts = [];
    for (const seg of String(p || "").replace(/\\/g, "/").split("/")) {
      if (!seg || seg === ".") continue;
      if (seg === "..") parts.pop(); else parts.push(seg);
    }
    return parts.join("/");
  }
  /** 把章节内的相对 href 解析为 ZIP 内路径（相对当前章节所在目录） */
  function epubResolveHref(baseHref, href) {
    const clean = epubDecodeUri(String(href || "").split("#")[0].split("?")[0]);
    if (!clean || /^[a-z][a-z0-9+.-]*:/i.test(clean)) return "";
    const base = String(baseHref || "").split("#")[0];
    const dir = base.slice(0, base.lastIndexOf("/") + 1);
    return epubNormalize(clean.startsWith("/") ? clean.slice(1) : (dir + clean));
  }
  /** 滚动到章节内 #fragment 锚点（Shadow DOM 内按 id / name 查找，不拼 CSS 选择器防注入） */
  function scrollEpubToFragment(content, fragment) {
    if (!content) return;
    if (!fragment) { content.scrollTop = 0; return; }
    const frag = epubDecodeUri(fragment);
    const sr = content.shadowRoot || content;
    let target = null;
    const nodes = sr.querySelectorAll("[id],[name]");
    for (let i = 0; i < nodes.length; i++) {
      if (nodes[i].getAttribute("id") === frag || nodes[i].getAttribute("name") === frag) {
        target = nodes[i]; break;
      }
    }
    if (target) target.scrollIntoView({ block: "start" });
    else content.scrollTop = 0;
  }

  function renderEpubChapter(i, fragment, opts) {
    if (i < 0 || i >= epubChapters.length) return;
    const seq = epubSeq;
    const reqPath = epubPath;
    epubIndex = i;
    const ch = epubChapters[i];
    epubCurrentHref = ch.href;
    // 切换章节时重置查找状态（内容将被整体替换）
    epubFindMarks = [];
    epubFindIndex = -1;
    const fcount = document.getElementById("epub-find-count");
    if (fcount) fcount.textContent = "";
    const titleEl = document.getElementById("epub-title");
    if (titleEl) titleEl.textContent = ch.title;
    const content = document.getElementById("epub-content");
    if (content) renderIntoIsolatedHost(content, "<p style='padding:24px;color:#6b7280'>正在加载章节…</p>", EPUB_BASE_CSS);
    // 目录高亮当前章
    const tocItems = document.querySelectorAll("#epub-toc .epub-toc-item");
    tocItems.forEach(function (el, idx) { el.classList.toggle("active", idx === i); });
    // 首尾禁用翻页按钮
    const prev = document.getElementById("epub-prev");
    const next = document.getElementById("epub-next");
    if (prev) prev.disabled = (i === 0);
    if (next) next.disabled = (i === epubChapters.length - 1);
    tauriInvoke("get_epub_chapter", { path: reqPath, href: ch.href })
      .then(function (res) {
        if (seq !== epubSeq || !window.__epubActive || epubPath !== reqPath) return;
        if (content) {
          renderIntoIsolatedHost(content, res.html || "", EPUB_BASE_CSS);
          if (opts && typeof opts.scrollRatio === "number") epubScrollToRatio(content, opts.scrollRatio);
          else scrollEpubToFragment(content, fragment);
          epubSavePosition(true);
          renderEpubBookmarks();
        }
      })
      .catch(function (e) {
        if (seq !== epubSeq || !window.__epubActive || epubPath !== reqPath) return;
        if (content) renderIntoIsolatedHost(content, "<p style='padding:24px;color:#c0392b'>章节加载失败：" + String(e) + "</p>", EPUB_BASE_CSS);
      });
  }
  /** 渲染不在 spine 目录中的 EPUB 页面（封面 / 附录等），同样支持书签与位置记忆 */
  function renderEpubHref(href, fragment, opts) {
    const seq = epubSeq;
    const reqPath = epubPath;
    epubCurrentHref = href;
    const content = document.getElementById("epub-content");
    if (content) renderIntoIsolatedHost(content, "<p style='padding:24px;color:#6b7280'>正在加载…</p>", EPUB_BASE_CSS);
    tauriInvoke("get_epub_chapter", { path: reqPath, href: href })
      .then(function (res) {
        if (seq !== epubSeq || !window.__epubActive || epubPath !== reqPath) return;
        if (content) {
          renderIntoIsolatedHost(content, res.html || "", EPUB_BASE_CSS);
          if (opts && typeof opts.scrollRatio === "number") epubScrollToRatio(content, opts.scrollRatio);
          else scrollEpubToFragment(content, fragment);
          epubSavePosition(true);
          renderEpubBookmarks();
        }
      })
      .catch(function (e) {
        if (seq !== epubSeq || !window.__epubActive || epubPath !== reqPath) return;
        if (content) renderIntoIsolatedHost(content, "<p style='padding:24px;color:#c0392b'>页面加载失败：" + String(e) + "</p>", EPUB_BASE_CSS);
      });
  }

  /** 点击正文里的目录 / 章节链接：解析相对路径并切到对应章节，绝不触发 WebView 原生导航。 */
  function handleEpubLink(href) {
    if (!window.__epubActive || !epubPath) return;
    const raw = String(href || "").trim();
    if (!raw || /^javascript:/i.test(raw)) return;
    if (/^(https?:|mailto:|data:)/i.test(raw)) {
      if (/^https?:/i.test(raw)) tauriInvoke("open_external_url", { url: raw }).catch(function () {});
      return;
    }
    const hash = raw.indexOf("#");
    const fragment = hash >= 0 ? raw.slice(hash + 1) : "";
    const rel = hash >= 0 ? raw.slice(0, hash) : raw;
    if (!rel) { scrollEpubToFragment(document.getElementById("epub-content"), fragment); return; }
    const baseHref = epubChapters[epubIndex] ? epubChapters[epubIndex].href : "";
    const targetHref = epubResolveHref(baseHref, rel);
    if (!targetHref) return;
    const idx = epubChapters.findIndex(function (ch) {
      return epubNormalize(epubDecodeUri(ch.href)) === targetHref;
    });
    if (idx >= 0) { renderEpubChapter(idx, fragment); return; }
    // 链接目标不在 spine 目录里（如封面 / 附录）：直接按解析后的 ZIP 路径读取
    renderEpubHref(targetHref, fragment);
  }

  /* ---------- EPUB 书签与上次阅读位置（存 appConfig，按路径记忆） ---------- */
  function epubScrollToRatio(content, ratio) {
    if (!content) return;
    const max = Math.max(0, (content.scrollHeight || 0) - (content.clientHeight || 0));
    content.scrollTop = Math.max(0, Math.min(1, Number(ratio) || 0)) * max;
  }
  function epubGetPosition() {
    if (!window.__epubActive || !epubPath || !epubCurrentHref) return null;
    const content = document.getElementById("epub-content");
    const max = content ? Math.max(0, (content.scrollHeight || 0) - (content.clientHeight || 0)) : 0;
    const ratio = max > 0 ? Math.max(0, Math.min(1, (content.scrollTop || 0) / max)) : 0;
    return { path: epubPath, href: epubCurrentHref, scrollRatio: ratio, time: Date.now() };
  }
  function epubSavePosition(immediate) {
    const pos = epubGetPosition();
    if (pos) saveViewerPosition(epubPath, pos, !!immediate);
  }
  function epubRestorePosition(path) {
    const pos = getViewerPosition(path);
    if (!pos || !pos.href || !epubChapters.length) { renderEpubChapter(0); return; }
    const key = epubNormalize(epubDecodeUri(pos.href));
    const idx = epubChapters.findIndex(function (ch) {
      return epubNormalize(epubDecodeUri(ch.href)) === key;
    });
    if (idx >= 0) renderEpubChapter(idx, "", { scrollRatio: pos.scrollRatio });
    else renderEpubHref(pos.href, "", { scrollRatio: pos.scrollRatio });
  }
  function epubToggleBookmark() {
    if (!window.__epubActive || !epubPath || !epubCurrentHref) return;
    const pos = epubGetPosition();
    const key = epubNormalize(epubDecodeUri(epubCurrentHref));
    const list = getViewerBookmarks(epubPath);
    const i = list.findIndex(function (b) {
      return b && b.href && epubNormalize(epubDecodeUri(b.href)) === key;
    });
    if (i >= 0) list.splice(i, 1);
    else {
      const ch = epubChapters.find(function (c) { return epubNormalize(epubDecodeUri(c.href)) === key; });
      list.push({
        href: epubCurrentHref,
        scrollRatio: pos ? pos.scrollRatio : 0,
        label: ch ? ch.title : "当前位置",
        time: Date.now()
      });
    }
    saveViewerBookmarks(epubPath, list);
    renderEpubBookmarks();
    setStatus(i >= 0 ? "已移除书签" : "已添加书签");
  }
  function renderEpubBookmarks() {
    const box = document.getElementById("epub-bookmark-list");
    if (!box) return;
    box.replaceChildren();
    const list = epubPath ? getViewerBookmarks(epubPath) : [];
    const add = document.getElementById("epub-bookmark-add");
    if (add) {
      const key = epubCurrentHref ? epubNormalize(epubDecodeUri(epubCurrentHref)) : "";
      const has = key && list.some(function (b) {
        return b && b.href && epubNormalize(epubDecodeUri(b.href)) === key;
      });
      add.textContent = has ? "✓" : "＋";
    }
    if (!list.length) {
      const em = document.createElement("div");
      em.className = "epub-bookmark-empty";
      em.textContent = "暂无书签";
      box.appendChild(em);
      return;
    }
    list.forEach(function (b) {
      const row = document.createElement("div");
      row.className = "epub-bookmark-item";
      const lab = document.createElement("span");
      lab.className = "epub-bookmark-label";
      lab.textContent = b.label || "当前位置";
      lab.title = lab.textContent;
      lab.addEventListener("click", function () {
        const key = epubNormalize(epubDecodeUri(b.href));
        const idx = epubChapters.findIndex(function (c) {
          return epubNormalize(epubDecodeUri(c.href)) === key;
        });
        if (idx >= 0) renderEpubChapter(idx, "", { scrollRatio: b.scrollRatio });
        else renderEpubHref(b.href, "", { scrollRatio: b.scrollRatio });
      });
      const del = document.createElement("button");
      del.type = "button";
      del.className = "epub-bookmark-del";
      del.textContent = "✕";
      del.title = "删除书签";
      del.setAttribute("aria-label", "删除书签");
      del.addEventListener("click", function (e) {
        e.stopPropagation();
        const key = epubNormalize(epubDecodeUri(b.href));
        const next = getViewerBookmarks(epubPath).filter(function (x) {
          return x && x.href && epubNormalize(epubDecodeUri(x.href)) !== key;
        });
        saveViewerBookmarks(epubPath, next);
        renderEpubBookmarks();
      });
      row.appendChild(lab);
      row.appendChild(del);
      box.appendChild(row);
    });
  }

  /** 「退出阅读」按钮：关闭当前 EPUB 标签，而不是只收视图（否则会剩下一个空标签页）。 */
  function closeEpubTab() {
    const cur = activeTab();
    if (cur && cur.kind === "epub") { closeTab(cur.id); return; }
    const p = epubPath || window.__epubPath;
    const t = p ? tabs.find(function (x) { return x.kind === "epub" && x.path === p; }) : null;
    if (t) { closeTab(t.id); return; }
    exitEpub();
  }

  function exitEpub() {
    epubSavePosition(true);   // 离开前立即落盘阅读位置
    epubSeq++;   // 作废在途章节加载，避免退出后旧内容回灌
    window.__epubActive = false;
    updateEncodingVisible();   // 回到编辑界面，恢复编码选框
    const root = document.getElementById("epub-root");
    if (root) root.classList.add("hidden");
    const content = document.getElementById("epub-content");
    if (content && content.shadowRoot) content.shadowRoot.replaceChildren();
    const ew = document.getElementById("editor-wrap");
    if (ew) ew.style.display = "";
    const tb = document.getElementById("toolbar");
    if (tb) tb.classList.remove("hidden");
    const stb = document.querySelector(".status-bar");
    if (stb) stb.classList.remove("hidden");
    window.__epubPath = null;   // 清除 EPUB 路径标记，恢复「打开位置」对普通文档的定位
    setFilePath("", false);   // 退出阅读后无活动文档：复位路径指示并禁用「打开位置」
    epubChapters = [];
    epubIndex = -1;
    epubPath = null;
    epubCurrentHref = null;
    const bmBox = document.getElementById("epub-bookmark-list");
    if (bmBox) bmBox.replaceChildren();
    epubFindMarks = [];
    epubFindIndex = -1;
    const fb = document.getElementById("epub-find-bar");
    if (fb) fb.classList.add("hidden");
  }

  function bindEpubControls() {
    const prev = document.getElementById("epub-prev");
    const next = document.getElementById("epub-next");
    const tocToggle = document.getElementById("epub-toc-toggle");
    const close = document.getElementById("epub-close");
    const toc = document.getElementById("epub-toc");
    if (prev) prev.addEventListener("click", function () { if (epubIndex > 0) renderEpubChapter(epubIndex - 1); });
    if (next) next.addEventListener("click", function () { if (epubIndex < epubChapters.length - 1) renderEpubChapter(epubIndex + 1); });
    if (tocToggle && toc) tocToggle.addEventListener("click", function () { toc.classList.toggle("hidden"); });
    if (close) close.addEventListener("click", closeEpubTab);
    const bmAdd = document.getElementById("epub-bookmark-add");
    if (bmAdd) bmAdd.addEventListener("click", epubToggleBookmark);
    const content = document.getElementById("epub-content");
    if (content) content.addEventListener("scroll", function () { epubSavePosition(); });
    document.addEventListener("keydown", function (e) {
      if (!window.__epubActive) return;
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
      if (String(e.key || "").toLowerCase() !== "b") return;
      e.preventDefault(); e.stopPropagation();
      epubToggleBookmark();
    });
    // Shadow DOM 内的 <a>/<area> 点击会冒泡到 #epub-content（click 事件 composed），
    // 用 composedPath 取真实链接元素并拦截默认导航，改由 handleEpubLink 切章节。
    if (content) content.addEventListener("click", function (e) {
      if (!window.__epubActive) return;
      const path = e.composedPath ? e.composedPath() : [e.target];
      const a = path.find(function (n) { return n && (n.tagName === "A" || n.tagName === "AREA"); });
      if (!a) return;
      e.preventDefault();
      e.stopPropagation();
      handleEpubLink(a.getAttribute("href"));
    });
    // 查找功能（当前章节内）
    const findToggle = document.getElementById("epub-find-toggle");
    const findBar = document.getElementById("epub-find-bar");
    const findInput = document.getElementById("epub-find-input");
    const findPrev = document.getElementById("epub-find-prev");
    const findNext = document.getElementById("epub-find-next");
    const findClose = document.getElementById("epub-find-close");
    const findCase = document.getElementById("epub-find-case");
    if (findToggle && findBar) findToggle.addEventListener("click", function () {
      findBar.classList.toggle("hidden");
      if (!findBar.classList.contains("hidden") && findInput) findInput.focus();
    });
    if (findInput) {
      findInput.addEventListener("input", runEpubFind);
      findInput.addEventListener("keydown", function (e) {
        if (e.key === "Enter") { e.preventDefault(); if (e.isComposing || e.keyCode === 229) return; epubFindGo(e.shiftKey ? -1 : 1); }
      });
    }
    if (findCase) findCase.addEventListener("change", runEpubFind);
    if (findPrev) findPrev.addEventListener("click", function () { epubFindGo(-1); });
    if (findNext) findNext.addEventListener("click", function () { epubFindGo(1); });
    if (findClose) findClose.addEventListener("click", function () {
      if (findBar) findBar.classList.add("hidden");
      clearEpubFind();
      const fc = document.getElementById("epub-find-count");
      if (fc) fc.textContent = "";
    });
  }

  /* ---------- EPUB 查找（当前章节内，纯前端高亮 + 导航） ---------- */
  function clearEpubFind() {
    const content = document.getElementById("epub-content");
    if (content) {
      const root = content.shadowRoot || content;
      const marks = root.querySelectorAll("mark");
      marks.forEach(function (m) {
        const parent = m.parentNode;
        while (m.firstChild) parent.insertBefore(m.firstChild, m);
        parent.removeChild(m);
        parent.normalize();
      });
    }
    epubFindMarks = [];
    epubFindIndex = -1;
  }

  function runEpubFind() {
    const content = document.getElementById("epub-content");
    const input = document.getElementById("epub-find-input");
    const countEl = document.getElementById("epub-find-count");
    if (!content || !input) return;
    clearEpubFind();
    const q = input.value;
    if (!q) { if (countEl) countEl.textContent = ""; return; }
    const caseSensitive = !!(document.getElementById("epub-find-case") &&
      document.getElementById("epub-find-case").checked);
    let re;
    try {
      const esc = q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      re = new RegExp(esc, caseSensitive ? "g" : "gi");
    } catch (e) { if (countEl) countEl.textContent = "无效"; return; }
    const walker = document.createTreeWalker(content.shadowRoot || content, NodeFilter.SHOW_TEXT, null);
    const textNodes = [];
    let node;
    while ((node = walker.nextNode())) {
      const p = node.parentNode;
      if (p && (p.tagName === "STYLE" || p.tagName === "SCRIPT")) continue;
      if (!node.nodeValue || node.nodeValue.length === 0) continue;
      if (!re.test(node.nodeValue)) continue;
      textNodes.push(node);
    }
    textNodes.forEach(function (tn) {
      const text = tn.nodeValue;
      re.lastIndex = 0;
      const ranges = [];
      let m;
      while ((m = re.exec(text)) !== null) {
        if (m[0].length === 0) { re.lastIndex++; continue; }
        ranges.push([m.index, m.index + m[0].length]);
      }
      // 从后往前包裹，避免索引偏移
      for (let k = ranges.length - 1; k >= 0; k--) {
        const start = ranges[k][0], end = ranges[k][1];
        const r = document.createRange();
        r.setStart(tn, start);
        r.setEnd(tn, end);
        const mark = document.createElement("mark");
        try { r.surroundContents(mark); epubFindMarks.push(mark); } catch (e) { /* 忽略跨节点异常 */ }
      }
    });
    epubFindIndex = epubFindMarks.length ? 0 : -1;
    highlightEpubFind();
  }

  function highlightEpubFind() {
    epubFindMarks.forEach(function (mk, i) { mk.classList.toggle("current", i === epubFindIndex); });
    const cur = epubFindMarks[epubFindIndex];
    const countEl = document.getElementById("epub-find-count");
    if (countEl) countEl.textContent = epubFindMarks.length
      ? ((epubFindIndex + 1) + "/" + epubFindMarks.length) : "0";
    if (cur) cur.scrollIntoView({ block: "center", behavior: "smooth" });
  }

  function epubFindGo(delta) {
    if (!epubFindMarks.length) return;
    epubFindIndex = (epubFindIndex + delta + epubFindMarks.length) % epubFindMarks.length;
    highlightEpubFind();
  }

  /** 切换上一个 / 下一个文件（delta = -1 / +1）；到头即停，不循环 */
  function goSibling(delta) {
    if (!siblingFiles.length || siblingIndex < 0) return;
    const ni = siblingIndex + delta;
    if (ni < 0 || ni >= siblingFiles.length) return;
    openPathInTab(siblingFiles[ni]);   // 上一个 / 下一个也各开一个标签，不覆盖当前文档
  }

  /** 根据当前导航状态启用 / 禁用两个按钮 */
  function updateNavButtons() {
    if (!toolbar) return;
    const prev = toolbar.querySelector('[data-action="prevfile"]');
    const next = toolbar.querySelector('[data-action="nextfile"]');
    const enabled = siblingFiles.length > 1;
    if (prev) prev.disabled = !(enabled && siblingIndex > 0);
    if (next) next.disabled = !(enabled && siblingIndex >= 0 && siblingIndex < siblingFiles.length - 1);
  }

  /** 按类型序列化「当前文档」为可写盘文本；保存与「留临时副本」共用同一口径。 */
  function serializeCurrentForSave(kind, prevKind) {
    if (kind === "markdown") return serializeMarkdown();
    if (kind === "json" || kind === "svg" || kind === "text") {
      // 同格式保存：右侧原文就是真相（json/svg 打开即分栏，text 打开即原文栏）。
      // 跨格式另存必须按「当前文档」取文本：纯 WYSIWYG 编辑 md 时 sourceView 并不同步，
      // 直接取会写出上一次残留的空内容，表现为「另存为 .json 后内容丢失」。
      if (!prevKind || prevKind === kind) return sourceView.value;
      if (sourceMode || textMode || splitMode) return sourceView.value;
      if (prevKind === "markdown") return serializeMarkdown();
      if (prevKind === "json" || prevKind === "svg" || prevKind === "text") return sourceView.value;
      return buildFullDocument();
    }
    return buildFullDocument();
  }

  /** 保存当前内容到指定路径（按类型决定序列化方式） */
  async function saveFileWithContent(path, kind, prevKind, opts) {
    opts = opts || {};
    const content = serializeCurrentForSave(kind, prevKind);
    if (kind === "markdown") {
      const loss = estimateMdTextLoss(editor.innerHTML, content);
      if (loss > 0.15) {
        showToast("⚠️ 保存的 MD 可能丢失约 " + Math.round(loss * 100) + "% 文本，建议另存备份核对");
        setStatus("⚠️ MD 往返可能丢失内容，已照常保存", true);
      }
    }
    try {
      // 格式元数据原样回传：BOM 与行尾由后端还原，保证 GBK/UTF-16/CRLF 保真
      const meta = currentFile || {};
      // 编码优先用调用方显式指定（另存副本时当前文档身份不会被改写）；
      // 否则用下拉当前值（用户可手动改），再否则沿用打开时读到的实际编码。
      const enc = (opts.encoding !== undefined)
        ? (opts.encoding || undefined)
        : ((encodingSelect && encodingSelect.value) || meta.encoding || undefined);
      await tauriInvoke("save_file", {
        path: path,
        kind: kind,
        content: content,
        encoding: enc,
        bom: (opts.bom !== undefined ? opts.bom : meta.bom) || undefined,
        lineEnding: (opts.lineEnding !== undefined ? opts.lineEnding : meta.lineEnding) || undefined,
      });
      clearBackupRecord(path);               // 已落盘，这份副本不再需要自动恢复
      // markSaved=false：只写副本，当前文档的保存基线不能跟着动（否则未保存标记会被误清）
      if (opts.markSaved !== false) {
        savedSignature = contentSignature();   // 关闭保护基线：以"刚落盘的内容"为准
        refreshDirtyMark();                    // 保存成功 = 回到基线，清除未保存标记
      }
      // 路径已经常驻在状态栏左侧，这里只补一句轻提示；不再把整条路径写进右侧统计区
      if (!opts.silent) showToast("已保存");
      if (kind === "markdown") {
        const lossy = detectMdFormatLoss();
        if (lossy.length) {
          showToast("已保存。Markdown 不支持：" + lossy.join("、") + "，重新打开会丢失");
        }
      }
      return { ok: true, content: content };   // 供另存为做跨格式重载
    } catch (e) {
      setStatus("保存失败：" + e, true);
      return { ok: false, content: null };
    }
  }

  /** 保存：有打开的文件则写回，否则走"另存为" */
  async function saveFile() {
    // PDF 模式下，保存走 PDF 模块（写回旋转 / 备注）
    if (window.__pdfActive && window.PDFApp) { window.PDFApp.save(); return; }
    // 未知后缀按文本只读预览：不可写回原文件，但「另存为」副本仍可用
    if (currentFile && currentFile.readOnly) {
      setStatus("只读预览不能写回原文件，请用「另存为」保存副本", true);
      return;
    }
    if (sourceMode) applySourceToEditor();
    // 仅当已有关联路径才写回；path 为 null（新建未保存的文档）走"另存为"。
    if (currentFile && currentFile.path) {
      await saveFileWithContent(currentFile.path, currentFile.kind);
    } else {
      await saveFileAs();
    }
  }

  /** 另存为：弹出保存对话框，按后缀决定类型。
   *  opts.pickEncoding=true：先弹编码 / BOM 窗（在路径框之前），取消则整次另存为中止；
   *  默认（主按钮）：沿用当前编码 / BOM，不弹编码窗，直接选路径。 */
  async function saveFileAs(opts) {
    opts = opts || {};
    const pickEncoding = opts.pickEncoding === true;
    // PDF 模式下，另存为走 PDF 模块（把旋转/备注/水印/签章一并烤进新文件）
    if (window.__pdfActive && window.PDFApp && window.PDFApp.saveAs) { window.PDFApp.saveAs(); return; }
    if (!TAURI) { setStatus("当前环境不支持保存对话框。", true); return; }
    // 源码模式下右侧是唯一真相：先回填编辑区再序列化，防止另存内容陈旧
    if (sourceMode) applySourceToEditor();

    // 编码选择提前到路径框之前：先定格式，再定路径；取消则不弹路径框、不写盘。
    let saveEnc = "", saveBom = "";
    if (pickEncoding) {
      const pick = await askSaveAsEncoding(
        (encodingSelect && encodingSelect.value) || (currentFile && currentFile.encoding) || "",
        (currentFile && currentFile.bom) || ""
      );
      if (!pick) return;
      saveEnc = pick.encoding || "";
      saveBom = pick.bom || "";
    }

    // 过滤器按当前文档格式动态排序：Windows 对话框默认选中首个过滤器，
    // 因此把"正在编辑的格式"放首位——打开 md 默认存 md，打开 html 默认存 html；
    // 未打开/空白文档默认 md（日常以写 md 为主）。
    const _curKind = (currentFile && currentFile.kind) || "markdown";
    const _allFilters = [
      { name: "Markdown", extensions: ["md"], k: "markdown" },
      { name: "HTML", extensions: ["html"], k: "html" },
      { name: "JSON", extensions: ["json"], k: "json" },
      { name: "纯文本", extensions: ["txt"], k: "text" },
      { name: "SVG", extensions: ["svg"], k: "svg" },
      { name: "PDF", extensions: ["pdf"], k: "pdf" },
      // 「所有文件」放末尾：不抢占默认选中的格式过滤器，但要能存任意后缀。
      { name: "所有文件", extensions: ["*"] },
    ].sort(function (a, b) { return (a.k === _curKind ? -1 : 1) - (b.k === _curKind ? -1 : 1); })
     .map(function (f) { return { name: f.name, extensions: f.extensions }; });
    let path;
    try {
      // defaultPath 传当前文件完整路径：保存框直接定位到所在目录并预填文件名，
      // 未命名文档（无 path）则不传，让系统走默认目录。
      path = await tauriSave({
        defaultPath: (currentFile && currentFile.path) || undefined,
        filters: _allFilters,
      });
    } catch (e) {
      setStatus("保存失败：" + e, true);
      return;
    }
    if (!path) return;
    if (/\.pdf$/i.test(path)) { await exportEditorPDF(path); return; }
    // 自动补全扩展名：用户未输入扩展名时按当前文档类型补齐（Windows 保存框未自动补时兜底）。
    // 未打开任何文档时默认补 .md（日常以写 md 为主）；html 文档另存仍补 .html。
    const _base = path.split(/[\\/]/).pop();
    if (!/\./.test(_base)) {
      const _ext = (currentFile && currentFile.kind === "markdown") ? ".md"
                 : (currentFile && currentFile.kind === "svg") ? ".svg"
                 : (currentFile && currentFile.kind === "html") ? ".html"
                 : (currentFile && currentFile.kind === "json") ? ".json"
                 : (currentFile && currentFile.kind === "text") ? ".txt"
                 : ".md";
      path += _ext;
    }
    const kind = detectKindFromPath(path);
    // 主按钮「按默认编码另存」不走编码窗：沿用当前编码 / BOM（顶栏下拉或文件实际编码）。
    // 两种模式都按当前内存文本写新文件，不重读磁盘、原文件保持不动。
    if (!pickEncoding) {
      saveEnc = (encodingSelect && encodingSelect.value) || (currentFile && currentFile.encoding) || "";
      saveBom = (currentFile && currentFile.bom) || "";
    }
    // 「另存副本」：当前已是磁盘文件且用户选了不同路径。此时不接管当前标签身份，
    // 写盘后把新文件另开一个标签，原文档留在原标签继续编辑。
    // 未命名草稿（无 path）的另存是「给当前文档命名」，仍走接管身份的流程。
    const copyToNewTab = opts.openInNewTab === true &&
      !!(currentFile && currentFile.path) &&
      path !== currentFile.path;
    // md → html 特例：不切换编辑对象（md 渲染成的 html 没有继续编辑的价值），
    // 而是写一份带排版样式的独立网页（与「导出」同产物），当前文档仍是 .md。
    // 未保存的新草稿除外——用户正在给文档命名，按真正的转格式处理。
    if (kind === "html" && currentFile && currentFile.kind === "markdown" && currentFile.path) {
      try {
        const enc = saveEnc || undefined;
        await awaitLocalImages();
        await tauriInvoke("save_file", { path, kind: "html", content: buildExportDocument(), encoding: enc, bom: saveBom || undefined });
        if (copyToNewTab) {
          showToast("已存为独立网页");
          if (!(await openPathInTab(path))) setStatus("已存为独立网页，但新标签打开失败", true);
        } else {
          showToast("已存为独立网页，当前仍编辑原 Markdown 文档");
        }
      } catch (e) {
        setStatus("保存失败：" + e, true);
      }
      return;
    }
    // 另存副本：只写新文件，当前文档 / 当前标签身份都不动，写完后新文件另开标签。
    if (copyToNewTab) {
      const prevKindCopy = (currentFile && currentFile.kind) || null;
      const w = await saveFileWithContent(path, kind, prevKindCopy, {
        encoding: saveEnc || "utf-8",
        bom: saveBom,
        lineEnding: (currentFile && currentFile.lineEnding) || newFileLineEnding(),
        markSaved: false,   // 原文档的未保存状态不能被这次副本写盘清掉
        silent: true,
      });
      if (!w || !w.ok) return;
      if (!(await openPathInTab(path))) {
        setStatus("已另存为「" + baseName(path) + "」，但新标签打开失败", true);
        return;
      }
      showToast("已另存为「" + baseName(path) + "」，原文档保留在原标签");
      return;
    }
    const prevKind = currentFile ? currentFile.kind : null;
    const prevMeta = currentFile || {};
    // 另存为接管新文件身份：编码 / BOM 用本次所选（「自动」落盘为 UTF-8），
    // 行尾仍沿用原文件；写到了自己选定的新路径，不再是只读预览。
    currentFile = {
      path: path,
      kind: kind,
      encoding: saveEnc || "utf-8",
      bom: saveBom,
      // 没有原文件（新草稿直接另存）时按设置里的「新文件行尾」，默认跟随系统
      lineEnding: prevMeta.lineEnding || newFileLineEnding(),
      readOnly: false,
    };
    // 同步顶栏下拉口径，但直接赋值不派发 change——否则会按新编码重读磁盘、把内容冲掉。
    if (encodingSelect) encodingSelect.value = saveEnc;
    if (typeof updateEditorStatus === "function") updateEditorStatus();
    renderToolbar();   // 另存为可能改类型（如草稿存成 html），重算按钮显隐
    // 同步首屏路径指示与"打开位置"按钮（否则另存为之后仍显示"未打开文件"且按钮灰掉）
    setFilePath(path, true);
    const name = path.split(/[\\/]/).pop() || path;
    const r = await saveFileWithContent(path, kind, prevKind);
    // 跨格式另存（如 html→md）：当前窗口接管新文件身份，按新格式重载视图。
    // 不重载的话：分栏右侧还是按旧格式填的源码、工具栏重渲染后 active 态丢失。
    // （md→html 特例已在上面提前返回；md→md / html→html 同格式无需重载。）
    if (r && r.ok && prevKind && prevKind !== kind) {
      if (kind === "svg" && prevKind !== "svg") {
        // 内容不是 SVG 源码（是 md/html 文本），存出的 .svg 无法正常预览，仅提示不重载
        showToast("已按原文本存为 .svg，但内容并非 SVG 源码，图形预览可能为空");
      } else {
        reloadAfterTranscode(kind, r.content);
        setFilePath(path, true);   // 重载内部可能重置路径指示，这里再钉一次
      }
    }
    // 标题放重载之后：loadMarkdown 会把标题重置回「墨笺」
    setDocTitle(name + " · 墨笺");
    // 另存为改变了文件身份：同步标签名 / 路径 / 快照，并写进会话恢复列表
    const at = activeTab();
    if (at) {
      at.path = path; at.kind = kind; at.title = baseName(path);
      captureActiveTab();
      renderTabs();
      await persistOpenTabs();   // 必须等写完：改名后立刻关窗也能记住新路径
    }
  }

  /** 跨格式另存后按新格式重载视图：等价于"重新打开刚存的文件"，但保留用户当前的
   *  分栏 / 原文视图模式。内容以刚落盘的文本为准（新格式下的规范形态）。 */
  function reloadAfterTranscode(kind, content) {
    const wasSplit = splitMode, wasSource = sourceMode;
    if (sourceMode) exitSourceMode();
    else if (splitMode) exitSplitMode();
    if (kind === "markdown") {
      loadMarkdown(content);
      savedSignature = content;
    } else if (kind === "json") {
      // 跨格式另存成 .json：内容可能不是合法 JSON（如 md 原文），loadJson 会保留原文并提示，
      // 绝不按 HTML 重载——那会让用户以为刚写的内容丢了。
      loadJson(content);
      savedSignature = content;
    } else if (kind === "svg") {
      loadSvg(content);        // 内部已进入分栏（左预览右源码）
      savedSignature = content;
    } else if (kind === "text") {
      loadTextFile({ content: content, readOnly: false });
      savedSignature = content;
    } else {
      loadHtmlDocument(content);
      savedSignature = serializedEditorHtml(false);
    }
    // svg / text / json 的加载函数内部已确定视图形态（svg/json 强制分栏、text 原文栏），
    // 不能再按旧的 wasSplit/wasSource 覆盖。
    if (kind !== "svg" && kind !== "text" && kind !== "json") {
      if (wasSplit) enterSplitMode();
      else if (wasSource) enterSourceMode();
    }
    invalidateSplitMap();
  }

  /** 另存为 PDF：复用浏览器打印管线（与 PDF 模块 printPdf 同机制），
   *  经系统「另存为 PDF / Microsoft Print to PDF」落盘，文件名预填为用户所选。
   *  说明：打印对话框由系统接管，最终文件位置/文件名在对话框中确认；
   *  这里只负责把编辑器内容排成可打印文档并以所选名字预填对话框。 */
  async function exportEditorPDF(pdfPath) {
    await awaitLocalImages();
    const content = taskChipsToInputs(serializedEditorHtml(true));
    const styleCss =
      ".ep-body{font-family:-apple-system,BlinkMacSystemFont,\"Segoe UI\",Roboto," +
      "\"Helvetica Neue\",Arial,\"PingFang SC\",\"Microsoft YaHei\",sans-serif;" +
      "line-height:1.7;color:#1f2937;max-width:820px;margin:0 auto;padding:24px;}" +
      ".ep-body h1,.ep-body h2,.ep-body h3,.ep-body h4,.ep-body h5,.ep-body h6{line-height:1.3;margin:1.2em 0 .6em;}" +
      ".ep-body h1{font-size:2em;} .ep-body h2{font-size:1.6em;} .ep-body h3{font-size:1.3em;} .ep-body h4{font-size:1.1em;}" +
      ".ep-body p{margin:.6em 0;}" +
      ".ep-body a{color:#2563eb;}" +
      ".ep-body blockquote{border-left:4px solid #d1d5db;margin:1em 0;padding:.4em 1em;color:#4b5563;background:#f9fafb;}" +
      ".ep-body code{background:#f3f4f6;padding:.15em .4em;border-radius:4px;font-family:Consolas,Menlo,monospace;font-size:.9em;}" +
      ".ep-body pre{background:#f3f4f6;padding:12px;border-radius:6px;overflow:auto;}" +
      ".ep-body pre code{background:none;padding:0;}" +
      ".ep-body table{border-collapse:collapse;width:100%;margin:1em 0;}" +
      ".ep-body td,.ep-body th{border:1px solid #d1d5db;padding:8px;}" +
      ".ep-body img{max-width:100%;height:auto;}" +
      ".ep-body hr{border:none;border-top:1px solid #d1d5db;margin:1.5em 0;}" +
      ".ep-body ul,.ep-body ol{margin:.6em 0;padding-left:1.6em;}" +
      "@media print{.ep-body{max-width:none;margin:0;}}";
    const container = document.createElement("div");
    container.id = "editor-print";
    container.innerHTML = "<style>" + styleCss + "</style><div class=\"ep-body\">" + content + "</div>";
    document.body.appendChild(container);
    const base = (pdfPath.split(/[\\/]/).pop() || "document").replace(/\.pdf$/i, "");
    document.title = base; // 让打印对话框默认文件名取用户所选
    setStatus("已调起打印：在对话框中选择「另存为 PDF / Microsoft Print to PDF」，文件名默认为「" + base + "」");
    setTimeout(function () {
      window.print();
      setTimeout(function () {
        if (container.parentNode) container.parentNode.removeChild(container);
        refreshDirtyMark();   // 打印临时改过标题，恢复带 ● 前缀的正式标题
      }, 500);
    }, 120);
  }

  /** 拖入多个文件：每个文件各开一个标签（同路径已开则直接激活），不覆盖当前编辑内容。 */
  async function handleDroppedFiles(paths) {
    for (let i = 0; i < paths.length; i++) await openPathInTab(paths[i]);
  }

  /** 单实例交接：外部（双击关联文件 / 再次启动）请求在已有窗口打开某个文件。
      路径为空即「把窗口提到前台」，Rust 侧已经做过聚焦，这里不用再管。 */
  async function openExternalPath(path) {
    if (!path) return;
    try { await openPathInTab(path); }
    catch (e) { setStatus("打开失败：" + e, true); }
  }

  /** 注册交接监听并取走启动期间缓冲的路径。窗口模式下（设置=打开到新窗口）
      Rust 不会走交接，第二个进程自己建窗口，这里自然收不到事件。 */
  async function setupExternalOpen() {
    if (!TAURI) return;
    try {
      await tauriListen("mojian://external-open", function (ev) {
        openExternalPath(ev && ev.payload ? ev.payload.path : null);
      });
    } catch (e) {
      // 监听失败不致命：仍可走一次性取队列
    }
    let queued = [];
    try { queued = await tauriInvoke("take_pending_open"); } catch (e) { queued = []; }
    for (let i = 0; i < (queued || []).length; i++) await openExternalPath(queued[i]);
  }

  /** 在新窗口中打开文件（独立应用实例）。Rust 侧 open_new_instance 经
      initialization_script 注入 window.__OPEN_PATH__，新窗口 init 检测到后自动加载。 */
  function openInNewInstance(path) {
    if (!TAURI) return;
    tauriInvoke("open_new_instance", { path: path }).catch(function (e) {
      setStatus("打开新实例失败：" + e, true);
    });
  }

  async function setupDragDrop() {
    if (!TAURI) return;
    try {
      await tauriListen("tauri://drag-drop", function (event) {
        const paths = (event && event.payload && event.payload.paths) || [];
        if (!paths.length) return;
        handleDroppedFiles(paths);
      });
    } catch (e) {
      // 拖放监听失败不致命
    }
  }

  /* =====================================================================
   * 排版（设置 → 编辑器）：字号 / 行高 / 段距 / 字体 / Tab 宽度
   * 全部落到 CSS 变量，编辑区、源码栏、Markdown 行号栏共用同一组值；
   * 只影响显示，不写进 .md / .html 内容，也不改保存口径。
   * 字体候选表 FONT_CHOICES 在配置定义处（脚本加载期就要用来填下拉）。
   * ===================================================================== */
  /** 数值夹取：配置手改坏了也不至于把排版炸掉 */
  function clampNum(v, min, max, fallback) {
    const n = parseFloat(v);
    if (!isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  }

  function fontStackOf(kind, id) {
    const list = FONT_CHOICES[kind] || [];
    for (let i = 0; i < list.length; i++) if (list[i].id === (id || "")) return list[i].stack;
    return "";
  }

  /** 把配置里的排版参数写进 CSS 变量。缩放倍率在此相乘，始终保持「字号×倍率」。 */
  function applyTypography() {
    const c = getConfig();
    const root = document.documentElement;
    const es = clampNum(c.editorFontSize, 12, 24, 16);
    const ss = clampNum(c.sourceFontSize, 10, 20, 14);
    const elh = clampNum(c.editorLineHeight, 1.2, 2.2, 1.7);
    const slh = clampNum(c.sourceLineHeight, 1.2, 2.2, 1.6);
    const ps = clampNum(c.paraSpacing, 0.2, 1.2, 0.6);
    const ts = [2, 4, 8].indexOf(parseInt(c.tabSize, 10)) >= 0 ? parseInt(c.tabSize, 10) : 4;
    // 缩放只乘字号：画布宽度、工具栏、行号栏容器都不变（元素级 zoom 会连画布一起缩）
    root.style.setProperty("--editor-font-size", (es * currentZoom) + "px");
    root.style.setProperty("--source-font-size", (ss * currentZoom) + "px");
    root.style.setProperty("--editor-line-height", String(elh));
    root.style.setProperty("--source-line-height", String(slh));
    root.style.setProperty("--para-spacing", ps + "em");
    root.style.setProperty("--tab-size", String(ts));
    // 字体：空串表示用 CSS 里的默认栈，此时移除内联变量让样式表兜底
    const bf = fontStackOf("body", c.editorFontFamily);
    const sf = fontStackOf("source", c.sourceFontFamily);
    if (bf) root.style.setProperty("--editor-font-family", bf);
    else root.style.removeProperty("--editor-font-family");
    if (sf) root.style.setProperty("--source-font-family", sf);
    else root.style.removeProperty("--source-font-family");
    // Markdown 行号条的字号跟随正文字号，避免正文变大后行号显得过小
    currentGutterFontPx = Math.max(10, Math.round(es * 0.75 * currentZoom));
    currentLinePx = es * elh * currentZoom;   // 渲染侧行号条一格的高度（px）
    root.style.setProperty("--editor-gutter-font-size", currentGutterFontPx + "px");
    return { es, ss, elh, slh, ps, ts };
  }

  /** Tab 键插入的缩进内容：空格按 Tab 宽度补齐，或直接插制表符。 */
  function tabIndent() {
    const c = getConfig();
    const ts = [2, 4, 8].indexOf(parseInt(c.tabSize, 10)) >= 0 ? parseInt(c.tabSize, 10) : 4;
    return c.useTabs ? "\t" : new Array(ts + 1).join(" ");
  }
  // CM6 源码编辑器按下 Tab 时调用同一口径（见 vendor/cm6.min.js 的 insertTabIndent）
  window.__MOJIAN_TAB_TEXT__ = tabIndent;

  /* =====================================================================
   * 缩放（页面 Zoom）：优先走 Tauri webview.setZoom，否则 CSS zoom 兜底
   * ===================================================================== */
  function clampZoom(v) { return Math.min(2, Math.max(0.5, v)); }

  function applyZoom(scale, persist) {
    currentZoom = clampZoom(scale);
    // 字号由 applyTypography 统一写变量（字号×倍率），此处只负责倍率本身
    applyTypography();
    updateLineGutter();   // 字号变了，行号行高与滚动位置要跟着重算
    scheduleEditorGutter(true);   // 渲染侧块位置/行高也跟着变
    const zl = document.getElementById("zoom-label");
    if (zl) zl.textContent = Math.round(currentZoom * 100) + "%";
    if (persist !== false) {
      try { localStorage.setItem("editorZoom", String(currentZoom)); } catch (e) {}
    }
  }

  function zoomIn() { applyZoom(currentZoom + 0.1); }
  function zoomOut() { applyZoom(currentZoom - 0.1); }

  /* =====================================================================
   * 源码视图切换
   * ===================================================================== */
  function applySourceToEditor() {
    if (!sourceMode) return;
    // 纯文本模式：右侧原文即真相，绝不回填进富文本编辑器（否则会被包成 HTML 写回）
    if (textMode || (currentFile && currentFile.kind === "text")) return;
    const src = sourceView.value;
    if (currentFile && currentFile.kind === "json") {
      const p = parseJsonLoose(src);
      if (p.ok) { currentJson = p.data; jsonOk = true; jsonHasComments = p.hadComments; renderJsonTable(); }
      else { setStatus("JSON 仍有语法错误：" + (p.error && p.error.message || p.error), true); }
      return;
    }
    if (currentFile && currentFile.kind === "markdown") {
      loadMarkdown(src);
    } else {
      editor.innerHTML = sanitizeHtmlString(src);
      history = [takeSnapshot()];
      historyIndex = 0;
      lastWasCommand = true;
      lastChangeTs = Date.now();
      updatePlaceholder();
      updateToolbarState();
      resolveLocalImages(editor);
    }
  }

  /** 同步源码/分栏/大纲按钮高亮态 */
  function setSourceBtnActive() {
    const srcBtn = toolbar.querySelector('[data-action="source"]');
    if (srcBtn) srcBtn.classList.toggle("active", sourceMode || splitMode);
    const spBtn = toolbar.querySelector('[data-action="split"]');
    if (spBtn) spBtn.classList.toggle("active", splitMode);
    const olBtn = toolbar.querySelector('[data-action="outline"]');
    if (olBtn) olBtn.classList.toggle("active", !!(editorWrap && editorWrap.classList.contains("outline-open")));
  }

  function enterSourceMode() {
    if (textMode) return;   // 纯文本模式常驻全屏原文栏，无需 / 不允许再切换
    if (splitMode) exitSplitMode();
    if (sourceMode) return;
    let src;
    if (currentFile && currentFile.kind === "markdown") {
      src = serializeMarkdown();
    } else if (currentFile && currentFile.kind === "json") {
      src = sourceView.value; // JSON 源码即真相
    } else if (currentFile && currentFile.kind === "svg") {
      src = sourceView.value; // SVG 下右侧源码才是真相，不要被渲染 DOM 覆盖
    } else if (currentFile && currentFile.kind === "text") {
      src = sourceView.value; // 纯文本源码即真相
    } else {
      // HTML：按层级缩进后显示，长文档不再是一整行标签串
      src = prettyHtmlFragment(serializedEditorHtml(false));
    }
    sourceView.value = src;
    editor.style.display = "none";
    sourceView.style.display = "block";
    sourceMode = true;
    // 进入源码模式：撤销栈以当前源码为起点，撤销/重做仅在该栏（textarea）历史内有效，
    // 不会越界退回到进入前左侧渲染区的状态（视觉上会更直观）。
    history = [takeSnapshot()];
    historyIndex = 0;
    lastWasCommand = true;
    lastChangeTs = Date.now();
    if (editorWrap) editorWrap.classList.add("source");
    toolbar.classList.add("source-mode");
    setSourceBtnActive();
    sourceFind = null;
    sourceView.focus();
    highlightSource();
    refreshDirtyMark();   // 源码模式签名口径切换（以源码栏文本为准），刷新脏标记
    paintEditorGutter();  // 进入纯源码：隐藏渲染侧行号
  }

  function exitSourceMode() {
    if (!sourceMode) return;
    applySourceToEditor();
    sourceView.style.display = "none";
    editor.style.display = "";
    sourceMode = false;
    if (editorWrap) editorWrap.classList.remove("source");
    toolbar.classList.remove("source-mode");
    setSourceBtnActive();
    sourceFind = null;
    editor.focus();
    refreshDirtyMark();   // 回到可视化编辑：签名口径切回编辑器内容
    paintEditorGutter();  // 退出纯源码：按新布局重算行号栏位置
  }

  /** 进入分栏：左渲染区 + 右源码并排显示，双向防抖同步 */
  function enterSplitMode() {
    if (textMode) return;   // 纯文本模式没有「左渲染」概念，禁止分栏
    if (splitMode) return;
    if (sourceMode) exitSourceMode();
    invalidateSplitMap(); // 重新进入分栏：块级映射按当前内容重建
    let src;
    if (currentFile && currentFile.kind === "markdown") src = serializeMarkdown();
    else if (currentFile && currentFile.kind === "json") src = sourceView.value; // JSON 源码即真相
    else if (currentFile && currentFile.kind === "svg") src = sourceView.value;
    else if (currentFile && currentFile.kind === "text") src = sourceView.value;
    else src = prettyHtmlFragment(serializedEditorHtml(false));   // HTML：缩进后可读
    sourceView.value = src;
    editor.style.display = "";
    sourceView.style.display = "block";
    // 单栏下滚动主体是 .editor-wrap，先记下阅读位置；切到分栏后滚动主体换成 .editor，
    // 位置必须搬过去，否则这里残留的 scrollTop 会把两栏一起推到视口外（两页看似空白）。
    const keepScroll = editorWrap ? (editorWrap.scrollTop || 0) : 0;
    if (editorWrap) editorWrap.classList.add("split");
    toolbar.classList.add("split");
    splitMode = true;
    setSourceBtnActive();
    sourceFind = null;
    highlightSource();
    saveConfig({ sourceSplit: true });
    if (editorWrap) editorWrap.scrollTop = 0;
    if (editor) editor.scrollTop = Math.min(keepScroll, Math.max(0, editor.scrollHeight - editor.clientHeight));
    // 首开分栏时源码行号栏还停在启动时的空文档状态（只有 1 行），
    // sourceView.value 刚写入当前文档，必须同步重绘，不能等用户编辑才补。
    updateLineGutter(true);
    // 分栏把画布宽度砍半、左缘移到灰边起点：行号层是 .editor-wrap 的绝对定位子项，
    // 必须立刻按新几何重算 left，否则沿用单栏值会落进白画布。
    paintEditorGutter();
    // 右栏跟到「左栏视口上 1/3 处」所在块，别让用户进分栏后自己找位置
    syncSourceToEditorViewport();
  }

  /** 退出分栏（回到单视图可视化） */
  function exitSplitMode() {
    if (!splitMode) return;
    // 分栏时滚动在左栏 .editor 上，退出后交回 .editor-wrap
    const keepScroll = editor ? (editor.scrollTop || 0) : 0;
    if (editorWrap) editorWrap.classList.remove("split");
    toolbar.classList.remove("split");
    sourceView.style.display = "none";
    splitMode = false;
    if (editor) editor.scrollTop = 0;
    if (editorWrap) editorWrap.scrollTop = keepScroll;
    setSourceBtnActive();
    sourceFind = null;
    saveConfig({ sourceSplit: false });
    // 退出分栏后画布回到居中宽卡：同样必须重算，否则行号贴着主窗口左侧。
    paintEditorGutter();
  }

  function toggleSplitMode() {
    if (textMode) return;   // 纯文本模式常驻原文视图，分栏无意义
    if (splitMode) exitSplitMode();
    else enterSplitMode();
  }

  function toggleSourceMode() {
    if (textMode) return;   // 纯文本模式常驻原文视图，按钮已隐藏，这里兜住快捷键/事件残留
    if (splitMode) { exitSplitMode(); enterSourceMode(); return; }
    if (sourceMode) exitSourceMode();
    else enterSourceMode();
  }

  /** 切换源码栏（source-view）是否自动换行；结果持久化到配置 */
  function setSoftWrap(on) {
    softWrap = !!on;
    if (sourceView) {
      sourceView.wrap = softWrap ? "soft" : "off";
      sourceView.classList.toggle("wrap-off", !softWrap);
    }
    const b = toolbar.querySelector('[data-action="softwrap"]');
    if (b) b.classList.toggle("active", softWrap);
    updateLineGutter();   // 换行开/关会改变每行的视觉高度，行号要重排
    // 大文档手动切回软换行：换行后行高可变、CM6 估算误差大，重新预热让高度收敛
    if (softWrap && sourceView.value && sourceView.value.split("\n").length >= AUTO_NOWRAP_LINES / 2 &&
        typeof window.__CM6_WARM_HEIGHTS__ === "function") {
      setTimeout(function () { window.__CM6_WARM_HEIGHTS__(); }, 0);
    }
    saveConfig({ softWrap: softWrap });
  }

  /* =====================================================================
   * 新建文档（选择 HTML / Markdown）
   * ===================================================================== */
  const newDialog = document.getElementById("new-dialog");

  function openNewDialog() {
    if (newDialog) openModal(newDialog);
  }

  async function confirmNewFile(kind) {
    // 多标签：新建不再开新窗口，在当前窗口加一个空白标签；
    // 「在新窗口打开」仍由标签右键菜单提供。
    await newBlankTab(kind === "html" ? "html" : "markdown");
    setStatus(kind === "html" ? "已新建 HTML 标签" : "已新建 Markdown 标签");
  }

  /* =====================================================================
   * 打开文件所在位置（Rust 命令）+ 标题路径显示
   * ===================================================================== */
  function setFilePath(path, hasFile) {
    if (filePathEl) {
      filePathEl.textContent = path || "未打开文件";
      filePathEl.dataset.tip = path || ""; filePathEl.setAttribute('aria-label', path || "");
    }
    if (folderBtn) folderBtn.disabled = !hasFile;
    if (workdirToggleBtn) workdirToggleBtn.disabled = !hasFile;
    // 工作目录跟随当前文件：切换标签/打开文件后刷新侧栏（折叠时也刷，展开即见最新）
    workdirCurrentPath = path || null;
    if (workdirOpen) scheduleWorkdirRefresh();
  }

  /* =====================================================================
   * 比较两个文档：左右并排差分
   * 取数口径与「保存」一致——当前标签取内存里的最新内容（含未保存修改），
   * 其它标签用各自快照还原，所以不必先把文件存盘。PDF / EPUB 没有文本层，不参与。
   * ===================================================================== */
  const COMPARE_KINDS = { markdown: 1, html: 1, text: 1, json: 1, svg: 1 };
  let compareItems = [];
  let compareLeftId = null;
  let compareRightId = null;
  let compareDiffRows = [];      // 有差异的行下标（供上一处 / 下一处跳转）
  let compareFocusIdx = -1;

  /** 取某个标签的源文本；不可对比的类型返回 null */
  function compareTextOfTab(tab) {
    if (!tab || !COMPARE_KINDS[tab.kind]) return null;
    const snap = tab.snap || {};
    if (tab.id === activeTabId) {
      if (tab.kind === "markdown") {
        return (sourceMode || textMode || splitMode) ? sourceView.value : serializeMarkdown();
      }
      if (tab.kind === "html") {
        return (sourceMode || textMode || splitMode) ? sourceView.value : serializedEditorHtml(false);
      }
      return sourceView.value;   // json / svg / text：原文栏即真相
    }
    if (tab.kind === "markdown") {
      return (snap.html != null) ? serializeMarkdown(snap.html) : (snap.source || "");
    }
    return snap.source || "";
  }

  function compareItemLabel(tab) {
    return baseName(tab.path) + (tab.dirty ? " ●" : "");
  }

  function compareFillSelects() {
    [["compare-left", compareLeftId], ["compare-right", compareRightId]].forEach(function (pair) {
      const sel = document.getElementById(pair[0]);
      if (!sel) return;
      sel.replaceChildren();
      if (!pair[1]) {
        const ph = document.createElement("option");
        ph.value = "";
        ph.textContent = "（请选择）";
        ph.selected = true;
        sel.appendChild(ph);
      }
      compareItems.forEach(function (it) {
        const o = document.createElement("option");
        o.value = it.id;
        o.textContent = it.label;
        if (it.id === pair[1]) o.selected = true;
        sel.appendChild(o);
      });
    });
  }

  function compareRender() {
    if (!compareBody) return;
    const L = compareItems.find(function (it) { return it.id === compareLeftId; });
    const R = compareItems.find(function (it) { return it.id === compareRightId; });
    const nameL = document.getElementById("compare-left-name");
    const nameR = document.getElementById("compare-right-name");
    if (nameL) nameL.textContent = L ? L.label : "—";
    if (nameR) nameR.textContent = R ? R.label : "—";
    compareDiffRows = [];
    compareFocusIdx = -1;
    if (!L || !R) {
      compareBody.innerHTML = "";
      if (compareStat) compareStat.textContent = "请在右侧选择一个文档";
      return;
    }
    const res = window.MojianDiff.buildRows(L.text, R.text);
    const s = res.stats;
    if (compareStat) {
      compareStat.innerHTML = "新增 <span class=\"add\">+" + s.added + "</span>"
        + " 删除 <span class=\"del\">−" + s.removed + "</span>"
        + (s.changed ? "（改写 " + s.changed + " 行）" : "")
        + " · 相同 " + s.same + " 行";
    }
    let html = "";
    res.rows.forEach(function (r, i) {
      html += '<div class="cmp-row' + (r.t === "eq" ? "" : " " + r.t) + '" data-i="' + i + '">'
        + '<span class="cmp-no">' + (r.an == null ? "" : r.an) + "</span>"
        + '<span class="cmp-cell">' + r.lhtml + "</span>"
        + '<span class="cmp-no">' + (r.bn == null ? "" : r.bn) + "</span>"
        + '<span class="cmp-cell r">' + r.rhtml + "</span></div>";
      if (r.t !== "eq") compareDiffRows.push(i);
    });
    compareBody.innerHTML = html;
    compareBody.scrollTop = 0;
    compareBody.scrollLeft = 0;
  }

  function compareJump(dir) {
    if (!compareBody) return;
    if (!compareDiffRows.length) {
      showToast("两个文档内容相同，没有差异");
      return;
    }
    compareFocusIdx += dir;
    if (compareFocusIdx < 0) compareFocusIdx = compareDiffRows.length - 1;
    if (compareFocusIdx >= compareDiffRows.length) compareFocusIdx = 0;
    const old = compareBody.querySelector(".cmp-row.cmp-focus");
    if (old) old.classList.remove("cmp-focus");
    const el = compareBody.querySelector('.cmp-row[data-i="' + compareDiffRows[compareFocusIdx] + '"]');
    if (!el) return;
    el.classList.add("cmp-focus");
    // 自己算滚动量：scrollIntoView 在 dialog 里会把整页一起带着滚
    const bodyRect = compareBody.getBoundingClientRect();
    const elRect = el.getBoundingClientRect();
    const top = compareBody.scrollTop + (elRect.top - bodyRect.top) - bodyRect.height / 2 + elRect.height / 2;
    compareBody.scrollTop = Math.max(0, top);
  }

  /** 从磁盘另选一个文件加入对比（不占用标签） */
  async function compareBrowse() {
    if (!TAURI) { setStatus("当前环境不支持文件对话框。", true); return null; }
    let selected;
    try {
      selected = await tauriOpen({
        multiple: false,
        filters: [
          { name: "文本类文档", extensions: ["md", "markdown", "html", "htm", "json", "svg"].concat(TEXT_EXTENSIONS) },
          { name: "所有文件", extensions: ["*"] },
        ],
      });
    } catch (e) {
      setStatus("选择文件失败：" + e, true);
      return null;
    }
    const path = Array.isArray(selected) ? selected[0] : selected;
    if (!path) return null;
    const exist = compareItems.find(function (it) { return it.path === path; });
    if (exist) {
      compareRightId = exist.id;
      compareFillSelects();
      compareRender();
      return exist;
    }
    try {
      const fc = await tauriInvoke("open_file", { path: path });
      const item = { id: "disk:" + path, path: path, label: baseName(path), text: fc.content || "" };
      compareItems.push(item);
      compareRightId = item.id;
      compareFillSelects();
      compareRender();
      return item;
    } catch (e) {
      setStatus("读取文件失败：" + e, true);
      return null;
    }
  }

  function openCompare() {
    if (!compareDialog || !window.MojianDiff) {
      setStatus("对比功能未就绪。", true);
      return;
    }
    captureActiveTab();   // 先把当前标签落进快照，保证下面读到的都是最新内容
    const list = [];
    tabs.forEach(function (t) {
      const text = compareTextOfTab(t);
      if (text == null) return;
      list.push({ id: t.id, path: t.path || "", label: compareItemLabel(t), text: text });
    });
    compareItems = list;
    if (!list.length) {
      showToast("先打开一个文本文档再对比");
      return;
    }
    const cur = list.find(function (it) { return it.id === activeTabId; });
    compareLeftId = cur ? cur.id : list[0].id;
    const other = list.filter(function (it) { return it.id !== compareLeftId; });
    compareRightId = other.length ? other[0].id : null;
    compareFillSelects();
    compareRender();
    openModal(compareDialog);
    // 只开着一个文档：直接把「选文件…」递到用户面前，省一次点击
    if (!compareRightId) compareBrowse();
  }

  /* =====================================================================
   * 工作目录侧栏：右侧全局侧栏，跨 Markdown / HTML / PDF / EPUB 通用。
   * 常驻显示当前标签所在目录，双击文件开新标签、双击目录进入子目录；
   * 与 Markdown 大纲 / PDF 侧栏允许同时显示（不抢左侧宽度）。
   * ===================================================================== */
  let workdirOpen = false;
  let workdirCurrentPath = null;       // 当前文件完整路径（决定显示哪个目录）
  let workdirDir = null;               // 侧栏当前列举的目录（双击子目录后会下钻）
  let workdirEntries = [];
  let workdirTimer = null;
  let workdirSeq = 0;                  // 异步列举序号，丢弃过期结果防竞态

  function workdirDirname(path) {
    if (!path) return null;
    const m = String(path).match(/^(.*)[\\/][^\\/]*$/);
    return m ? m[1] : null;
  }
  function workdirBasename(path) {
    if (!path) return "";
    const m = String(path).match(/[\\/]([^\\/]*)$/);
    return m ? m[1] : String(path);
  }
  /** 上一级目录：先去掉末尾斜杠再找最后一段，避免 "D:/文档" 被误算成自身。
   *  Windows 盘符根补回 "D:/"，Unix 根返回 "/"。 */
  function workdirParent(dir) {
    if (!dir) return null;
    let d = String(dir).replace(/\\/g, "/").replace(/\/+$/, "");
    const i = d.lastIndexOf("/");
    if (i < 0) return null;
    let p = d.slice(0, i);
    if (!p) return "/";
    if (/^[A-Za-z]:$/.test(p)) p += "/";
    return p;
  }
  function workdirLayout() {
    if (!workdirSidebar) return;
    // 只覆盖主内容区：上沿贴标签栏底，下沿贴状态栏顶（状态栏在 body flex 末尾）
    const bar = document.getElementById("tab-bar");
    const sb = document.querySelector(".status-bar");
    const top = bar ? bar.getBoundingClientRect().bottom : 0;
    const bottom = sb ? Math.max(0, window.innerHeight - sb.getBoundingClientRect().top) : 0;
    workdirSidebar.style.top = top + "px";
    workdirSidebar.style.bottom = bottom + "px";
  }
  function applyWorkdirWidth() {
    let w = parseInt(appConfig.workdirWidth, 10);
    if (!isFinite(w) || w < 160) w = 240;
    if (w > 480) w = 480;
    document.documentElement.style.setProperty("--workdir-width", w + "px");
  }
  function setWorkdirOpen(open, persist) {
    workdirOpen = !!open;
    if (workdirSidebar) workdirSidebar.classList.toggle("hidden", !workdirOpen);
    document.body.classList.toggle("workdir-open", workdirOpen);
    if (persist) saveConfig({ workdirOpen: workdirOpen });
    if (workdirToggleBtn) workdirToggleBtn.classList.toggle("active", workdirOpen);
    if (workdirOpen) {
      workdirLayout();
      refreshWorkdir();
      paintEditorGutter();   // 画布右缘退让后，行号层按新几何重算
    } else {
      paintEditorGutter();
    }
  }
  function scheduleWorkdirRefresh() {
    if (workdirTimer) clearTimeout(workdirTimer);
    workdirTimer = setTimeout(function () { workdirTimer = null; refreshWorkdir(); }, 80);
  }
  async function refreshWorkdir(forceDir) {
    if (!workdirOpen || !workdirList) return;
    const dir = forceDir || workdirDirname(workdirCurrentPath) || null;
    if (!dir) {
      workdirEntries = [];
      workdirDir = null;
      renderWorkdir();
      return;
    }
    workdirDir = dir;
    const seq = ++workdirSeq;
    try {
      const list = await tauriInvoke("list_directory", { dir: dir });
      if (seq !== workdirSeq) return;   // 过期结果丢弃
      workdirEntries = Array.isArray(list) ? list : [];
    } catch (e) {
      if (seq !== workdirSeq) return;
      workdirEntries = [];
      setStatus("读取工作目录失败：" + (e && e.message || e), true);
    }
    renderWorkdir();
  }
  function renderWorkdir() {
    if (!workdirList) return;
    if (workdirPathEl) {
      workdirPathEl.textContent = workdirDir || "（未打开本地文件）";
      workdirPathEl.dataset.tip = workdirDir || "";
    }
    // 盘符根（D:/）没有上一级，按钮直接置灰，避免点了没反应
    if (workdirUpBtn) workdirUpBtn.disabled = !workdirDir || !workdirParent(workdirDir);
    workdirList.replaceChildren();
    const frag = document.createDocumentFragment();
    workdirEntries.forEach(function (e) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "workdir-item" + (e.path === workdirCurrentPath ? " current" : "");
      b.dataset.path = e.path || "";
      b.dataset.isDir = e.is_dir ? "1" : "0";
      // 目录单击进入（用户习惯：点文件夹就是要展开）；文件仍双击打开，避免误触顶掉当前文档
      b.addEventListener("click", function () {
        if (e.is_dir) refreshWorkdir(e.path);
      });
      b.addEventListener("dblclick", function () {
        if (!e.is_dir) openPathInTab(e.path);
      });
      const ico = document.createElement("span");
      ico.className = "wd-ico";
      ico.textContent = e.is_dir ? "▸" : "·";
      const name = document.createElement("span");
      name.className = "wd-name";
      name.textContent = e.name || workdirBasename(e.path || "");
      b.appendChild(ico);
      b.appendChild(name);
      frag.appendChild(b);
    });
    workdirList.appendChild(frag);
    if (workdirEmpty) workdirEmpty.classList.toggle("hidden", workdirEntries.length > 0);
  }

  async function openContainingFolder() {
    const path = (currentFile && currentFile.path) || window.__pdfPath || window.__epubPath || null;
    if (!path) {
      setStatus("请先打开一个文件再定位。", true);
      return;
    }
    try {
      await tauriInvoke("open_containing_folder", { path: path });
    } catch (e) {
      setStatus("打开文件位置失败：" + e, true);
    }
  }

  /* 新建对话框与打开位置按钮的事件接线 */
  if (newDialog) {
    const nh = document.getElementById("new-html");
    const nm = document.getElementById("new-md");
    if (nh) nh.addEventListener("click", function () { closeModal(newDialog); confirmNewFile("html"); });
    if (nm) nm.addEventListener("click", function () { closeModal(newDialog); confirmNewFile("markdown"); });
    newDialog.addEventListener("click", function (e) { if (e.target === newDialog) closeModal(newDialog); });
    newDialog.querySelectorAll("[data-close]").forEach(function (b) {
      b.addEventListener("click", function () { closeModal(newDialog); });
    });
  }
  if (folderBtn) folderBtn.addEventListener("click", openContainingFolder);

  /* 工作目录侧栏事件接线 */
  if (workdirToggleBtn) workdirToggleBtn.addEventListener("click", function () { setWorkdirOpen(!workdirOpen, true); });
  const workdirCloseBtn = document.getElementById("workdir-close");
  if (workdirCloseBtn) workdirCloseBtn.addEventListener("click", function () { setWorkdirOpen(false, true); });
  if (workdirUpBtn) workdirUpBtn.addEventListener("click", function () {
    const parent = workdirParent(workdirDir);
    if (parent) refreshWorkdir(parent);
  });
  window.addEventListener("resize", function () { if (workdirOpen) workdirLayout(); });

  /* 比较文档弹窗接线：选择项变化即重算差分；上一处 / 下一处在差异行之间跳 */
  if (compareDialog) {
    compareDialog.querySelectorAll("[data-close]").forEach(function (b) {
      b.addEventListener("click", function () { closeModal(compareDialog); });
    });
    compareDialog.addEventListener("click", function (e) {
      if (e.target === compareDialog) closeModal(compareDialog);
    });
    const cmpLeft = document.getElementById("compare-left");
    const cmpRight = document.getElementById("compare-right");
    if (cmpLeft) cmpLeft.addEventListener("change", function () { compareLeftId = cmpLeft.value; compareRender(); });
    if (cmpRight) cmpRight.addEventListener("change", function () { compareRightId = cmpRight.value || null; compareRender(); });
    const cmpBrowse = document.getElementById("compare-browse");
    if (cmpBrowse) cmpBrowse.addEventListener("click", function () { compareBrowse(); });
    const cmpPrev = document.getElementById("compare-prev");
    const cmpNext = document.getElementById("compare-next");
    if (cmpPrev) cmpPrev.addEventListener("click", function () { compareJump(-1); });
    if (cmpNext) cmpNext.addEventListener("click", function () { compareJump(1); });
  }

  /* =====================================================================
   * 关闭保护：有未保存修改时拦截关窗，弹「保存 / 不保存 / 取消」
   * ===================================================================== */
  function currentWindow() {
    try {
      return (TAURI.window && TAURI.window.getCurrentWindow) ? TAURI.window.getCurrentWindow() : null;
    } catch (e) { return null; }
  }

  /** 当前内容签名（与 savedSignature 同一表示，可直接对比）；
   *  PDF / EPUB 模式有各自的保存语义，返回 null 跳过守卫 */
  function contentSignature() {
    if (!currentFile || window.__pdfActive || window.__epubActive) return null;
    if (currentFile.kind === "svg") return sourceView.value;   // SVG 源码即真相
    if (currentFile.kind === "json") return sourceView.value;  // JSON 源码即真相
    if (currentFile.kind === "text") return sourceView.value;  // 纯文本源码即真相
    if (sourceMode) return sourceView.value;                    // 源码模式下右侧是唯一真相
    if (currentFile.kind === "markdown") return serializeMarkdown();
    return serializedEditorHtml(false);
  }

  function hasUnsavedChanges() {
    if (closeBypass) return false;
    const sig = contentSignature();
    if (sig === null) return false;
    return sig !== savedSignature;
  }

  /** 注册关窗拦截：无修改直接放行（不 preventDefault 即默认关闭）；
   *  有修改则弹确认框。注册失败（旧运行时）时静默退化为系统默认行为。 */
  /** 全部标签里仍带未保存修改的（先采集当前标签，其余标签的基线在各自快照里）。 */
  function dirtyTabsNow() {
    captureActiveTab();
    return tabs.filter(function (t) { return !!t.dirty; });
  }

  function setupCloseGuard() {
    const win = currentWindow();
    if (!win || !win.onCloseRequested) return;
    try {
      win.onCloseRequested(async function (event) {
        saveActiveViewerPosition(true);
        const dirty = dirtyTabsNow();
        if (!dirty.length) return;
        event.preventDefault();
        const cd = document.getElementById("close-dialog");
        const desc = document.getElementById("close-desc");
        if (desc) desc.textContent = "有 " + dirty.length + " 个文件的修改还没保存。" +
          (backupOnCloseEnabled()
            ? "选择「不保存」会在临时目录为每个文件留一份副本。"
            : "选择「不保存」将直接丢弃，不会生成副本。");
        if (cd) openModal(cd);
      });
    } catch (e) {}
  }

  function destroyCurrentWindow() {
    closeBypass = true;   // destroy 不再触发 onCloseRequested，标志位双保险
    const win = currentWindow();
    if (win && win.destroy) win.destroy();
  }

  /* 关闭确认弹窗接线 */
  const closeDialog = document.getElementById("close-dialog");
  if (closeDialog) {
    const cc = document.getElementById("close-cancel");
    const cdx = document.getElementById("close-discard");
    const cs = document.getElementById("close-save");
    if (cc) cc.addEventListener("click", function () { closeModal(closeDialog); });
    if (cdx) cdx.addEventListener("click", async function () {
      // 不保存直接关闭：按「设置 → 其他」决定是否留临时副本（PDF/EPUB 无文本副本）
      if (backupOnCloseEnabled()) {
        const list = dirtyTabsNow();
        for (let i = 0; i < list.length; i++) await backupTab(list[i]);
      }
      closeModal(closeDialog);
      destroyCurrentWindow();
    });
    if (cs) cs.addEventListener("click", async function () {
      const list = dirtyTabsNow();
      for (let i = 0; i < list.length; i++) {
        await activateTab(list[i].id, { force: true });
        await saveFile();
      }
      const left = dirtyTabsNow();
      if (!left.length) { closeModal(closeDialog); destroyCurrentWindow(); }
      else { closeModal(closeDialog); setStatus("还有 " + left.length + " 个文件未保存，未能关闭", true); }
    });
    closeDialog.addEventListener("click", function (e) { if (e.target === closeDialog) closeModal(closeDialog); });
  }

  /* =====================================================================
   * 主题切换（持久化到配置文件）
   * ===================================================================== */
  function applyTheme(theme) {
    document.documentElement.setAttribute("data-theme", theme || "light");
    const sel = document.getElementById("theme-select");
    if (sel) sel.value = theme || "light";
  }

  const themeSelect = document.getElementById("theme-select");
  if (themeSelect) {
    themeSelect.addEventListener("change", function () {
      applyTheme(themeSelect.value);
      saveConfig({ theme: themeSelect.value });
    });
  }

  const encodingSelect = document.getElementById("encoding-select");
  if (encodingSelect) {
    encodingSelect.value = appConfig.defaultEncoding || "";
    encodingSelect.addEventListener("change", function () { onEncodingChanged(); });
  }

  /** 编码下拉切换：用新编码重新读取「当前标签」的磁盘文件并覆盖当前内容。
   *  - 未命名标签 / PDF / EPUB：无文本可重读，仅把选择存为下次打开的默认编码；
   *  - 有未保存修改：先弹确认，取消则把下拉回退到文件原编码，绝不静默丢失编辑；
   *  - 重读成功：保留当前标签、滚动位置与视图模式，回写 encoding / bom / 行尾元数据。 */
  async function onEncodingChanged() {
    const chosen = encodingSelect.value;   // "" = 自动（后端嗅探）
    // 本次切换只重读当前标签，不写全局配置；否则会把其它文件的打开编码一起带偏。
    updateEditorStatus();
    const t = activeTab();
    const path = (t && t.path) || (currentFile && currentFile.path);
    if (!path || isViewerKind(currentFile && currentFile.kind)) return;   // 未命名 / PDF / EPUB 无文本可重读

    // 有未保存修改时先确认，避免切换编码把编辑冲掉
    const dirty = (t && t.dirty) || hasUnsavedChanges();
    if (dirty) {
      const choice = await askTabChoice(
        "切换编码会用新编码重新读取磁盘文件，当前未保存的修改会丢失。",
        { saveLabel: "保存", discardLabel: "不保存" }
      );
      if (choice === "cancel") {
        if (encodingSelect && currentFile) encodingSelect.value = currentFile.encoding || "";
        updateEditorStatus();
        return;
      }
      if (choice === "save") {
        await saveFile();
        if (hasUnsavedChanges()) { setStatus("保存未完成，已取消切换编码", true); return; }
      }
    }

    // 记录当前滚动位置，重读后还原到原处（切换编码是「重看同一文件」，不是打开新文档）
    const sc = {
      wrap: editorWrap ? editorWrap.scrollTop : 0,
      editor: editor ? editor.scrollTop : 0,
      source: sourceView ? sourceView.scrollTop : 0,
      sourceHl: sourceHl ? sourceHl.scrollTop : 0,
    };
    flushTabTimers();
    let ok = false;
    try { ok = await openFileWithPath(path, { scroll: sc, encoding: chosen }); }
    catch (e) { ok = false; }
    if (ok) {
      if (t) {
        captureActiveTab();
        renderTabs();
        persistOpenTabs();
      }
      setStatus("已用「" + (chosen || "自动") + "」重新读取文件");
      showToast("已用新编码重新打开");
    } else {
      // 重读失败（如二进制嗅探拒绝）→ 下拉回退到文件原编码
      if (encodingSelect && currentFile) encodingSelect.value = currentFile.encoding || "";
      updateEditorStatus();
    }
  }

  /* 编码选框只对文本类文档有意义：PDF / EPUB 模式下隐藏。
   * pdf.js open()/close() 与 enterEpub/exitEpub 在模式切换点调用本函数（全局挂载）。 */
  function updateEncodingVisible() {
    const hide = !!(window.__pdfActive || window.__epubActive);
    const sel = document.getElementById("encoding-select");
    if (sel) sel.classList.toggle("hidden", hide);
  }
  window.__updateEncodingVisible = updateEncodingVisible;

  /* =====================================================================
   * 事件绑定
   * ===================================================================== */
  /* =====================================================================
   * 查找 / 替换（遍历文本节点，保持原有格式）
   * ===================================================================== */
  const findBar = document.getElementById("find-bar");
  const findInput = document.getElementById("find-input");
  const replaceInput = document.getElementById("replace-input");
  const findCaseBtn = document.getElementById("find-case");
  const findWordBtn = document.getElementById("find-word");
  const findRegexBtn = document.getElementById("find-regex");
  const findSelBtn = document.getElementById("find-sel");
  const findExpandBtn = document.getElementById("find-expand");
  const findCountEl = document.getElementById("find-count");
  let renderFind = null;    // 渲染区匹配：{ matches:[{node,start,end,groups}], key, idx }
  let sourceFind = null;    // 源码区匹配：{ matches:[{start,end,groups}], key, idx }
  let lastFindSide = "editor"; // 分栏模式：查找/替换跟随当前聚焦面板（editor 渲染区 / source 源码）
  /* 「在选区中查找」的选区快照：{kind:"source",start,end} 或 {kind:"editor",range}。
     开关打开后固定住当时那段选区，之后点开关/翻匹配不会因为焦点转移而丢。 */
  let findSelBounds = null;
  let findSelSeq = 0;       // 选区快照变更计数，参与匹配缓存键

  // 编辑内容会移动匹配位置，使已构建的查找结果失效
  function invalidateFind() { renderFind = null; sourceFind = null; updateFindCount(); }

  /* ---------- 查找选项：Aa（区分大小写）/ ab（全字匹配）/ .*（正则） ---------- */
  /** 读取某个开关按钮的按下态（按钮用 aria-pressed 表达，便于 CSS 与快照共用一套真值） */
  function findToggleState(id) {
    const el = document.getElementById(id);
    return !!(el && el.getAttribute("aria-pressed") === "true");
  }
  function setFindToggle(id, on) {
    const el = document.getElementById(id);
    if (el) el.setAttribute("aria-pressed", on ? "true" : "false");
  }
  function findOpts() {
    const on = function (el) { return !!(el && el.getAttribute("aria-pressed") === "true"); };
    return {
      q: findInput ? findInput.value : "",
      cs: on(findCaseBtn),
      word: on(findWordBtn),
      regex: on(findRegexBtn),
      sel: on(findSelBtn),
    };
  }
  /** 缓存键：任一选项变化都必须让旧匹配失效（选区变化用递增序号参与） */
  function findOptsKey(o) {
    return o.q + "\u0000" + (o.cs ? 1 : 0) + (o.word ? 1 : 0) + (o.regex ? 1 : 0) +
      (o.sel ? "\u0001" + findSelSeq : "");
  }
  /** 全字匹配边界：两侧都不能紧邻字母 / 数字 / 下划线 / 汉字 */
  function isWordBoundary(text, start, end) {
    const isWordCh = function (ch) { return !!ch && /[A-Za-z0-9_\u4e00-\u9fff]/.test(ch); };
    return !isWordCh(text.charAt(start - 1)) && !isWordCh(text.charAt(end));
  }

  /* ---------- 「在选区中查找」：记录选区快照，只保留完全落在选区内的命中 ---------- */
  /** 抓一次当前有效选区（编辑区或源码栏）。空选区/不在编辑区内则保留旧快照。 */
  function captureFindSelection() {
    if (sourceView && (sourceMode || (splitMode && lastFindSide === "source"))) {
      if (sourceView.selectionStart !== sourceView.selectionEnd) {
        findSelBounds = { kind: "source", start: sourceView.selectionStart, end: sourceView.selectionEnd };
        findSelSeq++;
      }
      return;
    }
    const s = window.getSelection();
    if (s && s.rangeCount && !s.isCollapsed) {
      const r = s.getRangeAt(0);
      if (editor.contains(r.startContainer) && editor.contains(r.endContainer)) {
        findSelBounds = { kind: "editor", range: r.cloneRange() };
        findSelSeq++;
      }
    }
  }
  /** 命中（node/start/end）是否完全落在选区 Range 内 */
  function hitWithinRange(bound, node, start, end) {
    if (!bound) return true;
    try {
      const r = document.createRange();
      r.setStart(node, start);
      r.setEnd(node, end);
      return bound.compareBoundaryPoints(Range.START_TO_START, r) <= 0 &&
        bound.compareBoundaryPoints(Range.END_TO_END, r) >= 0;
    } catch (e) { return true; }
  }
  /** 在一段文本里找全部命中。
   *  正则模式额外带回 groups（m.slice()），替换时可按 $1..$9 展开；
   *  非法正则返回空数组而不是抛错——用户正在敲正则，中途不完整是常态。 */
  function findRangesIn(text, o) {
    const out = [];
    if (!text || !o.q) return out;
    if (o.regex) {
      let re;
      try { re = new RegExp(o.q, o.cs ? "g" : "gi"); }
      catch (e) { return out; }
      let m, guard = 0;
      while ((m = re.exec(text)) !== null && guard++ < 20000) {
        if (m[0] === "") { re.lastIndex++; continue; }   // 零宽匹配防死循环
        out.push({ start: m.index, end: m.index + m[0].length, groups: m.slice() });
      }
      return out;
    }
    const hay = o.cs ? text : text.toLowerCase();
    const needle = o.cs ? o.q : o.q.toLowerCase();
    let from = 0, p;
    while ((p = hay.indexOf(needle, from)) !== -1) {
      const end = p + needle.length;
      if (!o.word || isWordBoundary(text, p, end)) out.push({ start: p, end: end });
      from = end;
    }
    return out;
  }
  /** 替换串里的 $1..$9 按本次匹配的捕获组展开（仅正则模式有 groups，其余原样） */
  function expandReplacement(repl, hit) {
    if (!hit || !hit.groups) return repl;
    return repl.replace(/\$(\d)/g, function (_, d) {
      const g = hit.groups[Number(d)];
      return g === undefined ? "" : g;
    });
  }
  /** 匹配计数：显示「当前 / 总数」，无结果显示「无结果」，正则非法显示「正则无效」 */
  function updateFindCount() {
    if (!findCountEl) return;
    const o = findOpts();
    findCountEl.classList.remove("no-match");
    if (!o.q) { findCountEl.textContent = ""; return; }
    if (o.regex) {
      try { new RegExp(o.q, o.cs ? "g" : "gi"); }
      catch (e) { findCountEl.textContent = "正则无效"; findCountEl.classList.add("no-match"); return; }
    }
    const set = (sourceMode || (splitMode && lastFindSide === "source")) ? sourceFind : renderFind;
    const total = set ? set.matches.length : 0;
    if (!total) { findCountEl.textContent = "无结果"; findCountEl.classList.add("no-match"); return; }
    const cur = set.idx >= 0 ? set.idx + 1 : 1;
    findCountEl.textContent = cur + " / " + total;
  }
  let findCountTimer = null;
  /** 输入 / 切换选项时重算计数（不跳转），180ms 防抖避免长文档每次按键全量遍历 */
  function scheduleFindCount() {
    if (findCountTimer) clearTimeout(findCountTimer);
    findCountTimer = setTimeout(function () {
      findCountTimer = null;
      const o = findOpts();
      if (!o.q) { renderFind = null; sourceFind = null; updateFindCount(); return; }
      const key = findOptsKey(o);
      if (sourceMode || (splitMode && lastFindSide === "source")) {
        if (!sourceFind || sourceFind.key !== key) sourceFind = { matches: buildSourceMatches(o), key: key, idx: -1 };
      } else if (!renderFind || renderFind.key !== key) {
        renderFind = { matches: buildRenderMatches(o), key: key, idx: -1 };
      }
      updateFindCount();
    }, 180);
  }

  // 把命中的 range 精确垂直居中到渲染区滚动容器（.editor-wrap）
  function scrollRangeToCenter(range) {
    const wrap = editor.parentElement;
    if (!wrap) return;
    const rect = range.getBoundingClientRect();
    const wrapRect = wrap.getBoundingClientRect();
    const targetY = rect.top - wrapRect.top + rect.height / 2; // 命中点在容器内的相对位置
    wrap.scrollTop = Math.max(0, wrap.scrollTop + targetY - wrap.clientHeight / 2);
  }

  /** 展开 / 收起替换行（VS Code 习惯：默认只显示查找行） */
  function setReplaceOpen(open, focusReplace) {
    if (!findBar) return;
    findBar.classList.toggle("replace-open", !!open);
    if (findExpandBtn) {
      const tip = open ? "收起替换栏" : "展开替换栏";
      findExpandBtn.setAttribute("aria-expanded", open ? "true" : "false");
      findExpandBtn.setAttribute("aria-label", tip);
      findExpandBtn.setAttribute("data-tip", tip);
    }
    if (open && focusReplace && replaceInput) replaceInput.focus();
  }
  /** withReplace=true 时打开即展开替换行（Ctrl+H），否则只显示查找行（Ctrl+F / 工具栏） */
  function openFindBar(withReplace) {
    // 先记录当前聚焦的面板（在焦点转移给查找框之前），用于分栏模式跟随鼠标所在侧
    const ae = document.activeElement;
    if (ae === sourceView) lastFindSide = "source";
    else if (ae === editor || (editor && editor.contains(ae))) lastFindSide = "editor";
    // 打开前先抓一次选区，供「在选区中查找」用（焦点转到查找框后就取不到了）
    captureFindSelection();
    // VS Code 习惯：选中的文字直接带进查找框（单行、不过长时才带，避免整段塞进来）
    if (findInput && !findInput.value) {
      let sel = "";
      if (sourceView && (sourceMode || lastFindSide === "source") && sourceView.selectionStart !== sourceView.selectionEnd) {
        sel = sourceView.value.slice(sourceView.selectionStart, sourceView.selectionEnd);
      } else {
        const s = window.getSelection();
        if (s && s.rangeCount && editor.contains(s.anchorNode)) sel = String(s).trim();
      }
      if (sel && sel.indexOf("\n") < 0 && sel.length <= 120) findInput.value = sel;
    }
    if (findBar) {
      // 顶部浮动：精确贴在工具栏底边下方（工具栏高度随换行/主题变化，按真实位置算）
      // 标签栏在工具栏下方：浮条须贴在标签栏底边，否则会盖住标签
      const tb = document.getElementById("tab-bar") || document.getElementById("toolbar");
      if (tb) {
        const top = tb.getBoundingClientRect().bottom + 6;
        findBar.style.top = top + "px";
      }
      findBar.classList.remove("hidden");
    }
    setReplaceOpen(!!withReplace, false);
    if (withReplace && replaceInput) replaceInput.focus();
    else if (findInput) findInput.focus();
    scheduleFindCount();
  }
  function closeFindBar() {
    if (findBar) findBar.classList.add("hidden");
    const sel = window.getSelection();
    if (sel) sel.removeAllRanges();
    renderFind = null;
    sourceFind = null;
    if (findCountEl) { findCountEl.textContent = ""; findCountEl.classList.remove("no-match"); }
  }
  /* ---------- 渲染区查找：遍历所有文本节点，记录每一处出现，支持上/下翻 ---------- */
  function buildRenderMatches(o) {
    const out = [];
    const bound = (o.sel && findSelBounds && findSelBounds.kind === "editor") ? findSelBounds.range : null;
    const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT, null);
    let n;
    while ((n = walker.nextNode())) {
      if (!n.textContent) continue;
      const hits = findRangesIn(n.textContent, o);
      for (let i = 0; i < hits.length; i++) {
        if (bound && !hitWithinRange(bound, n, hits[i].start, hits[i].end)) continue;
        out.push({ node: n, start: hits[i].start, end: hits[i].end, groups: hits[i].groups });
      }
    }
    return out;
  }
  function selectAndCenter(r) {
    const sel = window.getSelection();
    sel.removeAllRanges();
    const range = document.createRange();
    range.setStart(r.node, r.start);
    range.setEnd(r.node, r.end);
    sel.addRange(range);
    scrollRangeToCenter(range);
  }
  function stepRender(forward) {
    if (!renderFind || !renderFind.matches.length) return -1;
    const m = renderFind.matches;
    let ni = renderFind.idx < 0 ? (forward ? -1 : 0) : renderFind.idx;
    ni = forward ? ni + 1 : ni - 1;
    if (ni >= m.length) ni = 0;
    if (ni < 0) ni = m.length - 1;
    return ni;
  }
  function doFind(forward) {
    if (sourceMode) { doFindSource(forward); return; }
    if (splitMode && lastFindSide === "source") { doFindSource(forward); return; }
    if (!findInput) return;
    const o = findOpts();
    if (!o.q) return;
    const key = findOptsKey(o);
    if (!renderFind || renderFind.key !== key) {
      renderFind = { matches: buildRenderMatches(o), key: key, idx: -1 };
    }
    if (!renderFind.matches.length) { setStatus("未找到：" + o.q); updateFindCount(); return; }
    const ni = stepRender(forward);
    renderFind.idx = ni;
    selectAndCenter(renderFind.matches[ni]);
    updateFindCount();
  }
  function replaceCurrent() {
    if (sourceMode) { replaceCurrentSource(); return; }
    if (splitMode && lastFindSide === "source") { replaceCurrentSource(); return; }
    if (!renderFind || renderFind.idx < 0) { doFind(true); if (!renderFind || renderFind.idx < 0) return; }
    const hit = renderFind.matches[renderFind.idx];
    const key = renderFind.key;
    const repl = expandReplacement(replaceInput ? replaceInput.value : "", hit);
    const node = hit.node;
    const text = node.textContent;
    const before = editor.innerHTML;
    node.textContent = text.slice(0, hit.start) + repl + text.slice(hit.end);
    if (editor.innerHTML !== before) commitHistory();
    lastWasCommand = true;
    const o = findOpts();
    renderFind = { matches: buildRenderMatches(o), key: key, idx: renderFind.idx };
    setStatus("已替换 1 处");
    doFind(true);
  }
  function replaceAll() {
    if (sourceMode) { replaceAllSource(); return; }
    if (splitMode && lastFindSide === "source") { replaceAllSource(); return; }
    const o = findOpts();
    if (!o.q) return;
    const repl = replaceInput ? replaceInput.value : "";
    const matches = buildRenderMatches(o);
    if (!matches.length) { setStatus("未找到：" + o.q); return; }
    const before = editor.innerHTML;
    // 按节点分组，组内从后往前替换，避免偏移错位
    const byNode = Object.groupBy(matches, function (m) { return m.node; });
    let count = 0;
    Object.keys(byNode).forEach(function (key) {
      const list = byNode[key].toSorted(function (a, b) { return b.start - a.start; });
      let text = list[0].node.textContent;
      list.forEach(function (m) {
        text = text.slice(0, m.start) + expandReplacement(repl, m) + text.slice(m.end);
        count++;
      });
      list[0].node.textContent = text;
    });
    if (editor.innerHTML !== before) commitHistory();
    lastWasCommand = true;
    setStatus("已替换 " + count + " 处");
    renderFind = null;
    updateFindCount();
  }

  /* ---------- 源码/分栏视图查找：直接操作 textarea 文本，记录每处字符位置 ---------- */
  // 用镜像 div 精确计算 caret 在 textarea 内的垂直像素位置（考虑长行自动换行撑出多视觉行）
  function caretTopInTextarea(ta, pos) {
    const div = document.createElement("div");
    const s = getComputedStyle(ta);
    const copy = [
      "boxSizing", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft",
      "borderTopWidth", "borderRightWidth", "borderBottomWidth", "borderLeftWidth",
      "fontFamily", "fontSize", "fontWeight", "fontStyle", "letterSpacing",
      "lineHeight", "textTransform", "wordSpacing", "textIndent"
    ];
    copy.forEach(function (p) { div.style[p] = s[p]; });
    div.style.position = "absolute";
    div.style.visibility = "hidden";
    div.style.whiteSpace = "pre-wrap";
    div.style.overflowWrap = "break-word";
    div.style.wordBreak = "break-word";
    div.style.height = "auto";
    div.style.width = ta.clientWidth + "px";
    div.style.borderWidth = "0";
    div.textContent = ta.value.slice(0, pos);
    document.body.appendChild(div);
    const h = div.getBoundingClientRect().height;
    const padB = parseFloat(s.paddingBottom) || 0;
    const caretY = h - padB; // 相对 textarea 内容顶部的偏移
    document.body.removeChild(div);
    return caretY;
  }
  function scrollSourceToPos(pos) {
    if (!sourceView) return;
    const caretY = caretTopInTextarea(sourceView, pos);
    sourceView.scrollTop = Math.max(0, caretY - sourceView.clientHeight / 2);
  }
  function buildSourceMatches(o) {
    let list = findRangesIn(sourceView.value, o);
    if (o.sel && findSelBounds && findSelBounds.kind === "source") {
      const b = findSelBounds;
      list = list.filter(function (m) { return m.start >= b.start && m.end <= b.end; });
    }
    return list;
  }
  function stepSource(forward) {
    if (!sourceFind || !sourceFind.matches.length) return -1;
    const m = sourceFind.matches;
    let ni = sourceFind.idx < 0 ? (forward ? -1 : 0) : sourceFind.idx;
    ni = forward ? ni + 1 : ni - 1;
    if (ni >= m.length) ni = 0;
    if (ni < 0) ni = m.length - 1;
    return ni;
  }
  function doFindSource(forward) {
    if (!findInput || !sourceView) return;
    const o = findOpts();
    if (!o.q) return;
    const key = findOptsKey(o);
    if (!sourceFind || sourceFind.key !== key) {
      sourceFind = { matches: buildSourceMatches(o), key: key, idx: -1 };
    }
    if (!sourceFind.matches.length) { setStatus("原文区未找到：" + o.q); updateFindCount(); return; }
    const ni = stepSource(forward);
    sourceFind.idx = ni;
    const hit = sourceFind.matches[ni];
    sourceView.focus();
    try { sourceView.setSelectionRange(hit.start, hit.end); } catch (e) {}
    scrollSourceToPos(hit.start);
    updateFindCount();
  }
  function replaceCurrentSource() {
    if (!sourceFind || sourceFind.idx < 0) { doFindSource(true); if (!sourceFind || sourceFind.idx < 0) return; }
    const key = sourceFind.key;
    const hit = sourceFind.matches[sourceFind.idx];
    const repl = expandReplacement(replaceInput ? replaceInput.value : "", hit);
    const text = sourceView.value;
    const next = text.slice(0, hit.start) + repl + text.slice(hit.end);
    suppressSourceInput = true;
    sourceView.value = next;
    highlightSource();
    const oldIdx = sourceFind.idx;
    const o = findOpts();
    sourceFind = { matches: buildSourceMatches(o), key: key, idx: oldIdx };
    const np2 = sourceFind.matches[oldIdx];
    if (np2) {
      sourceView.focus();
      try { sourceView.setSelectionRange(np2.start, np2.end); } catch (e) {}
      scrollSourceToPos(np2.start);
    }
    setStatus("原文区已替换 1 处");
    doFindSource(true);
  }
  function replaceAllSource() {
    const o = findOpts();
    if (!o.q) return;
    const repl = replaceInput ? replaceInput.value : "";
    const text = sourceView.value;
    const hits = findRangesIn(text, o);
    if (!hits.length) { setStatus("原文区未找到：" + o.q); return; }
    // 从后往前拼，避免前面的替换把后面的偏移顶掉
    let out = text, count = 0;
    for (let i = hits.length - 1; i >= 0; i--) {
      out = out.slice(0, hits[i].start) + expandReplacement(repl, hits[i]) + out.slice(hits[i].end);
      count++;
    }
    suppressSourceInput = true;
    sourceView.value = out;
    highlightSource();
    sourceFind = null;
    setStatus("原文区已替换 " + count + " 处");
    updateFindCount();
  }

  if (findBar) {
    document.getElementById("find-next").addEventListener("click", function () { doFind(true); });
    document.getElementById("find-prev").addEventListener("click", function () { doFind(false); });
    document.getElementById("find-replace").addEventListener("click", replaceCurrent);
    document.getElementById("find-replace-all").addEventListener("click", replaceAll);
    document.getElementById("find-close").addEventListener("click", closeFindBar);
    // 三个选项按钮：按下态写在 aria-pressed 上，CSS 据此给底色
    [findCaseBtn, findWordBtn, findRegexBtn].forEach(function (btn) {
      if (!btn) return;
      btn.addEventListener("click", function () {
        const on = btn.getAttribute("aria-pressed") === "true";
        btn.setAttribute("aria-pressed", on ? "false" : "true");
        renderFind = null;
        sourceFind = null;
        scheduleFindCount();
        if (findInput) findInput.focus();
      });
    });
    if (findInput) {
      findInput.addEventListener("input", scheduleFindCount);
      findInput.addEventListener("keydown", function (e) {
        if (e.key === "Enter") { e.preventDefault(); if (e.isComposing || e.keyCode === 229) return; doFind(!e.shiftKey); }
        else if (e.key === "Escape") { e.preventDefault(); closeFindBar(); }
      });
    }
    /* 「在选区中查找」：打开开关时锁住当时的选区；没有选区就把开关弹回去并提示 */
    if (findSelBtn) {
      findSelBtn.addEventListener("click", function () {
        const willOn = findSelBtn.getAttribute("aria-pressed") !== "true";
        if (willOn) {
          captureFindSelection();
          if (!findSelBounds) {
            findSelBtn.setAttribute("aria-pressed", "false");
            showToast("先在文档里选中一段文字，再启用「在选区中查找」");
            return;
          }
        }
        findSelBtn.setAttribute("aria-pressed", willOn ? "true" : "false");
        renderFind = null;
        sourceFind = null;
        scheduleFindCount();
        if (findInput) findInput.focus();
      });
    }
    /* 展开 / 收起替换行 */
    if (findExpandBtn) {
      findExpandBtn.addEventListener("click", function () {
        const open = !findBar.classList.contains("replace-open");
        setReplaceOpen(open, open);
        if (!open && findInput) findInput.focus();
      });
    }
    /* 编辑区/源码栏选区变化时刷新快照（只在浮条打开且有非空选区时更新） */
    document.addEventListener("selectionchange", function () {
      if (!findBar || findBar.classList.contains("hidden")) return;
      if (!findSelBtn || findSelBtn.getAttribute("aria-pressed") !== "true") return;
      captureFindSelection();
    });
    if (replaceInput) replaceInput.addEventListener("keydown", function (e) {
      if (e.key === "Enter") { e.preventDefault(); if (e.isComposing || e.keyCode === 229) return; replaceCurrent(); }
      else if (e.key === "Escape") { e.preventDefault(); closeFindBar(); }
    });
  }
  // 分栏模式：记录当前聚焦的面板，使查找/替换跟随鼠标所在侧（左渲染区 / 右源码）
  if (editor) editor.addEventListener("focus", function () { lastFindSide = "editor"; });
  if (sourceView) sourceView.addEventListener("focus", function () { lastFindSide = "source"; });

  toolbar.addEventListener("click", function (e) {
    const btn = e.target.closest("button");
    if (!btn) return;
    // 纯源码视图下仅允许 keep 类控件（缩放/分栏/源码）；撤销/重做例外——作用于源码栏。
    // 纯文本模式常驻源码栏（sourceMode=true），但按钮已由 TEXT_ALLOWED 白名单收窄，
    // 不能再走这道拦截，否则新建/打开/保存/另存为/查找全都点不动。
    if (sourceMode && !textMode && !btn.classList.contains("keep")) {
      const a = btn.dataset.action;
      if (a === "undo" || a === "redo") { /* 放行，交由下方 undo()/redo() 处理 */ }
      else return;
    }
    if (btn.dataset.cmd) {
      formatCommand(btn.dataset.cmd);
    } else if (btn.dataset.block) {
      toggleBlock(btn.dataset.block);
    } else if (btn.dataset.action) {
      const action = btn.dataset.action;
      if (action === "link") handleLink();
      else if (action === "image") handleImage();
      else if (action === "video") handleVideo();
      else if (action === "find") openFindBar(false);
      else if (action === "table") insertTable();
      else if (action === "code") insertCodeBlock();
      else if (action === "task") toggleTaskItem();
      else if (action === "hr") insertHr();
      else if (action === "emoji") openEmojiDialog();
      else if (action === "undo") undo();
      else if (action === "redo") redo();
      else if (action === "open") openFile();
      else if (action === "prevfile") goSibling(-1);
      else if (action === "nextfile") goSibling(1);
      else if (action === "save") saveFile();
      else if (action === "saveas") {
        // 拆分按钮：点箭头开下拉（选编码另存），点主体按默认编码另存
        if (e.target.closest(".tb-caret")) toggleSaveAsMenu(btn, e);
        else saveFileAs({ pickEncoding: false, openInNewTab: true });
      }
      else if (action === "export") toggleExportMenu(btn, e);
      else if (action === "slides") presentSlides();
      else if (action === "outline") toggleMdOutline();
      else if (action === "clear") clearDraft();
      else if (action === "new") openNewDialog();
      else if (action === "zoom-in") zoomIn();
      else if (action === "zoom-out") zoomOut();
      else if (action === "source") toggleSourceMode();
      else if (action === "split") toggleSplitMode();
      else if (action === "softwrap") setSoftWrap(!softWrap);
      else if (action === "compare") openCompare();
      else if (action === "open-folder") openContainingFolder();
      else if (action === "mergePdf") { if (window.PDFApp) window.PDFApp.merge(); }
      else if (action === "forecolor") { saveSelection(); if (foreColorInput) foreColorInput.click(); }
      else if (action === "backcolor") { saveSelection(); if (backColorInput) backColorInput.click(); }
    }
  });

  toolbar.addEventListener("mousedown", function (e) {
    if (e.target.closest("button")) e.preventDefault();
  });

  /* =====================================================================
   * 文字颜色 / 背景颜色
   * ===================================================================== */
  const foreColorInput = document.getElementById("fore-color-input");
  const backColorInput = document.getElementById("back-color-input");

  /** 给选中文字上色（styleWithCSS 让颜色以 inline style 写入，便于导出/保存保留） */
  function applyForeColor(color) {
    restoreSelection();
    document.execCommand("styleWithCSS", false, true);
    runCommand("foreColor", color);
    document.execCommand("styleWithCSS", false, false); // 复位：否则后续加粗/斜体也变成 span 样式，md 保存会静默丢失
  }

  /** 给选中文字加背景色（高亮）；Chromium 用 hiliteColor，退化用 backColor */
  function applyBackColor(color) {
    restoreSelection();
    document.execCommand("styleWithCSS", false, true);
    const applied = document.execCommand("hiliteColor", false, color);
    if (!applied) document.execCommand("backColor", false, color);
    document.execCommand("styleWithCSS", false, false); // 复位（同上）
    commitHistory();
    updateToolbarState();
  }

  if (foreColorInput) {
    foreColorInput.addEventListener("input", function () {
      applyForeColor(foreColorInput.value);
    });
  }
  if (backColorInput) {
    backColorInput.addEventListener("input", function () {
      applyBackColor(backColorInput.value);
    });
  }

  editor.addEventListener("input", function () {
    invalidateSplitMap(); // 内容变化后块级映射失效
    renderTaskItems(editor); // 粘贴进来的 GFM 任务清单也换成可点勾选框（无 checkbox 时零开销）
    if (suppressInput) {
      suppressInput = false;
      // execCommand 路径（工具栏格式命令 / 粘贴 / Ctrl+B 等）：历史已由调用方记录，
      // 但分栏源码栏仍需同步——否则格式变化要等下次敲键（回车）才在右栏出现
      if (splitMode) scheduleSyncEditorToSource();
      refreshDirtyMark();   // 格式命令同样产生未保存修改
      return;
    }
    recordInput();
    refreshDirtyMark();
    updatePlaceholder();
    scheduleAutosave();
    invalidateFind(); // 编辑后已构建的查找结果失效
    if (splitMode) scheduleSyncEditorToSource();
    scheduleStatus();
    if (currentFile && currentFile.kind === "markdown") scheduleOutline();
    scheduleEditorGutter(true);
  });

  /* 任务清单勾选框：.md-task 是 contenteditable=false 的标记，点一下切换勾选；
     再派发一次 input，让未保存标记 / 自动保存 / 分栏同步 / 行号重建走既有链路。 */
  editor.addEventListener("click", function (e) {
    const chip = e.target && e.target.closest ? e.target.closest(".md-task") : null;
    if (!chip || !editor.contains(chip)) return;
    e.preventDefault();
    setTaskChecked(chip, chip.getAttribute("data-md-task") !== "1");
    editor.dispatchEvent(new Event("input", { bubbles: true }));
  });

  /* 源码分栏：左渲染区 → 右源码（防抖写入，避免每键重绘） */
  let syncToSourceTimer = null;
  let suppressSourceInput = false;
  function scheduleSyncEditorToSource() {
    clearTimeout(syncToSourceTimer);
    syncToSourceTimer = setTimeout(function () {
      suppressSourceInput = true;
      // 保留源码栏滚动位置：写入 value 会重置 scrollTop，用户在右栏滚动查看时会被弹回顶部
      const keepTop = sourceView.scrollTop;
      sourceView.value = (currentFile && currentFile.kind === "markdown")
        ? serializeMarkdown()
        : (currentFile && currentFile.kind === "svg") ? sourceView.value
        : (currentFile && currentFile.kind === "text") ? sourceView.value
        : editor.innerHTML;
      sourceView.scrollTop = keepTop;
      setTimeout(function () { suppressSourceInput = false; }, 0);
    }, 300);
  }

  /* 源码分栏：右源码 → 左渲染区（防抖应用，方向单向避免回环） */
  let syncToEditorTimer = null;
  function scheduleSyncSourceToEditor() {
    clearTimeout(syncToEditorTimer);
    syncToEditorTimer = setTimeout(function () {
      suppressInput = true;
      const src = sourceView.value;
      if (currentFile && currentFile.kind === "markdown") {
        // 同步前先保留“同步前”的撤销点：loadMarkdown 仅重建左侧、不重置栈，
        // 随后 commitHistory 把“同步后”追加为新快照——撤销到同步前、重做到同步后，
        // 两侧通过 restoreSnapshot 的 scheduleSyncEditorToSource 保持一致。
        loadMarkdown(src, false);
        commitHistory();
      } else if (currentFile && currentFile.kind === "json") {
        // 分栏右侧（JSON 原文）编辑 → 防抖回填：parse 成功则重渲染表格，失败保留上次有效内容
        const p = parseJsonLoose(src);
        if (p.ok) { currentJson = p.data; jsonOk = true; jsonHasComments = p.hadComments; renderJsonTable(); }
        else { setStatus("JSON 暂有语法错误，左侧保留上次有效内容", true); }
      } else if (currentFile && currentFile.kind === "text") {
        // 纯文本常驻原文栏，右侧即真相，不回填左渲染区（分栏本身已被 textMode 挡住）
      } else {
        editor.innerHTML = sanitizeHtmlString(src);
        history = [takeSnapshot()];
        historyIndex = 0;
        lastWasCommand = true;
        lastChangeTs = Date.now();
        updatePlaceholder();
        updateToolbarState();
      }
      setTimeout(function () { suppressInput = false; }, 0);
      scheduleAutosave();
      refreshDirtyMark();   // 分栏右侧编辑 300ms 防抖后才真正改内容，此时刷新脏标记
    }, 300);
  }

  /* =====================================================================
   * Markdown 渲染侧行号：每个顶层块左侧显示它在 .md 源文件里的起始行号
   * 用与分栏联动相同的「逐块 turndown + 顺序 indexOf」办法，但源文本取自
   * serializeMarkdown()：普通 WYSIWYG 模式下 sourceView 并不同步，只有
   * 序列化结果才是「保存时会写盘的文本」，行号语义才与源码栏一致。
   * 行号层挂在 .editor 外，不会被 turndown 吃进正文。
   *
   * 借鉴 Lexical 的 node key + editor.update()：
   * - 每个顶层块有稳定 ID（data-mojian-block-id），块重排/局部更新不串号；
   * - 所有行号 DOM 变更走「事务」：一批 add / move / remove 一次提交；
   * - 滚动只更新已有条目的 top，不重建节点（DOM 身份保持稳定）。
   * data-* 不会被 turndown 写进 .md，保存内容零变化。
   * ===================================================================== */
  let editorGutterMap = null;
  let editorGutterTimer = null;
  let editorGutterRaf = 0;
  let blockIdSeq = 0;
  const editorGutterNodes = new Map();   // blockId -> { chip, gap }
  const gutterTxStats = { batches: 0, ops: 0, reused: 0, ids: 0 };
  window.__MOJIAN_GUTTER_TX__ = gutterTxStats;

  /** 稳定块 ID：同一 DOM 块始终拿到同一个 ID；turndown 序列化不会写出该属性 */
  function blockIdOf(node) {
    if (!node || node.nodeType !== Node.ELEMENT_NODE) return null;
    let id = node.getAttribute("data-mojian-block-id");
    if (!id) {
      id = "mb" + (++blockIdSeq);
      node.setAttribute("data-mojian-block-id", id);
    }
    return id;
  }

  function editorGutterVisible() {
    return !!(editorGutter && currentFile && currentFile.kind === "markdown" &&
      !sourceMode && !textMode && !window.__pdfActive && !window.__epubActive);
  }

  /** 行号定位用的「行指纹」：去掉引用/列表标记与全部排版空白，统一小写。
   *  turndown 把 `- x` 规整成 `-   x`、嵌套缩进改写成 4 空格，源文件多半是单空格/2 空格，
   *  只有忽略这些差异才能把片段行对回源文件的同一行。 */
  function gutterLineKey(s) {
    return String(s)
      .replace(/^\s*(?:>\s*)+/, "")
      .trim()
      .replace(/^(?:[-*+]|\d+[.)])\s+/, "")
      .replace(/\s+/g, " ")
      .toLowerCase();
  }

  function buildEditorGutterMap() {
    if (!editorGutterVisible()) return null;
    let mdText;
    try { mdText = serializeMarkdown(); } catch (e) { return null; }
    if (typeof mdText !== "string") return null;
    ensureTurndownService();
    if (!turndownService) return null;
    const base = String(savedSignature == null ? "" : savedSignature);
    const map = [];
    let from = 0;
    // 列表块逐项标号要用「行指纹」从块起始行顺序往下找：turndown 会把松列表写成
    // 「-   a\n    \n-   b」，与源文件的「- a\n\n- b」整串对不上，只有按行指纹才能定位。
    let srcKeys = null, srcStarts = null;
    const keysOf = function () {
      if (!srcKeys) srcKeys = mdText.split("\n").map(gutterLineKey);
      return srcKeys;
    };
    const startsOf = function () {
      if (!srcStarts) {
        srcStarts = [0];
        for (let i = 0; i < mdText.length; i++) if (mdText.charCodeAt(i) === 10) srcStarts.push(i + 1);
      }
      return srcStarts;
    };
    const lineIndexOf = function (pos) {   // 字符位置 → 0 基行号
      const starts = startsOf();
      let lo = 0, hi = starts.length - 1, best = 0;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (starts[mid] <= pos) { best = mid; lo = mid + 1; } else hi = mid - 1;
      }
      return best;
    };
    // 「本行相对已保存版本有没有改」按行指纹比对：turndown 把 `- x` 规整成 `-   x`，
    // 用整串 indexOf 判定会把没动过的列表整片标黄（打开瞬间基线未就绪时尤其明显）。
    let baseKeySet = null;
    const changedVsBase = function (text) {
      if (!base) return false;
      if (!baseKeySet) {
        baseKeySet = new Set(String(base).split("\n").map(gutterLineKey)
          .filter(function (k) { return !!k; }));
      }
      const k = gutterLineKey(text);
      return !!k && !baseKeySet.has(k);
    };
    Array.prototype.forEach.call(editor.children, function (node) {
      if (node.nodeType !== Node.ELEMENT_NODE) return;
      let frag;
      try { frag = turndownService.turndown(node.outerHTML); } catch (e) { return; }
      frag = String(frag).replace(/^\s+|\s+$/g, "");
      if (!frag) return;
      const id = blockIdOf(node);
      const fragIdx = mdText.indexOf(frag, from);

      /* ① 列表：一个 <ol>/<ul> 常有十几项，整块只标首行会让行号断层
         （实测 todo.md 只剩 1、3、10）。项数 == 片段非空行数时逐 <li> 标号；
         形态不匹配（如某项内含多段）就退回下面的整块单号，绝不错位。 */
      if (node.nodeName === "OL" || node.nodeName === "UL") {
        const lis = Array.prototype.slice.call(node.querySelectorAll("li"));
        const lines = frag.split("\n").filter(function (s) { return s.trim(); });
        if (lis.length > 1 && lines.length === lis.length) {
          const keys = keysOf();
          const starts = startsOf();
          let scan = lineIndexOf(fragIdx >= 0 ? fragIdx : from);
          const found = [];
          for (let k = 0; k < lines.length; k++) {
            const key = gutterLineKey(lines[k]);
            let hit = -1;
            for (let i = scan; key && i < keys.length && i < scan + 400; i++) {
              if (keys[i] === key) { hit = i; break; }
            }
            if (hit < 0) { found.length = 0; break; }
            found.push(hit + 1);
            scan = hit + 1;
          }
          if (found.length === lines.length) {
            for (let k = 0; k < lis.length; k++) {
              map.push({
                id: id, key: id + ":li" + k, node: lis[k], anchor: lis[k], afterBr: false,
                line: found[k],
                changed: changedVsBase(lines[k])
              });
            }
            // 游标推进到最后一项所在行的下一行：整串对不上（松列表）时也能继续后面的块
            const lastLineIdx = found[found.length - 1] - 1;
            const nextStart = starts[lastLineIdx + 1];
            from = Math.max(nextStart === undefined ? mdText.length : nextStart,
              fragIdx >= 0 ? fragIdx + frag.length : 0);
            return;
          }
        }
      }
      // 一个块里用 <br>（行尾两空格硬换行）分行时，块的顶部只能标一个号；
      // 按 turndown 产出的多行片段逐行定位，给每个 <br> 后的视觉行也标源行号。
      const brs = Array.prototype.slice.call(node.querySelectorAll("br"));
      const pieces = frag.split("\n");
      if (brs.length && pieces.length === brs.length + 1) {
        for (let k = 0; k < pieces.length; k++) {
          const piece = pieces[k];
          if (!piece) continue;
          const idx = mdText.indexOf(piece, from);
          if (idx < 0) continue;
          map.push({
            id: id, key: id + ":" + k, node: node,
            anchor: k > 0 ? brs[k - 1] : node, afterBr: k > 0,
            line: mdText.slice(0, idx).split("\n").length,
            changed: changedVsBase(piece)
          });
          from = idx + piece.length + 1;
        }
        return;
      }
      if (fragIdx < 0) return;
      map.push({
        id: id, key: id + ":0", node: node, anchor: node, afterBr: false,
        line: mdText.slice(0, fragIdx).split("\n").length,
        changed: changedVsBase(frag)
      });
      from = fragIdx + frag.length;
    });
    return map;
  }

  /** 行号锚点的屏幕 y：块首用块顶部；<br> 用其后第一个字符的顶部 */
  function gutterAnchorTop(entry, wrapRect) {
    if (!entry.afterBr || !entry.anchor) {
      return entry.node.getBoundingClientRect().top - wrapRect.top;
    }
    const br = entry.anchor;
    const range = document.createRange();
    range.setStartAfter(br);
    const next = br.nextSibling;
    if (next && next.nodeType === Node.TEXT_NODE && next.textContent.length) {
      range.setEnd(next, 1);
    } else if (next) {
      range.setEndAfter(next);
    } else {
      return br.getBoundingClientRect().bottom - wrapRect.top;
    }
    return range.getBoundingClientRect().top - wrapRect.top;
  }

  /** 事务提交：一批 add / move / remove 合成一次 DOM 写入，节点身份保持不变 */
  function commitGutterTx(tx) {
    gutterTxStats.batches++;
    gutterTxStats.ops += tx.adds.length + tx.removes.length + tx.moves;
    gutterTxStats.ids = tx.ids.size;   // 只数稳定块 ID：一个块即使有 <br> 多行的行号也只算一个块
    const frag = document.createDocumentFragment();
    tx.adds.forEach(function (n) { frag.appendChild(n); });
    if (frag.childNodes.length) editorGutter.appendChild(frag);
    tx.removes.forEach(function (n) {
      if (n.parentNode === editorGutter) editorGutter.removeChild(n);
    });
  }
  function withGutterTx(draft) {
    const tx = { adds: [], removes: [], moves: 0, ids: new Set() };
    draft(tx);
    commitGutterTx(tx);
  }

  function paintEditorGutter() {
    if (!editorGutter || !editorWrap) return;
    if (!editorGutterVisible()) {
      editorGutter.classList.remove("visible");
      withGutterTx(function (tx) {
        Array.prototype.forEach.call(editorGutter.children, function (n) { tx.removes.push(n); });
        editorGutterNodes.clear();
      });
      editorGutterMap = null;
      return;
    }
    editorGutter.classList.add("visible");
    // 分栏下滚动主体换成了 .editor 自己，.editor-wrap 不再滚动：
    //   ① 必须把外层残留的 scrollTop 清 0——否则左右两栏会被整体推到视口上方，
    //      看着就像「渲染页空白 + 原文页也空白」；
    //   ② 行号层不能再按 scrollTop 补偿，固定在 wrap 顶部（行号位置全由 getBoundingClientRect 算）。
    if (splitMode) {
      if (editorWrap.scrollTop) editorWrap.scrollTop = 0;
      editorGutter.style.top = "0px";
    } else {
      // .editor-wrap 自身滚动时 absolute 层会随内容走，补上滚动量才留在视口顶部
      editorGutter.style.top = (editorWrap.scrollTop || 0) + "px";
    }
    const wrapRect = editorWrap.getBoundingClientRect();
    const edRect = editor.getBoundingClientRect();
    // 与源码侧同款：行号栏贴在白画布的内边距里（用户选定样式），画布不右移、不吃宽度。
    // 画布左内边距 40px，栏宽 24px + 2px 外移 = 26px，距正文仍有 14px 余量。
    const outside = edRect.left - wrapRect.left;
    editorGutter.style.left = (outside + 2) + "px";
    editorGutter.style.setProperty("--gutter-inset", "0px");
    editorGutter.style.setProperty("--gutter-pad-x", "2px");
    editorGutter.style.setProperty("--gutter-font-size", currentGutterFontPx + "px");
    if (!editorGutterMap) editorGutterMap = buildEditorGutterMap();
    if (!editorGutterMap) return;
    // 渲染侧行号按 .md 源文件行号标注：按最大行号位数加宽栏，避免 4 位以上被裁切
    let maxLine = 1;
    editorGutterMap.forEach(function (e) { if (e.line > maxLine) maxLine = e.line; });
    applyGutterWidth(maxLine);
    withGutterTx(function (tx) {
      const keep = new Set();
      let lastLine = -1, lastTop = -1;
      editorGutterMap.forEach(function (entry) {
        const id = entry.id || blockIdOf(entry.node);
        const key = entry.key || (id + ":0");   // 同一块内 <br> 分行各有独立锚点，但共享块 ID
        tx.ids.add(id);
        let rec = editorGutterNodes.get(key);
        if (!rec) { rec = { chip: null, gap: null }; editorGutterNodes.set(key, rec); }
        else gutterTxStats.reused++;
        const top = gutterAnchorTop(entry, wrapRect);
        const onScreen = top >= -40 && top <= wrapRect.height + 40;
        if (!rec.chip) {
          rec.chip = document.createElement("div");
          tx.adds.push(rec.chip);
        }
        const cls = "editor-gutter-line" + (entry.changed ? " changed" : "");
        if (rec.chip.className !== cls) rec.chip.className = cls;
        const num = String(entry.line);
        if (rec.chip.textContent !== num) rec.chip.textContent = num;
        const y = onScreen ? top + "px" : "-9999px";
        if (rec.chip.style.top !== y) { rec.chip.style.top = y; tx.moves++; }
        // 一格行号的高度必须等于正文行高（px）：字号/行高一改，1.6em 的 CSS 兜底就对不上了
        const hpx = Math.round(currentLinePx) + "px";
        if (rec.chip.style.height !== hpx) {
          rec.chip.style.height = hpx;
          rec.chip.style.lineHeight = hpx;
        }
        const disp = onScreen ? "block" : "none";
        if (rec.chip.style.display !== disp) rec.chip.style.display = disp;
        keep.add(key);

        // 源行号不连续 = 中间有空行 / 多行块，淡 ⋯ 明示「这里跳过了几行」
        const gapId = key + ":gap";
        const needGap = onScreen && lastLine > 0 && entry.line > lastLine + 1;
        let grec = editorGutterNodes.get(gapId);
        if (needGap) {
          if (!grec) { grec = { chip: null, gap: document.createElement("div") };
            grec.gap.className = "editor-gutter-gap";
            grec.gap.textContent = "⋯";
            editorGutterNodes.set(gapId, grec); tx.adds.push(grec.gap); }
          const gy = ((lastTop + top) / 2) + "px";
          if (grec.gap.style.top !== gy) { grec.gap.style.top = gy; tx.moves++; }
          if (grec.gap.style.display !== "block") grec.gap.style.display = "block";
          keep.add(gapId);
        } else if (grec && grec.gap && grec.gap.style.display !== "none") {
          grec.gap.style.display = "none";
        }
        if (onScreen) { lastLine = entry.line; lastTop = top; }
      });
      editorGutterNodes.forEach(function (rec, id) {
        if (keep.has(id)) return;
        [rec.chip, rec.gap].forEach(function (n) { if (n && n.parentNode === editorGutter) tx.removes.push(n); });
        editorGutterNodes.delete(id);
      });
    });
  }

  /** rebuild=true 重建块↔源行映射（内容/基线变化）；滚动时传 false 只重定位 */
  function scheduleEditorGutter(rebuild) {
    if (rebuild) {
      editorGutterMap = null;
      if (editorGutterTimer) clearTimeout(editorGutterTimer);
      editorGutterTimer = setTimeout(function () { editorGutterTimer = null; paintEditorGutter(); }, 120);
      return;
    }
    if (editorGutterRaf) return;
    editorGutterRaf = requestAnimationFrame(function () {
      editorGutterRaf = 0;
      paintEditorGutter();
    });
  }

  /* =====================================================================
   * 分栏联动：编辑位置 ↔ 源码位置（仅 Markdown 文档）
   * 映射原理：对编辑区每个顶层块单独 turndown 得到片段，按文档顺序在源码
   * 文本中顺序 indexOf，得到每个块在源码中的精确 [start,end) 区间；任一侧
   * 内容变化即失效重建。光标移动与滚动双向跟随，程序滚动用时间窗防回环。
   * ===================================================================== */
  let splitMapCache = null;
  let splitLinkBusyUntil = 0;
  let linkEditorCaretTimer = null;
  let linkSourceCaretTimer = null;
  let linkEditorScrollTimer = null;
  let linkSourceScrollTimer = null;

  function invalidateSplitMap() { splitMapCache = null; editorGutterMap = null; }

  function splitLinkEnabled() {
    return splitMode && !window.__pdfActive && !window.__epubActive &&
      currentFile && currentFile.kind === "markdown" && window.TurndownService;
  }

  function buildSplitMap() {
    if (!splitLinkEnabled()) return null;
    if (splitMapCache) return splitMapCache;
    const mdText = sourceView.value || "";
    const map = [];
    if (mdText) {
      ensureTurndownService();
      let from = 0;
      Array.prototype.forEach.call(editor.children, function (node) {
        if (node.nodeType !== Node.ELEMENT_NODE) return;
        let frag = null;
        try { frag = turndownService.turndown(node.outerHTML); } catch (e) { frag = null; }
        if (frag == null) return;
        frag = frag.replace(/^\s+|\s+$/g, "");
        if (!frag) return;
        const idx = mdText.indexOf(frag, from);
        if (idx >= 0) {
          map.push({ id: blockIdOf(node), node: node, start: idx, end: idx + frag.length });
          from = idx + frag.length;
        }
      });
    }
    splitMapCache = map;
    return map;
  }

  /** 光标所在（或最近）的编辑器顶层块 */
  function caretBlockInEditor() {
    const sel = window.getSelection();
    if (!sel || !sel.anchorNode || !editor.contains(sel.anchorNode)) return null;
    let node = sel.anchorNode.nodeType === Node.TEXT_NODE
      ? sel.anchorNode.parentElement : sel.anchorNode;
    while (node && node.parentElement !== editor) node = node.parentElement;
    return node;
  }

  /** 源码栏滚到文本偏移处；onlyIfOutside=true 时已在舒适视野内则不动 */
  function splitScrollSourceTo(offset, onlyIfOutside) {
    const y = caretTopInTextarea(sourceView, offset);
    const st = sourceView.scrollTop, h = sourceView.clientHeight;
    if (onlyIfOutside && y >= st + h * 0.08 && y <= st + h * 0.85) return;
    splitLinkBusyUntil = Date.now() + 300;
    sourceView.scrollTop = Math.max(0, y - h / 3);
  }

  /** 编辑区滚到某顶层块 */
  function splitScrollEditorTo(node) {
    if (!node || !editor.contains(node)) return;
    const er = editor.getBoundingClientRect();
    const rel = node.getBoundingClientRect().top - er.top;
    const h = editor.clientHeight;
    if (rel >= h * 0.08 && rel <= h * 0.85) return;
    splitLinkBusyUntil = Date.now() + 300;
    editor.scrollTop = Math.max(0, editor.scrollTop + rel - h / 3);
  }

  function mapEntryForNode(map, node) {
    for (let i = 0; i < map.length; i++) if (map[i].node === node) return map[i];
    return null;
  }

  function mapEntryForOffset(map, pos) {
    for (let i = 0; i < map.length; i++) {
      if (pos >= map[i].start && pos <= map[i].end) return map[i];
    }
    for (let i = 0; i < map.length; i++) {       // 落在块间隙：取后一个块
      if (map[i].start > pos) return map[i];
    }
    return map.length ? map[map.length - 1] : null;
  }

  /** 源码 scrollTop+目标行 → 近似文本偏移（caretTopInTextarea 单调，二分） */
  function sourcePosAtY(y) {
    let lo = 0, hi = sourceView.value.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (caretTopInTextarea(sourceView, mid) < y) lo = mid + 1; else hi = mid;
    }
    return lo;
  }

  /* 左 → 右：编辑器光标移动（打字/点击/方向键）跟随 */
  document.addEventListener("selectionchange", function () {
    if (!splitLinkEnabled() || document.activeElement !== editor) return;
    clearTimeout(linkEditorCaretTimer);
    linkEditorCaretTimer = setTimeout(function () {
      const map = buildSplitMap();
      if (!map || !map.length) return;
      const node = caretBlockInEditor();
      if (!node) return;
      const entry = mapEntryForNode(map, node);
      if (entry) splitScrollSourceTo(entry.start, true);
    }, 200);
  });

  /* 左 → 右：编辑器滚动跟随（滚轮翻页） */
  /** 右栏跟到左栏当前视口：取左栏可视区上 1/3 处所在块，滚源码到对应行 */
  function syncSourceToEditorViewport() {
    if (!splitLinkEnabled()) return;
    const map = buildSplitMap();
    if (!map || !map.length) return;
    const er = editor.getBoundingClientRect();
    const line = editor.clientHeight / 3;
    let anchor = null;
    for (let i = 0; i < map.length; i++) {
      if (map[i].node.getBoundingClientRect().top - er.top <= line) anchor = map[i];
      else break;
    }
    if (!anchor) anchor = map[0];
    splitScrollSourceTo(anchor.start, false);
  }

  editor.addEventListener("scroll", function () {
    if (!splitLinkEnabled() || Date.now() < splitLinkBusyUntil) return;
    clearTimeout(linkEditorScrollTimer);
    linkEditorScrollTimer = setTimeout(syncSourceToEditorViewport, 120);
  });

  /* 渲染侧行号：普通模式滚 .editor-wrap、分栏模式滚 .editor，两个都要重定位 */
  editor.addEventListener("scroll", function () { scheduleEditorGutter(false); });
  editorWrap.addEventListener("scroll", function () { scheduleEditorGutter(false); });
  window.addEventListener("resize", function () { scheduleEditorGutter(true); });

  /* 右 → 左：源码光标移动（点击/方向键）跟随 */
  ["keyup", "mouseup"].forEach(function (evt) {
    sourceView.addEventListener(evt, function () {
      if (!splitLinkEnabled()) return;
      clearTimeout(linkSourceCaretTimer);
      linkSourceCaretTimer = setTimeout(function () {
        const map = buildSplitMap();
        if (!map || !map.length) return;
        const entry = mapEntryForOffset(map, sourceView.selectionStart || 0);
        if (entry) splitScrollEditorTo(entry.node);
      }, 250);
    });
  });

  /* 右 → 左：源码滚动跟随（滚轮翻页） */
  sourceView.addEventListener("scroll", function () {
    if (!splitLinkEnabled() || Date.now() < splitLinkBusyUntil) return;
    clearTimeout(linkSourceScrollTimer);
    linkSourceScrollTimer = setTimeout(function () {
      const map = buildSplitMap();
      if (!map || !map.length) return;
      const y = sourceView.scrollTop + sourceView.clientHeight / 3;
      const entry = mapEntryForOffset(map, sourcePosAtY(y));
      if (entry) splitScrollEditorTo(entry.node);
    }, 120);
  });

  /* ============================ 分栏光标联动：左渲染 ↔ 右源码 ============================
   * 模型：跟随光标——哪边获得焦点/光标移动，对面栏滚到对应位置（只滚动、不抢焦点）。
   * 映射用"文本锚点"：取光标所在顶层块的纯文本（压缩空白），到对面全文里搜首处出现。
   * 优点：对 turndown 往返差异、软换行、表格/嵌套列表都稳健，内容变后每次实时重查、自愈。
   * 程序化 scrollTop 赋值不触发 selectionchange，天然无回环。 */
  let caretSyncTimer = null;
  function scheduleCaretSync(fromEditor) {
    if (!splitMode) return;
    if (currentFile && currentFile.kind === "svg") return; // svg 左侧只读预览，无光标语义
    clearTimeout(caretSyncTimer);
    caretSyncTimer = setTimeout(function () { runCaretSync(fromEditor); }, 200);
  }
  function runCaretSync(fromEditor) {
    try {
      if (fromEditor) syncCaretToSource();
      else syncCaretToEditor();
    } catch (e) { /* 联动是增强体验，任何异常静默忽略 */ }
  }
  /** 压缩空白键：源码里的 | 、多余空格与块文本 textContent 之间的差异全部抹平 */
  function normKey(s) { return String(s).replace(/\s+/g, ""); }

  /** 源码的"去空白"副本缓存 + 每字符在原文中的下标映射（键空间匹配后回映射到原始偏移） */
  let normSrcCache = { raw: null, norm: "", map: null };
  function normSourceIndex() {
    if (normSrcCache.raw === sourceView.value) return normSrcCache;
    const src = sourceView.value;
    const map = new Array(src.length);
    let norm = "";
    for (let i = 0; i < src.length; i++) {
      const ch = src[i];
      if (/\s/.test(ch)) continue;
      map[norm.length] = i;
      norm += ch;
    }
    normSrcCache = { raw: src, norm: norm, map: map };
    return normSrcCache;
  }

  /** 就近匹配：内容有重复时优先取离上次同步位置最近的命中 */
  let lastCaretMatchNorm = -1;
  function findNearest(hay, needle, preferIdx) {
    if (preferIdx == null || preferIdx < 0) return hay.indexOf(needle);
    const fwd = hay.indexOf(needle, Math.max(0, preferIdx - needle.length));
    const back = hay.lastIndexOf(needle, preferIdx);
    if (fwd >= 0 && back >= 0) return (fwd - preferIdx <= preferIdx - back) ? fwd : back;
    return fwd >= 0 ? fwd : back;
  }

  /** 左 → 右：光标所在顶层块 → 在源码中定位（渐进放宽匹配长度）→ 滚动居中 */
  function syncCaretToSource() {
    const sel = window.getSelection();
    if (!sel || !sel.anchorNode || !editor.contains(sel.anchorNode)) return;
    let node = sel.anchorNode.nodeType === Node.TEXT_NODE ? sel.anchorNode.parentElement : sel.anchorNode;
    let block = null;
    while (node && node !== editor) {
      if (node.parentElement === editor) { block = node; break; }
      node = node.parentElement;
    }
    if (!block) return;
    const key = normKey(block.textContent || "");
    if (!key) return;
    const ns = normSourceIndex();
    let idx = -1;
    const tries = [key, key.slice(0, 24), key.slice(0, 10)];
    for (let i = 0; i < tries.length && idx < 0; i++) {
      if (!tries[i]) continue;
      idx = findNearest(ns.norm, tries[i], lastCaretMatchNorm);
    }
    if (idx < 0) return;
    lastCaretMatchNorm = idx;
    const rawIdx = ns.map[idx];
    const y = caretTopInTextarea(sourceView, rawIdx);
    sourceView.scrollTop = Math.max(0, y - sourceView.clientHeight / 2);
  }

  /** 右 → 左：光标所在行 → 剥 markdown/html 标记 → 找渲染块 → 滚到视口上 1/3 处 */
  let lastCaretBlockIdx = -1;
  function syncCaretToEditor() {
    const pos = sourceView.selectionStart || 0;
    const src = sourceView.value;
    const lineStart = src.lastIndexOf("\n", pos - 1) + 1;
    let lineEnd = src.indexOf("\n", pos);
    if (lineEnd < 0) lineEnd = src.length;
    const key = normKey(
      src.slice(lineStart, lineEnd)
        .replace(/<[^>]+>/g, "")
        .replace(/^\s{0,3}(#{1,6}|>|[-*+]\s|\d+\.\s)/, "")
        .replace(/[*_`~]/g, "")
        .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    ).slice(0, 24);
    if (!key) return;
    // 就近优先：从上次命中的块向两侧扩展搜索（重复文本场景取离上次位置最近的块）
    const kids = editor.children;
    let block = null;
    const n = kids.length;
    const start = lastCaretBlockIdx >= 0 && lastCaretBlockIdx < n ? lastCaretBlockIdx : 0;
    for (let d = 0; d < n && !block; d++) {
      const i = start + d; if (i < n && normKey(kids[i].textContent || "").indexOf(key) >= 0) { block = kids[i]; lastCaretBlockIdx = i; break; }
      const j = start - d; if (j >= 0 && j !== i && normKey(kids[j].textContent || "").indexOf(key) >= 0) { block = kids[j]; lastCaretBlockIdx = j; break; }
    }
    if (!block) return;
    const er = editor.getBoundingClientRect();
    const br = block.getBoundingClientRect();
    const target = editor.scrollTop + (br.top - er.top) - editor.clientHeight * 0.3;
    editor.scrollTop = Math.max(0, target);
  }

  // selectionchange 驱动：编辑器/源码栏获得焦点并移动光标时各自动对面栏。
  // 我们的程序化滚动只改 scrollTop，不产生 selectionchange，故不会互相触发死循环。
  document.addEventListener("selectionchange", function () {
    const ae = document.activeElement;
    if (ae === editor) scheduleCaretSync(true);
    else if (ae === sourceView) scheduleCaretSync(false);
  });

  /* ============================ 源码栏语法高亮（highlight.js 叠加层） ============================ */
  let hlTimer = null;
  function syncHlScroll() {
    if (!sourceView || !sourceHl) return;
    sourceHl.scrollTop = sourceView.scrollTop;
    sourceHl.scrollLeft = sourceView.scrollLeft;
  }
  function highlightLanguage() {
    if (!currentFile) return null;
    if (currentFile.kind === "markdown") return "markdown";
    if (currentFile.kind === "html" || currentFile.kind === "svg") return "xml";
    return null;
  }
  function highlightSource() {
    // 源码视图已改为单层可见 textarea，不再叠加语法高亮层。
    // 保留此函数为 no-op 以兼容既有调用点（scheduleHighlight / 模式切换），避免残留 hl-on/旧高亮造成"两层文字"。
    return;
  }
  function scheduleHighlight() {
    if (hlTimer) clearTimeout(hlTimer);
    hlTimer = setTimeout(highlightSource, 150);
  }

  sourceView.addEventListener("input", function () {
    if (suppressSourceInput) { suppressSourceInput = false; return; }
    invalidateSplitMap(); // 源码变化后块级映射失效
    invalidateFind(); // 内容已变，旧匹配位置失效（源码/渲染两侧均重置）
    refreshDirtyMark();   // 源码模式编辑立即刷新；分栏模式内容 300ms 后落地再由同步回调刷新
    if (splitMode) scheduleSyncSourceToEditor();
    else if (sourceMode) recordInput(); // 纯源码模式：编辑纳入撤销栈（由 takeSnapshot 记录源码文本）
    scheduleHighlight();
  });
  sourceView.addEventListener("scroll", function () {
    syncHlScroll();
    if (lineGutter) lineGutter.scrollTop = sourceView.scrollTop;
    if (colSel) renderColSelection();
  });

  editor.addEventListener("focus", updatePlaceholder);
  editor.addEventListener("blur", updatePlaceholder);
  editor.addEventListener("dblclick", onJsonCellDbl);   // JSON 表格：双击叶子单元格编辑
  if (mdOutlineClose) mdOutlineClose.addEventListener("click", closeMdOutline);

  document.addEventListener("selectionchange", function () {
    updateToolbarState();
    scheduleStatus();
  });
  // textarea 的光标移动不总是触发 document selectionchange，补两个事件保证状态栏实时跟手
  sourceView.addEventListener("keyup", scheduleStatus);
  sourceView.addEventListener("click", scheduleStatus);
  // 源码栏裸 Tab 插入缩进，不跳焦点；Shift/Ctrl/Alt+Tab 保留原生导航
  sourceView.addEventListener("keydown", function (e) {
    if (e.key !== "Tab" || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return;
    e.preventDefault();
    insertAtCaretSource(tabIndent());
    if (sourceMode) recordInput();          // 直接改 value 不触发 input，手动补记撤销点
    if (splitMode) scheduleSyncSourceToEditor();
  });

  /* 缩进内容由设置里的「Tab 宽度 / 用制表符」决定，见 tabIndent()；
     原先这里是写死的 4 空格常量，改成函数后两处插入点共用同一口径。 */

  /* ---------- 源码/文本模式：Alt+Shift+鼠标拖矩形（列块）选区 ----------
     浏览器 textarea 原生只支持连续选区，这里用半透明 overlay 显示矩形块，
     复制 / 剪切 / 删除 / 直接输入按「逐行同一列区间」自行处理。 */
  // 列号一律按「Tab 展开后的视觉列」存储：4 个空格和 1 个 Tab 都占 tabSize 列。
  // 否则跨行复用列号时会错位（35 行「    铂耐药」/ 36 行「\t基线转移」→ 误选「移与基」）。
  function colTabSize() {
    const v = parseFloat(getComputedStyle(sourceView).tabSize);
    return v > 0 ? v : 4;
  }
  function visualColToIndex(s, col) {
    const tab = colTabSize();
    let i = 0, n = 0;
    while (i < s.length && n < col) {
      if (s.charCodeAt(i) === 9) { n += tab - (n % tab); i++; }
      else { n++; i++; }
    }
    return i;
  }
  function indexToVisualCol(s, idx) {
    const tab = colTabSize();
    let n = 0;
    for (let i = 0; i < idx && i < s.length; i++) {
      if (s.charCodeAt(i) === 9) n += tab - (n % tab);
      else n++;
    }
    return n;
  }
  const colOverlay = document.getElementById("col-select-overlay");
  const colModeBtn = document.getElementById("col-mode-btn");
  let colSel = null;          // { start:{line,col}, end:{line,col} }
  let colDragging = false;
  let colSavedWrap = null;
  let colMode = false;        // 显式列选模式：开启后无需修饰键，直接拖
  function setColMode(on) {
    const prev = colMode;
    colMode = !!on;
    // CM6 原生矩形选区按 Alt 触发，Windows 常被系统截获；把按钮模式同步给它
    window.__MOJIAN_COL_MODE__ = colMode;
    if (colModeBtn) colModeBtn.classList.toggle("active", colMode);
    if (colMode) {
      // 矩形列选要求「一行 = 一个视觉行」才能按列对齐：进入模式即关自动换行，
      // 退出时恢复用户原偏好（colSavedWrap 由这里统一持有，拖动期间不重复保存）。
      if (!prev && colSavedWrap === null) {
        colSavedWrap = sourceView.wrap;
        setSoftWrap(false);
      }
      setStatus("列选模式：已关自动换行，拖动选择矩形块，Esc 退出");
      sourceView.focus();
    } else {
      clearColSelection();
      if (colSavedWrap !== null) {
        setSoftWrap(colSavedWrap !== "off");
        colSavedWrap = null;
      }
    }
  }
  if (colModeBtn) colModeBtn.addEventListener("click", function () { setColMode(!colMode); });

  function sourceMetrics() {
    const cs = getComputedStyle(sourceView);
    const fs = parseFloat(cs.fontSize) || 14;
    const lh = parseFloat(cs.lineHeight) || fs * 1.6;
    const canvas = sourceMetrics._c || (sourceMetrics._c = document.createElement("canvas"));
    const ctx = canvas.getContext("2d");
    ctx.font = fs + "px " + (cs.fontFamily || "monospace");
    const cw = ctx.measureText("M").width || fs * 0.6;
    return { cw: cw, lh: lh, padL: parseFloat(cs.paddingLeft) || 0, padT: parseFloat(cs.paddingTop) || 0 };
  }
  function pointToCell(e) {
    const m = sourceMetrics();
    const r = sourceView.getBoundingClientRect();
    const x = e.clientX - r.left - m.padL + sourceView.scrollLeft;
    const y = e.clientY - r.top - m.padT + sourceView.scrollTop;
    const lines = sourceView.value.split("\n");
    const line = Math.max(0, Math.min(lines.length - 1, Math.floor(y / m.lh)));
    const col = Math.max(0, Math.min(lines[line].length, Math.round(x / m.cw)));
    return { line: line, col: col };
  }
  function colRange() {
    const a = colSel.start, b = colSel.end;
    return {
      l1: Math.min(a.line, b.line), l2: Math.max(a.line, b.line),
      c1: Math.min(a.col, b.col), c2: Math.max(a.col, b.col),
    };
  }
  function renderColSelection() {
    if (!colOverlay) return;
    colOverlay.replaceChildren();
    if (!colSel) { colOverlay.style.display = "none"; return; }
    colOverlay.style.display = "block";
    const m = sourceMetrics(), r = colRange();
    const lines = sourceView.value.split("\n");
    for (let i = r.l1; i <= r.l2; i++) {
      const s = lines[i] || "";
      const len = indexToVisualCol(s, s.length);   // 视觉列数，Tab 按 tabSize 展开
      const from = Math.min(r.c1, len), to = Math.min(r.c2, Math.max(from, len));
      if (to <= from) continue;
      const d = document.createElement("div");
      d.className = "col-select-rect";
      d.style.left = (m.padL + from * m.cw - sourceView.scrollLeft) + "px";
      d.style.top = (m.padT + i * m.lh - sourceView.scrollTop) + "px";
      d.style.width = ((to - from) * m.cw) + "px";
      d.style.height = m.lh + "px";
      colOverlay.appendChild(d);
    }
  }
  function clearColSelection() {
    if (!colSel) return;
    colSel = null;
    renderColSelection();
    // 按钮列选模式下换行由 setColMode 统一持有，清选区不恢复；
    // 修饰键临时拖动（无按钮模式）仍在清选区时恢复原换行状态。
    if (!colMode && colSavedWrap !== null) {
      setSoftWrap(colSavedWrap !== "off");
      colSavedWrap = null;
    }
  }
  function getColText() {
    if (!colSel) return "";
    const lines = sourceView.value.split("\n"), r = colRange(), out = [];
    for (let i = r.l1; i <= r.l2; i++) {
      const s = lines[i] || "";
      out.push(s.slice(visualColToIndex(s, r.c1), visualColToIndex(s, r.c2)));
    }
    return out.join("\n");
  }
  /** 删除矩形选区内容，返回原选区首行的起点供插入使用 */
  function deleteColText() {
    if (!colSel) return null;
    const lines = sourceView.value.split("\n"), r = colRange();
    const pos = lines.slice(0, r.l1).reduce(function (n, s) { return n + s.length + 1; }, 0)
      + visualColToIndex(lines[r.l1] || "", r.c1);
    for (let i = r.l1; i <= r.l2; i++) {
      const s = lines[i] || "";
      lines[i] = s.slice(0, visualColToIndex(s, r.c1)) + s.slice(visualColToIndex(s, r.c2));
    }
    sourceView.value = lines.join("\n");
    sourceView.setSelectionRange(pos, pos);
    sourceView.dispatchEvent(new Event("input", { bubbles: true }));
    clearColSelection();
    return pos;
  }
  async function copyColText(cut) {
    if (!colSel) return;
    const text = getColText();
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) await navigator.clipboard.writeText(text);
      else {
        const tmp = document.createElement("textarea");
        tmp.value = text; document.body.appendChild(tmp); tmp.select();
        try { document.execCommand("copy"); } catch (e) {}
        tmp.remove();
      }
    } catch (e) {}
    if (cut) deleteColText();
  }
  sourceView.addEventListener("mousedown", function (e) {
    // Alt+Shift 在 Windows 会被输入法切换截获，故同时支持 Ctrl+Shift；
    // 另有源码栏右上角「列选」按钮，进入模式后无需任何修饰键。
    const byKey = e.shiftKey && (e.altKey || e.ctrlKey);
    if (e.button !== 0 || (!byKey && !colMode)) { clearColSelection(); return; }
    e.preventDefault();
    colSel = { start: pointToCell(e), end: pointToCell(e) };
    colDragging = true;
    // 列坐标映射按「无软换行」计算，拖动期间临时关掉 wrap，退出选区时恢复
    if (colSavedWrap === null) {
      colSavedWrap = sourceView.wrap;
      sourceView.wrap = "off";
      sourceView.classList.add("wrap-off");
    }
    renderColSelection();
  });
  document.addEventListener("mousemove", function (e) {
    if (!colDragging || !colSel) return;
    colSel.end = pointToCell(e);
    renderColSelection();
  });
  document.addEventListener("mouseup", function () {
    if (!colDragging) return;
    colDragging = false;
    sourceView.focus();
  });
  // Esc 兜底：焦点可能在「列选」按钮上而不是文本域
  document.addEventListener("keydown", function (e) {
    if (e.key !== "Escape" || (!colMode && !colSel)) return;
    e.preventDefault();
    setColMode(false);
  });
  sourceView.addEventListener("keydown", function (e) {
    if (!colSel) return;
    if (e.key === "Escape") { e.preventDefault(); setColMode(false); return; }
    const mod = e.ctrlKey || e.metaKey;
    if (mod && (e.key === "c" || e.key === "x")) {
      e.preventDefault(); copyColText(e.key === "x"); return;
    }
    if (e.key === "Backspace" || e.key === "Delete") {
      e.preventDefault(); deleteColText(); return;
    }
    if (!mod && !e.altKey && e.key.length === 1) {
      // 直接输入：先删矩形块，再在原点插入字符
      e.preventDefault();
      const pos = deleteColText();
      if (pos !== null) {
        const v = sourceView.value;
        sourceView.value = v.slice(0, pos) + e.key + v.slice(pos);
        sourceView.setSelectionRange(pos + 1, pos + 1);
        sourceView.dispatchEvent(new Event("input", { bubbles: true }));
      }
    }
  });

  /** 当前选区是否位于列表项（li）内，用于决定 Tab 是否执行缩进 */
  function isSelectionInList() {
    const sel = window.getSelection();
    if (!sel || !sel.anchorNode) return false;
    let node =
      sel.anchorNode.nodeType === Node.TEXT_NODE
        ? sel.anchorNode.parentElement
        : sel.anchorNode;
    while (node && node !== editor) {
      if (node.tagName === "LI") return true;
      node = node.parentElement;
    }
    return false;
  }

  editor.addEventListener("keydown", function (e) {
    // 裸 Tab 一律在光标处插入「Tab 宽度」对应的缩进，不对整行/列表项做 indent；
    // Shift+Tab 留给列表取消缩进与焦点导航，Ctrl/Alt+Tab 留给系统/标签切换。
    if (e.key === "Tab" && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      insertAtCaretEditor(tabIndent());
      return;
    }
    // 列表内 Shift+Tab 取消缩进（contenteditable 默认 Tab 会跳焦点）
    if (e.key === "Tab" && e.shiftKey && isSelectionInList()) {
      e.preventDefault();
      runCommand("outdent");
      return;
    }
    const mod = e.ctrlKey || e.metaKey;
    if (!mod) return;
    const key = e.key.toLowerCase();
    // 纯文本模式下 Ctrl+B/I/U 不该触发富文本格式化（按钮已隐藏，这里兜住快捷键）
    if (textMode && (key === "b" || key === "i" || key === "u")) return;
    if (key === "b") {
      e.preventDefault();
      formatCommand("bold");
    } else if (key === "i") {
      e.preventDefault();
      formatCommand("italic");
    } else if (key === "u") {
      e.preventDefault();
      formatCommand("underline");
    } else if (key === "z") {
      e.preventDefault();
      if (e.shiftKey) redo();
      else undo();
    } else if (key === "y") {
      e.preventDefault();
      redo();
    } else if (key === "s") {
      e.preventDefault();
      saveFile();
    } else if (key === "=" || key === "+") {
      e.preventDefault();
      zoomIn();
    } else if (key === "-") {
      e.preventDefault();
      zoomOut();
    }
  });

  /** 从剪贴板里挑第一张图片文件：截图工具 / 浏览器「复制图片」都落在这里。
   *  items 优先（Chrome/Edge/WebView2 都把位图放在 item.kind==="file"），
   *  files 兜底（部分来源只填 files 不填 items）。 */
  function imageFileFromClipboard(cd) {
    if (!cd) return null;
    const items = cd.items ? Array.prototype.slice.call(cd.items) : [];
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (it.kind === "file" && /^image\//i.test(it.type || "")) {
        const f = it.getAsFile();
        if (f) return f;
      }
    }
    const files = cd.files ? Array.prototype.slice.call(cd.files) : [];
    for (let i = 0; i < files.length; i++) {
      if (/^image\//i.test(files[i].type || "")) return files[i];
    }
    return null;
  }

  /** 粘贴的图片一律内嵌为 data URL（与「插入图片 → 选本地图片」同一条路），
   *  这样保存后不依赖外部路径；代价是文档体积变大，超过 8MB 先问一句。 */
  function insertPastedImage(file) {
    const LIMIT = 8 * 1024 * 1024;
    if (file.size > LIMIT) {
      uiAlert("图片太大（" + (file.size / 1048576).toFixed(1) + "MB），超过 8MB 不适合内嵌。请先压缩或改用「插入图片 → 填 URL」。");
      return;
    }
    const reader = new FileReader();
    reader.onload = function () {
      const src = String(reader.result || "");
      if (!isSafeImage(src)) { uiAlert("不支持的图片格式。"); return; }
      editor.focus();
      insertImage(src);
      commitHistory();
      updatePlaceholder();
      scheduleAutosave();
      scheduleStatus();
      showToast("已插入图片（内嵌 base64，文件体积会变大）");
    };
    reader.onerror = function () { uiAlert("读取剪贴板图片失败。"); };
    reader.readAsDataURL(file);
  }

  editor.addEventListener("paste", function (e) {
    const cd = e.clipboardData || window.clipboardData;
    // 图片优先：截图后直接 Ctrl+V。命中就完全不碰文本分支，
    // 否则带图粘贴会被 getData("text/plain") 拿到空串、把原内容替换成空。
    const img = imageFileFromClipboard(cd);
    if (img) {
      e.preventDefault();
      insertPastedImage(img);
      return;
    }
    e.preventDefault();
    const text = (cd).getData("text/plain");
    const before = editor.innerHTML;
    suppressInput = true;
    document.execCommand("insertText", false, text);
    if (editor.innerHTML !== before) {
      commitHistory();
    }
    lastWasCommand = true;
    updatePlaceholder();
    scheduleAutosave();
    setTimeout(function () { suppressInput = false; }, 0);
  });

  /* =====================================================================
   * 初始化：恢复草稿、建立初始历史、注册拖放
   * ===================================================================== */
  async function init() {
    // 禁用主界面右键菜单（保持应用内统一体验，避免误触系统菜单）
    document.addEventListener("contextmenu", function (e) { e.preventDefault(); });
    // 先加载同目录配置文件（窗格大小/主题/工具栏布局等），再据其恢复
    await loadConfig();
    // 窗口尺寸/居中/显示已改由 Rust setup() 在显示前一步完成（不再依赖前端 JS），
    // 既保证双击 exe 必出窗口，又无「先默认尺寸后跳变」的闪动。
    // 源码栏自动换行（默认开启，可从配置恢复）
    softWrap = getConfig().softWrap !== false;
    if (sourceView) {
      sourceView.wrap = softWrap ? "soft" : "off";
      sourceView.classList.toggle("wrap-off", !softWrap);
    }
    // 启动即空白新文档，默认进入 Markdown 撰写模式（kind=markdown，path=null 待保存）。
    // 不再以 currentFile=null 的"中性空白"启动，以便开箱即用 Markdown 的
    // WYSIWYG 往返 / 大纲 / 围栏块(math,mermaid) 等能力；标题仍显示"未打开文件"。
    // 注意：须先定 currentFile 再渲染工具栏——md 下要隐藏 htmlOnly 按钮（下划线/颜色/视频）。
    currentFile = { path: null, kind: "markdown" };
    // 依据配置动态渲染工具栏（顺序 / 显隐由设置弹窗的 ↑/↓ 调整）
    renderToolbar();
    applyMarkedConfig(); // 屏蔽 GFM 删除线对医学文本 ~ 范围的误判（必须在首次 marked.parse 前生效）
    updatePlaceholder();
    history = [takeSnapshot()];
    historyIndex = 0;
    lastWasCommand = true;
    lastChangeTs = Date.now();
    updateToolbarState();
    setupDragDrop();
    bindEpubControls();

    // 状态栏：编辑器内容 / 光标 / 编码变化时刷新（直接写 #status，不弹 Toast）
    try {
      if (typeof MutationObserver !== "undefined" && editor) {
        const mo = new MutationObserver(function () { scheduleStatus(); });
        mo.observe(editor, { childList: true, subtree: true, characterData: true });
      }
    } catch (e) {}
    updateEditorStatus();

    // 顶部提示：点击即可关闭
    const toastEl = document.getElementById("toast");
    if (toastEl) {
      toastEl.addEventListener("click", function () { this.classList.remove("show"); });
    }
    setupCloseGuard();   // 关闭保护：有未保存修改时弹确认（须在窗口 API 可用后注册）
    refreshDirtyMark();  // 初始脏标记（恢复上次分栏等操作后再刷一次，保证口径一致）
    applyTheme(appConfig.theme);
    // 工作目录侧栏：恢复上次的展开状态与宽度（默认折叠，不挤压画布）
    applyWorkdirWidth();
    setWorkdirOpen(!!appConfig.workdirOpen, false);
    // 应用上次页面缩放；没有记录时也走一次排版，确保字号/行高/段距/字体落到 CSS 变量
    try {
      const z = parseFloat(localStorage.getItem("editorZoom"));
      if (!isNaN(z) && z >= 0.5 && z <= 2) applyZoom(z, false);
      else applyTypography();
    } catch (e) {}
    loadHostPlatform();   // 新文件默认行尾要判平台，先问一次缓存起来
    // 多标签下视图模式按标签独立保存与恢复，不再用全局 sourceSplit 默认值强制首标签分栏。
    // 会话恢复：按上次保存的路径列表逐个重开标签，再把上次「不保存」丢弃的副本内容自动恢复进去。
    // 兼容旧版纯字符串数组与新三件套 { path, scroll }；scroll 为上次离开前的滚动位置。
    // 设置 → 其他里可关掉「下次启动恢复上次打开的文件」；关掉后直接开空白文档
    const resumeTabs = appConfig.resumeTabs !== false;
    const savedRaw = (resumeTabs && Array.isArray(appConfig.openTabs)) ? appConfig.openTabs : [];
    let restoreFailed = 0;
    for (let i = 0; i < savedRaw.length; i++) {
      const e = savedRaw[i];
      if (!e) continue;
      const p = (typeof e === "string") ? e : (e.path || "");
      if (!p) continue;
      const sc = (typeof e === "object" && e.scroll) ? e.scroll : null;
      try { await openPathInTab(p, { scroll: sc }); } catch (e2) { restoreFailed++; }
    }
    // 上次会话里有文件被改名 / 删除 / 移动时，静默跳过会让人以为「标签自己没了」，这里明确说一句
    if (restoreFailed > 0) {
      showToast("有 " + restoreFailed + " 个上次打开的文件已不存在（可能被改名或移动），未能恢复");
    }
    try { await restoreUnsavedBackups(); } catch (e2) {}   // 副本自动恢复：不阻塞后续启动文件
    // 启动文件来源（优先级：多实例「新建」注入 > 多实例打开注入 > 命令行参数）；
    // 与会话恢复去重：同路径只激活，不重复开标签。
    if (window.__NEW_KIND__) {
      const nk = window.__NEW_KIND__ === "html" ? "html" : "markdown";
      await newBlankTab(nk);
      setStatus(nk === "html" ? "已新建 HTML 文档" : "已新建 Markdown 文档");
    } else if (window.__OPEN_PATH__) {
      await openPathInTab(window.__OPEN_PATH__);
    } else {
      try {
        const initialFile = await tauriInvoke("get_initial_file");
        if (initialFile) await openPathInTab(initialFile);
      } catch (e) {}
    }
    // 单实例交接：先挂监听，再补取启动早期缓冲的路径（默认「已在窗口内开标签」，
    // 设置改成「打开到新窗口」时 Rust 不交接，这里不会有待办）
    try { await setupExternalOpen(); } catch (e) {}
    // 一个标签都没有（干净安装 / 恢复路径全部失效）→ 空白 Markdown 起手
    if (!tabs.length) await newBlankTab("markdown");
    renderTabs();
    persistOpenTabs();
  }

  init();
})();
