/* 多标签无头验证：把真实 src/index.html + src/app.js + src/pdf.js 装进 Edge，
 * mock 掉 Tauri 后端，用「会话恢复」一次打开 3 个不同类型文件，然后按脚本
 * 模拟切标签 / 改内容 / 关闭脏标签 / 新建标签，把断言结果写进 <html data-diag>。
 *
 *   node tools/tabdiag/serve.js
 *   msedge --headless=new --disable-gpu --virtual-time-budget=9000 \
 *          --dump-dom "http://127.0.0.1:8899/tabdiag.html" | grep data-diag
 *
 * 覆盖：标签栏 DOM 顺序、快照切换（markdown ↔ text ↔ html）、脏标记隔离、
 *       丢弃时写临时副本、新建标签、关闭确认弹窗。
 * 另可加 ?mode=single 只恢复 1 个文件，作为「单文件零回归」对照组。
 */
const http = require("http");
const fs = require("fs");
const path = require("path");

const root = path.resolve(__dirname, "../..");
const PORT = 8899;

const TYPES = {
  ".html": "text/html;charset=utf-8", ".js": "text/javascript",
  ".css": "text/css;charset=utf-8", ".json": "application/json",
  ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf",
  ".png": "image/png", ".jpg": "image/jpeg", ".svg": "image/svg+xml",
};

const FILES = {
  "D:/文档/甲.md": {
    path: "D:/文档/甲.md", kind: "markdown",
    content: "# 甲文档\n\n这是甲的第一段。\n",
    encoding: "utf-8", bom: "", line_ending: "lf", read_only: false,
  },
  "D:/文档/乙.txt": {
    path: "D:/文档/乙.txt", kind: "text",
    content: "乙第一行\n乙第二行\n",
    encoding: "gbk", bom: "", line_ending: "crlf", read_only: false,
  },
  "D:/文档/丙.html": {
    path: "D:/文档/丙.html", kind: "html",
    content: "<!DOCTYPE html><html><head><meta charset=\"UTF-8\"><title>丙</title><style>p{color:#123456}</style></head><body><p>丙段落</p></body></html>",
    encoding: "utf-8", bom: "", line_ending: "lf", read_only: false,
  },
  // JSONC：带行注释 / 块注释 / 尾逗号，验证容错解析且原文不被冲掉
  "D:/文档/注释.json": {
    path: "D:/文档/注释.json", kind: "json",
    content: "{\n  // 业务配置\n  \"name\": \"测试甲\",\n  /* 端口 */\n  \"port\": 8080,\n  \"items\": [\n    { \"id\": 1, \"title\": \"甲\" }, // 行内注释\n    { \"id\": 2, \"title\": \"乙\" },\n  ],\n}\n",
    encoding: "utf-8", bom: "", line_ending: "lf", read_only: false,
  },
  // 代码高亮：fenced code 两侧（marked/hljs 渲染侧 + CM6 源码侧）
  "D:/文档/代码.md": {
    path: "D:/文档/代码.md", kind: "markdown",
    content: "# 代码高亮测试\n\n```js\nconst x = 42;\nfunction greet(n) { return \"hi \" + n; }\n```\n\n```python\ndef foo(x):\n    return x + 1\n```\n\n普通段落。\n",
    encoding: "utf-8", bom: "", line_ending: "lf", read_only: false,
  },
  // HTML 缩进美化：嵌套块级 + 行内混排 + ul/li，验证换行缩进与「行内不拆行」
  "D:/文档/结构.html": {
    path: "D:/文档/结构.html", kind: "html",
    content: "<!DOCTYPE html><html><head><meta charset=\"UTF-8\"><title>结构</title></head><body><div class=\"wrap\"><h1>标题</h1><p>段落<strong>加粗</strong>结尾</p><ul><li>一</li><li>二</li></ul></div></body></html>",
    encoding: "utf-8", bom: "", line_ending: "lf", read_only: false,
  },
  // 查找栏：中英文混排，便于验证计数 / 正则 / 全字匹配
  "D:/文档/查找.md": {
    path: "D:/文档/查找.md", kind: "markdown",
    content: "# 查找测试\n\n甲文档里的甲与乙。\n\n另一段：甲再次出现，还有 test 和 testing。\n",
    encoding: "utf-8", bom: "", line_ending: "lf", read_only: false,
  },
  // 未保存副本：启动时按 manifest 自动恢复到「甲.md」标签
  "D:/Temp/mojian/unsaved/甲-123456.md": {
    path: "D:/Temp/mojian/unsaved/甲-123456.md", kind: "markdown",
    content: "# 甲文档\n\n这是上次未保存的恢复内容。\n",
    encoding: "utf-8", bom: "", line_ending: "lf", read_only: false,
  },
  // 对比功能：一对纯文本（行差固定可断言）+ 一对 Markdown（走 turndown 归一）
  "D:/文档/旧甲.txt": {
    path: "D:/文档/旧甲.txt", kind: "text",
    content: "第一行相同\n第二行旧\n第三行相同\n只在旧版\n",
    encoding: "utf-8", bom: "", line_ending: "lf", read_only: false,
  },
  "D:/文档/新甲.txt": {
    path: "D:/文档/新甲.txt", kind: "text",
    content: "第一行相同\n第二行新\n第三行相同\n",
    encoding: "utf-8", bom: "", line_ending: "lf", read_only: false,
  },
  "D:/文档/旧版.md": {
    path: "D:/文档/旧版.md", kind: "markdown",
    content: "# 报告\n\n第一段保持不变。\n\n第二段旧内容。\n",
    encoding: "utf-8", bom: "", line_ending: "lf", read_only: false,
  },
  "D:/文档/新版.md": {
    path: "D:/文档/新版.md", kind: "markdown",
    content: "# 报告\n\n第一段保持不变。\n\n第二段新内容。\n\n新增一段。\n",
    encoding: "utf-8", bom: "", line_ending: "lf", read_only: false,
  },
};
// 大日志：验证「打开大文件有遮罩提示、完成后收起、字数统计不卡」
const BIG_LOG_PATH = "D:/文档/大日志.log";
BIG_LOG_BODY = "";
for (let bi = 0; bi < 46000; bi++) BIG_LOG_BODY += "127.0.0.1 - - [24/Nov/2026 10:00:18] \"GET /api/poll-drop-path HTTP/1.1\" 200 -\n";
FILES[BIG_LOG_PATH] = {
  path: BIG_LOG_PATH, kind: "text",
  content: BIG_LOG_BODY, encoding: "utf-8", bom: "", line_ending: "lf", read_only: false,
};
// 真实 README：复现「打开仓库 README.md 后分栏/原文按钮点不动」
const README_PATH = "D:/Share/Scripts/Explore/mojian/README.md";
FILES[README_PATH] = {
  path: README_PATH, kind: "markdown",
  content: fs.readFileSync(path.join(root, "README.md"), "utf8"),
  encoding: "utf-8", bom: "", line_ending: "lf", read_only: false,
};

// 真实「记事.txt」：复现缩进被 Markdown 误判成代码块染红
const NOTE_PATH = "D:/OneDrive - Inxmed/Office/记事.txt";
FILES[NOTE_PATH] = {
  path: NOTE_PATH, kind: "text",
  content: fs.readFileSync(NOTE_PATH, "utf8"),
  encoding: "utf-8", bom: "", line_ending: "lf", read_only: false,
};

// 显式列出：unsaved 副本只供 backuprestore 场景按 manifest 恢复，不参与默认会话恢复
const OPEN_TABS = ["D:/文档/甲.md", "D:/文档/乙.txt", "D:/文档/丙.html"];

/* 渲染侧行号 + GFM 任务清单场景：复刻用户 todo.md 的结构——
   标题段落 → 有序列表（一项一行）→ 独立段落 → 另一个有序列表 → 任务清单 */
const TODO_PATH = "D:/文档/todo.md";
FILES[TODO_PATH] = {
  path: TODO_PATH, kind: "markdown",
  content: [
    "**阅画**：", "",
    "1.  可否把 AiPlugin 和 EmbedPlugin 整合一下？",
    "2.  本地相似图有无快速跳过明显不相似的？",
    "3.  下方相似图可否加个右键菜单快速比较？", "",
    "把右下角标注工具属性调节都改成右键菜单吧", "",
    "**墨笺**", "",
    "1.  分栏左边的行数为何不完全显示？",
    "2.  是否支持加入类 todo list 的勾选框？", "",
    "- [ ] 未完成任务", "",
    "- [x] 已完成任务", "",
    "- [ ] 第三项",
    ""
  ].join("\n"),
  encoding: "utf-8", bom: "", line_ending: "lf", read_only: false,
};

/* PDF 标签验证只测 app.js 的标签管理（切换重建 / 脏确认 / 标签栏可见性），
   用 stub 顶掉 pdf.js，避免把第三方 PDF 解析的复杂度混进来。 */
const PDF_STUB = `<script>
(function () {
  window.__PDF_DIRTY__ = false;
  var root = function () { return document.getElementById("pdf-root"); };
  var tb = function () { return document.getElementById("toolbar"); };
  window.PDFApp = {
    open: function (p) {
      window.__PDF_OPEN__ = p;
      if (root()) root().classList.remove("hidden");
      if (tb()) tb().classList.add("hidden");
      window.__pdfActive = true;
      window.__PDF_DIRTY__ = false;
    },
    close: function () {
      if (root()) root().classList.add("hidden");
      if (tb()) tb().classList.remove("hidden");
      window.__pdfActive = false;
      window.__PDF_DIRTY__ = false;
    },
    isDirty: function () { return window.__PDF_DIRTY__ === true; },
    save: function () { window.__PDF_DIRTY__ = false; return Promise.resolve(); },
    saveAs: function () { return Promise.resolve(); },
    undo: function () {}, merge: function () {}, init: function () {},
    isActive: function () { return window.__pdfActive === true; },
    getToolbarCtx: function () { return {}; },
    resetToolbar: function () {}, renderToolbar: function () {}
  };
})();
</script>`;

function buildPage(mode) {
  let html = fs.readFileSync(path.join(root, "src/index.html"), "utf8");
  html = html.replace(/<script[\s\S]*?<\/script>/gi, "");
  html = html.replace(/<head>/i, '<head>\n<base href="/src/">' +
    (mode === "cm6off" ? '<script>try{localStorage.setItem("mojianNoCm6","1")}catch(e){}</script>' : ''));
  const paths = mode === "single" ? [OPEN_TABS[0]]
    : mode === "readmeprobe" ? [README_PATH]
    : mode === "notecolor" ? [NOTE_PATH]
    : mode === "pdf" ? [OPEN_TABS[0], "D:/文档/丁.pdf"]
    : mode === "jsonc" ? ["D:/文档/注释.json"]
    : mode === "mdsavejson" ? [OPEN_TABS[0]]
    : mode === "codehl" ? ["D:/文档/代码.md"]
    : mode === "prettyhtml" ? ["D:/文档/结构.html"]
    : mode === "findv2" ? ["D:/文档/查找.md"]
    : mode === "statusbar" ? ["D:/文档/甲.md"]
    : mode === "bigopen" || mode === "scrolldiag" ? [BIG_LOG_PATH]
    : mode === "tasklist" ? [TODO_PATH]
    : mode === "pasteimage" ? ["D:/文档/甲.md"]
    : mode === "compare" ? ["D:/文档/旧甲.txt", "D:/文档/新甲.txt", "D:/文档/旧版.md", "D:/文档/新版.md"]
    : OPEN_TABS;

  const inject = `
<script>
(function () {
  window.__PAGE_ERRORS__ = [];
  window.addEventListener("error", function (e) {
    window.__PAGE_ERRORS__.push(String(e.message));
    window.__PAGE_ERROR_STACKS__ = window.__PAGE_ERROR_STACKS__ || [];
    window.__PAGE_ERROR_STACKS__.push(String((e.error && e.error.stack) || e.message));
    document.documentElement.setAttribute("data-err", String(e.message));
  });
  window.addEventListener("unhandledrejection", function (e) {
    var r = e.reason;
    document.documentElement.setAttribute("data-reject", String((r && r.stack) || r));
  });
  var FILES = ${JSON.stringify(FILES)};
  var CONFIG = ${JSON.stringify(JSON.stringify(mode === "backuprestore"
    ? { openTabs: paths, unsavedBackups: [{ originalPath: "D:/文档/甲.md", backupPath: "D:/Temp/mojian/unsaved/甲-123456.md", time: 1, encoding: "utf-8" }] }
    : { openTabs: paths }))};
  window.MODE = ${JSON.stringify(mode)};
  window.__README_TEXT__ = FILES[${JSON.stringify(README_PATH)}].content;
  window.__SAVES__ = [];
  window.__BACKUPS__ = [];
  window.__CONFIGS__ = [];
  var winProxy = {
    innerSize: function () { return Promise.resolve({ width: 1132, height: 700 }); },
    outerSize: function () { return Promise.resolve({ width: 1132, height: 700 }); },
    scaleFactor: function () { return Promise.resolve(1); },
    isMaximized: function () { return Promise.resolve(false); },
    setSize: function () { return Promise.resolve(); },
    center: function () { return Promise.resolve(); },
    show: function () { return Promise.resolve(); },
    setFocus: function () { return Promise.resolve(); },
    onResized: function () { return function () {}; },
    onCloseRequested: function () { return function () {}; },
    onMoved: function () { return function () {}; },
    setTitle: function () { return Promise.resolve(); },
    destroy: function () { return Promise.resolve(); }
  };
  window.__TAURI__ = {
    core: {
      invoke: function (cmd, args) {
        args = args || {};
        if (cmd === "get_initial_file") return Promise.resolve(null);
        if (cmd === "read_config") return Promise.resolve(CONFIG);
        if (cmd === "write_config") { window.__CONFIGS__.push(args.content); return Promise.resolve(null); }
        if (cmd === "open_file") {
          window.__OPEN_ENCS__ = window.__OPEN_ENCS__ || [];
          window.__OPEN_ENCS__.push({ path: args.path, encoding: args.encoding || "" });
          var f = FILES[args.path];
          if (!f) return Promise.reject(new Error("no such file: " + args.path));
          // 编码场景：按请求的编码返回不同文本，验证切换编码确实重新读取并改写了内容
          if (window.MODE === "encoding" && f.kind === "text" && args.encoding) {
            var r = Object.assign({}, f);
            r.content = args.encoding === "gbk" ? ("GBK解码结果\\n" + Array(40).join("行内容\\n")) : ("UTF8解码结果\\n" + Array(40).join("行内容\\n"));
            r.encoding = args.encoding;
            return Promise.resolve(r);
          }
          return Promise.resolve(f);
        }
        if (cmd === "save_file") {
          window.__SAVES__.push(args);
          // 落盘后登记到 mock 文件表：另存为会在新标签里重新读取该路径
          FILES[args.path] = {
            path: args.path,
            kind: args.kind,
            content: args.content,
            encoding: args.encoding || "utf-8",
            bom: args.bom || "",
            line_ending: args.lineEnding || "lf",
            read_only: false
          };
          return Promise.resolve(null);
        }
        if (cmd === "save_unsaved_backup") {
          window.__BACKUPS__.push(args);
          return Promise.resolve("C:/Temp/mojian/unsaved/backup.txt");
        }
        if (cmd === "list_supported_files") return Promise.resolve([]);
        if (cmd === "list_directory") {
          window.__LISTED_DIRS__ = window.__LISTED_DIRS__ || [];
          window.__LISTED_DIRS__.push(args.dir);
          // 固定返回一份 D:/文档 的列举，验证侧栏渲染 / 双击打开 / 双击目录下钻
          if (args.dir === "D:/文档") {
            return Promise.resolve([
              { name: "子目录", path: "D:/文档/子目录", is_dir: true },
              { name: "甲.md", path: "D:/文档/甲.md", is_dir: false },
              { name: "乙.txt", path: "D:/文档/乙.txt", is_dir: false },
              { name: "丙.html", path: "D:/文档/丙.html", is_dir: false },
              { name: "丁.pdf", path: "D:/文档/丁.pdf", is_dir: false }
            ]);
          }
          return Promise.resolve([
            { name: " deeper.md", path: args.dir + "/deeper.md", is_dir: false }
          ]);
        }
        if (cmd === "get_file_association_state") return Promise.resolve(window.MODE === "shot" ? ["md", "svg", "json"] : {});
        if (cmd === "load_signatures") return Promise.resolve("[]");
        if (cmd === "get_app_version") return Promise.resolve("1.0.8");
        // 排版场景：谎报 Windows，用来验证「新文件行尾跟随系统」落到 CRLF
        if (cmd === "get_platform") return Promise.resolve("windows");
        if (cmd === "open_containing_folder") return Promise.resolve(null);
        if (cmd === "open_new_instance") return Promise.resolve(null);
        return Promise.resolve(null);
      },
      convertFileSrc: function (p) { return p; }
    },
    event: { listen: function () { return Promise.resolve(function () {}); }, emit: function () { return Promise.resolve(); } },
    dialog: {
      open: function () { return Promise.resolve(null); },
      save: function (opts) {
        window.__SAVE_DIALOGS__ = (window.__SAVE_DIALOGS__ || 0) + 1;
        (window.__SAVE_OPTS__ = window.__SAVE_OPTS__ || []).push(opts || {});
        // 另存为场景：两次调用给不同新路径，验证「写新文件、原文件不动」及两种模式
        if (window.MODE === "saveasenc") {
          return Promise.resolve(window.__SAVE_DIALOGS__ === 1 ? "D:/文档/转码目标.txt" : "D:/文档/默认另存.txt");
        }
        if (window.MODE === "mdsavejson") return Promise.resolve("D:/文档/草稿.json");
        if (window.MODE === "typeset") return Promise.resolve("D:/文档/排版新建.md");
        return Promise.resolve(null);
      },
      message: function () { return Promise.resolve(null); },
      ask: function () { return Promise.resolve(false); }
    },
    window: {
      getCurrentWindow: function () { return winProxy; },
      PhysicalSize: function (w, h) { this.width = w; this.height = h; }
    }
  };
})();
</script>
<script src="vendor/pdfjs/pdf.min.js"></script>
<script src="vendor/pdf-lib/pdf-lib.min.js"></script>
<script src="vendor/highlight.min.js"></script>
<script src="vendor/marked.min.js"></script>
<script src="vendor/turndown.js"></script>
<script src="vendor/mermaid.min.js"></script>
<script src="vendor/katex/katex.min.js"></script>
<script src="tooltip.js"></script>
<script src="pdf-cache.js"></script>
<script src="pdf.js"></script>
${mode === "pdf" ? PDF_STUB : ""}
<script src="vendor/reveal/reveal.js"></script>
<script src="vendor/cm6.min.js"></script>
<script src="cm6-adapter.js"></script>
<script src="diff.js"></script>
<script src="pretty-html.js"></script>
<script src="app.js"></script>
<script>
(function () {
  var R = { steps: [] };
  // 记录打开大文件时遮罩的显示/收起轨迹（observer 早于 setTimeout callback 安装，
  // 能捕获 init() 里 openPathInTab 异步段产生的 class 变化）
  window.__OPEN_LOADING_HISTORY__ = [];
  try {
    var _olObs = new MutationObserver(function () {
      var el = document.getElementById("open-loading");
      if (!el) return;
      window.__OPEN_LOADING_HISTORY__.push({
        hidden: el.classList.contains("hidden"),
        text: (document.getElementById("open-loading-text") || {}).textContent || ""
      });
    });
    _olObs.observe(document.documentElement, { subtree: true, attributes: true, attributeFilter: ["class"] });
  } catch (e) {}
  function $(id) { return document.getElementById(id); }
  // dialog 现在用原生 showModal()/close()：open 属性才是真相，class 仍保留兼容旧分支
  function modalOpen(el) {
    if (!el) return false;
    if (typeof el.open === "boolean") return el.open;   // 原生 dialog 以 open 属性为准
    return !el.classList.contains("hidden");            // 普通 div 仍看 class
  }
  function tabEls() { return Array.prototype.slice.call(document.querySelectorAll("#tab-list .tab")); }
  function snap(label, extra) {
    var e = $("editor"), sv = $("source-view"), bar = $("tab-bar");
    var s = {
      label: label,
      tabs: tabEls().map(function (el) {
        return {
          id: el.dataset.tabId,
          title: (el.querySelector(".tab-label") || {}).textContent,
          active: el.classList.contains("active"),
          dirty: !el.querySelector(".tab-dot").classList.contains("hidden")
        };
      }),
      editorHtml: e ? e.innerHTML : null,
      sourceValue: sv ? sv.value : null,
      filePath: ($("file-path") || {}).textContent,
      encoding: ($("encoding-select") || {}).value,
      wrapSource: $("editor-wrap").classList.contains("source"),
      toolbarTextMode: $("toolbar").classList.contains("text-mode"),
      fileStyle: !!document.getElementById("file-style"),
      tabBarHidden: bar.classList.contains("hidden"),
      pdfRootShown: !$("pdf-root").classList.contains("hidden")
    };
    if (extra) Object.keys(extra).forEach(function (k) { s[k] = extra[k]; });
    R.steps.push(s);
    return s;
  }
  function wait(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function clickTab(i) { var els = tabEls(); if (els[i]) els[i].click(); }

  // 标签栏必须位于 #toolbar 之后、#editor-wrap 之前（且是 body 的兄弟级子节点）
  function layoutOk() {
    var tb = $("toolbar"), bar = $("tab-bar"), ew = $("editor-wrap");
    if (!tb || !bar || !ew) return false;
    var after = Node.DOCUMENT_POSITION_FOLLOWING;
    return !!(tb.compareDocumentPosition(bar) & after) &&
           !!(bar.compareDocumentPosition(ew) & after) &&
           tb.parentNode === bar.parentNode && bar.parentNode === ew.parentNode;
  }

  setTimeout(async function () {
    document.documentElement.setAttribute("data-phase", "callback-start:" + MODE);
    R.layoutOk = layoutOk();
    R.errors = [];
    snap("initial", { backups: window.__BACKUPS__.length });

    if (MODE === "readmeprobe") {
      var P = { checks: {}, detail: {} };
      await wait(500);
      var sb = document.querySelector('#toolbar [data-action="source"]');
      var pb = document.querySelector('#toolbar [data-action="split"]');
      P.detail.buttons = { source: !!sb, split: !!pb };
      P.detail.editorHead = $("editor").innerHTML.slice(0, 120);
      P.detail.errorsBefore = (window.__PAGE_ERRORS__ || []).slice();
      P.detail.stacksBefore = (window.__PAGE_ERROR_STACKS__ || []).slice();
      // 二分定位：逐行喂给 CM6，找出触发 parser 异常的原文行
      var srcText = $("source-view").value || "";
      var lines = (window.__README_TEXT__ || "").split("\\n");
      P.detail.lineCount = lines.length;
      function trySet(text) {
        try { $("source-view").value = text; return null; }
        catch (e) { return String(e && e.message || e); }
      }
      P.detail.badLines = [];
      for (var li = 0; li < lines.length; li++) {
        var er = trySet(lines[li]);
        if (er) P.detail.badLines.push({ line: li + 1, text: lines[li].slice(0, 120), err: er });
        trySet("");
      }
      P.detail.srcTextLen = srcText.length;
      if (sb) sb.click();
      await wait(350);
      P.detail.afterSourceClick = {
        sourceClass: $("editor-wrap").classList.contains("source"),
        sourceValueLen: $("source-view").value.length,
        errors: (window.__PAGE_ERRORS__ || []).slice(),
        stacks: (window.__PAGE_ERROR_STACKS__ || []).slice()
      };
      if (sb) sb.click();
      await wait(300);
      if (pb) pb.click();
      await wait(400);
      P.detail.afterSplitClick = {
        splitClass: $("editor-wrap").classList.contains("split"),
        sourceValueLen: $("source-view").value.length,
        errors: (window.__PAGE_ERRORS__ || []).slice(),
        stacks: (window.__PAGE_ERROR_STACKS__ || []).slice()
      };
      P.checks.buttonsExist = !!sb && !!pb;
      P.checks.noErrors = (window.__PAGE_ERRORS__ || []).length === 0;
      P.checks.sourceWorked = P.detail.afterSourceClick.sourceClass;
      P.checks.splitWorked = P.detail.afterSplitClick.splitClass;
      document.documentElement.setAttribute("data-diag", JSON.stringify(P));
      return;
    }

    if (MODE === "textwidth") {
      var W = { checks: {}, detail: {} };
      await wait(500);
      var ew = $("editor-wrap"), sw = $("source-view-wrap"), ed = $("editor");
      function widths() {
        return {
          editorMaxWidth: getComputedStyle(ed).maxWidth,
          editorWidth: Math.round(ed.getBoundingClientRect().width),
          sourceMaxWidth: getComputedStyle(sw).maxWidth,
          sourceWidth: Math.round(sw.getBoundingClientRect().width),
          canvasWidth: Math.round(ew.getBoundingClientRect().width)
        };
      }
      W.detail.md = widths();
      clickTab(1); await wait(450);   // 乙.txt
      W.detail.text = widths();
      clickTab(0); await wait(400);   // 回 Markdown
      W.detail.mdBack = widths();
      // 两种模式互斥：渲染态量 .editor，源码/文本态量 .source-view-wrap，隐藏的那个宽度为 0
      function full(w) { return w.editorMaxWidth === "none" && w.sourceMaxWidth === "none"
        && w.canvasWidth > 1000 && (w.editorWidth > 1000 || w.sourceWidth > 1000); }
      W.checks.mdFullWidth = full(W.detail.md);
      W.checks.textFullWidth = full(W.detail.text) && W.detail.text.sourceWidth > 1000;
      W.checks.backToMdFullWidth = full(W.detail.mdBack);
      W.checks.noJsErrors = (window.__PAGE_ERRORS__ || []).length === 0;
      document.documentElement.setAttribute("data-diag", JSON.stringify(W));
      return;
    }

    if (MODE === "notecolor") {
      var N = { checks: {}, detail: {} };
      await wait(700);
      var ncm = window.__CM6_VIEW__;
      N.detail.cm6 = !!ncm;
      function lineColors(text) {
        var ls = Array.prototype.slice.call(ncm.contentDOM.querySelectorAll(".cm-line"));
        var el = ls.filter(function (l) { return (l.textContent || "").indexOf(text) >= 0; })[0];
        if (!el) return null;
        return Array.prototype.map.call(el.querySelectorAll("span"), function (s) {
          return getComputedStyle(s).color;
        });
      }
      var RED = "rgb(185, 28, 28)";
      N.detail.plain33 = lineColors("铂耐药卵巢癌");
      N.detail.plain34 = lineColors("基线转移与基线疗评记录");
      function noRed(list) { return !!list && list.every(function (c) { return c !== RED; }); }
      N.checks.plainNoRed = noRed(N.detail.plain33) && noRed(N.detail.plain34);
      // 对照：强制切回 Markdown 解析，同一段缩进应重新变红（证明根因是语言误判）
      if (ncm && window.CM6) {
        ncm.dispatch({ effects: window.CM6.langCompartment.reconfigure(window.CM6.markdownLanguage) });
        await wait(300);
        N.detail.markdown33 = lineColors("铂耐药卵巢癌");
        N.checks.markdownWouldTurnRed = !!N.detail.markdown33
          && N.detail.markdown33.some(function (c) { return c === RED; });
        document.dispatchEvent(new CustomEvent("mojian:filekind", { detail: { kind: "text" } }));
        await wait(300);
        N.detail.restored33 = lineColors("铂耐药卵巢癌");
        N.checks.restoredNoRed = noRed(N.detail.restored33);
      }
      N.checks.noJsErrors = (window.__PAGE_ERRORS__ || []).length === 0;
      document.documentElement.setAttribute("data-diag", JSON.stringify(N));
      return;
    }

    if (MODE === "single") {
      // 对照组：只恢复 1 个 Markdown，确认单文件行为没有被多标签改造破坏
      R.assert = {
        oneTab: tabEls().length === 1,
        mdRendered: /甲文档/.test($("editor").innerHTML),
        noSourceMode: !$("editor-wrap").classList.contains("source")
      };
      document.documentElement.setAttribute("data-diag", JSON.stringify(R));
      return;
    }

    if (MODE === "settings") {
      var S = {};
      S.topBtn = (($("toolbar-settings-btn") || {}).textContent || "").trim();
      S.hintGone = !document.querySelector(".app-header .hint");
      S.tabs = Array.prototype.slice.call(document.querySelectorAll("#tb-tabs .tb-tab"))
        .map(function (b) { return b.dataset.tab; });
      $("toolbar-settings-btn").click(); await wait(200);
      R.settingsOpen = modalOpen($("toolbar-settings"));
      // 滚动链隔离：外壳不滚、内容滚，内容滚到底不带动 page/body
      var sCard = $("toolbar-settings").querySelector(".modal-card");
      var sBody = $("toolbar-settings").querySelector(".tb-scroll-body");
      S.cardNoScroll = getComputedStyle(sCard).overflowY === "hidden";
      S.bodyOverscroll = getComputedStyle(sBody).overscrollBehaviorY === "contain";
      document.scrollingElement.scrollTop = 0;
      sBody.scrollTop = sBody.scrollHeight;
      await wait(80);
      S.pageStaysTop = document.scrollingElement.scrollTop === 0;
      S.cardOverflowY = getComputedStyle(sCard).overflowY;
      S.bodyOverscrollY = getComputedStyle(sBody).overscrollBehaviorY;
      document.querySelector('#tb-tabs .tb-tab[data-tab="other"]').click(); await wait(150);
      S.otherShown = !$("tb-panel-other").classList.contains("hidden");
      S.backupDefault = $("backup-on-close").checked;
      // 设置项改成 zpad 风格后：卡片分组 + 每行右侧开关（原生 checkbox 被隐藏）
      var sw = document.querySelector("#tb-panel-other .set-switch .set-slider");
      S.otherCardStyled = !!sw && getComputedStyle(sw).borderRadius !== "0px";
      // 关于页：版本号来自 get_app_version（mock 1.0.8），GitHub 链接按钮带 data-url
      document.querySelector('#tb-tabs .tb-tab[data-tab="about"]').click(); await wait(250);
      S.aboutShown = !$("tb-panel-about").classList.contains("hidden");
      S.aboutVersion = $("about-version").textContent;
      S.aboutLinks = document.querySelectorAll("#tb-panel-about [data-url]").length;

      // 默认开启：脏标签关闭提示应说明会留副本，按钮文案简化为「不保存 / 保存」
      clickTab(0); await wait(350);
      var ed = $("editor");
      ed.innerHTML += "<p>临时改动SETTINGS</p>";
      ed.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: "S" }));
      await wait(180);
      var closeBtn = document.querySelector('#tab-list .tab [data-tab-close]');
      if (closeBtn) closeBtn.click(); await wait(250);
      S.descOn = $("tab-close-desc").textContent;
      S.discardText = $("tab-close-discard").textContent;
      S.saveText = $("tab-close-save").textContent;
      $("tab-close-cancel").click(); await wait(150);

      // 关掉副本开关（设置弹窗仍开着）；配置应落盘
      $("backup-on-close").checked = false;
      $("backup-on-close").dispatchEvent(new Event("change", { bubbles: true }));
      await wait(120);
      S.configWritten = (window.__CONFIGS__ || []).some(function (c) {
        try { return JSON.parse(c).backupOnClose === false; } catch (e) { return false; }
      });
      // 再关一次：提示改为「不会留下副本」，点「不保存」不写备份
      var backupsBefore = window.__BACKUPS__.length;
      closeBtn = document.querySelector('#tab-list .tab [data-tab-close]');
      if (closeBtn) closeBtn.click(); await wait(250);
      S.descOff = $("tab-close-desc").textContent;
      $("tab-close-discard").click(); await wait(500);
      S.noBackupWhenOff = window.__BACKUPS__.length === backupsBefore;
      S.tabCountAfter = tabEls().length;

      // 光标位置：切到文本标签（现为第 0 个），放到第 2 行第 2 字符
      clickTab(0); await wait(400);
      var sv = $("source-view");
      sv.focus();
      sv.selectionStart = sv.selectionEnd = 6;   // 乙.txt 第 2 行第 2 字符
      sv.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, key: "ArrowRight" }));
      await wait(300);
      S.statusText = $("status").textContent;

      S.assert = {
        layoutOk: R.layoutOk,
        topRenamed: S.topBtn === "设置",
        hintRemoved: S.hintGone === true,
        tabsFive: S.tabs.length === 5 && S.tabs.indexOf("editor") >= 0 &&
          S.tabs.indexOf("file") >= 0 && S.tabs.indexOf("other") >= 0 && S.tabs.indexOf("about") >= 0,
        otherCardStyled: S.otherCardStyled === true,
        aboutPage: S.aboutShown === true && /1\.0\.8/.test(S.aboutVersion) && S.aboutLinks === 2,
        settingsOpened: R.settingsOpen === true,
        modalScrollIsolated: S.cardNoScroll === true && S.bodyOverscroll === true && S.pageStaysTop === true,
        otherPanelShown: S.otherShown === true,
        backupDefaultOn: S.backupDefault === true,
        buttonsSimplified: S.discardText === "不保存" && S.saveText === "保存",
        descOnMentionsBackup: /留一份副本/.test(S.descOn),
        settingPersisted: S.configWritten === true,
        descOffMentionsDiscard: /不会留下副本/.test(S.descOff),
        noBackupWhenOff: S.noBackupWhenOff === true,
        tabClosed: S.tabCountAfter === 2,
        cursorLineChar: /行 2，字符 2/.test(S.statusText || ""),
        noJsErrors: (window.__PAGE_ERRORS__ || []).length === 0
      };
      document.documentElement.setAttribute("data-diag", JSON.stringify(S));
      return;
    }

    if (MODE === "typeset") {
      var TS = { checks: {}, detail: {} };
      function optCount(id) { var el = $(id); return el ? el.options.length : 0; }
      function setSel(id, v) {
        var el = $(id);
        el.value = String(v);
        el.dispatchEvent(new Event("change", { bubbles: true }));
      }
      function tabKey(target) {
        target.dispatchEvent(new KeyboardEvent("keydown", {
          key: "Tab", bubbles: true, cancelable: true
        }));
      }
      var ed = $("editor");
      // 默认激活的是 3 号 HTML 标签；先切到 1 号 Markdown，行号条与段落才有东西可断言
      clickTab(0); await wait(450);
      $("toolbar-settings-btn").click(); await wait(220);
      document.querySelector('#tb-tabs .tb-tab[data-tab="editor"]').click(); await wait(180);
      TS.checks.editorPanelShown = !$("tb-panel-editor").classList.contains("hidden");
      TS.detail.optCounts = { body: optCount("sel-editor-font"), mono: optCount("sel-source-font"),
        size: optCount("sel-editor-size"), tab: optCount("sel-tab-size") };
      TS.checks.selectsFilled = optCount("sel-editor-font") === 7 && optCount("sel-source-font") === 6 &&
        optCount("sel-editor-size") === 13 && optCount("sel-tab-size") === 3;
      TS.checks.defaultsSelected = $("sel-editor-size").value === "16" && $("sel-editor-lh").value === "1.7" &&
        $("sel-tab-size").value === "4" && $("use-tabs").checked === false;

      // 1) 正文字号 20：编辑区字号与行号条高度都要跟着变
      setSel("sel-editor-size", 20); await wait(200);
      TS.detail.fontSize = getComputedStyle(ed).fontSize;
      TS.checks.fontSizeApplied = getComputedStyle(ed).fontSize === "20px";
      var chip = document.querySelector("#editor-gutter .editor-gutter-line");
      TS.detail.chipH = chip ? chip.style.height : null;
      TS.checks.gutterFollows = !!chip && chip.style.height === "34px";   // 20 × 1.7

      // 2) 行高 2.0 → 40px
      setSel("sel-editor-lh", 2); await wait(180);
      TS.detail.lineHeight = getComputedStyle(ed).lineHeight;
      TS.checks.lineHeightApplied = getComputedStyle(ed).lineHeight === "40px";

      // 3) 段距 1.0 → 段落上下各 20px
      setSel("sel-para-spacing", 1); await wait(150);
      var p0 = ed.querySelector("p");
      TS.detail.paraMargin = p0 ? getComputedStyle(p0).marginTop : null;
      TS.checks.paraSpacingApplied = !!p0 && getComputedStyle(p0).marginTop === "20px";

      // 4) 字体换成微软雅黑
      setSel("sel-editor-font", "yahei"); await wait(150);
      TS.detail.fontFamily = getComputedStyle(ed).fontFamily;
      TS.checks.fontApplied = /Microsoft YaHei/i.test(getComputedStyle(ed).fontFamily);

      // 5) Tab 宽度 2 → 源码栏插 2 空格；再开「用制表符」→ 插 \t
      setSel("sel-tab-size", 2); await wait(150);
      var sv = $("source-view");
      sv.focus(); sv.value = "x"; sv.setSelectionRange(1, 1);
      tabKey(sv); await wait(80);
      TS.detail.tabTwo = JSON.stringify(sv.value);
      TS.checks.tabWidthApplied = sv.value === "x  ";
      $("use-tabs").checked = true;
      $("use-tabs").dispatchEvent(new Event("change", { bubbles: true }));
      await wait(150);
      sv.value = "y"; sv.setSelectionRange(1, 1);
      tabKey(sv); await wait(80);
      TS.detail.tabRaw = JSON.stringify(sv.value);
      TS.checks.useTabsApplied = sv.value === "y\\t";

      // 6) 恢复默认：字号回 16、行高 16×1.7=27.2、Tab 回 4
      $("typeset-reset").click(); await wait(250);
      TS.detail.afterReset = { size: getComputedStyle(ed).fontSize, lh: getComputedStyle(ed).lineHeight };
      TS.checks.resetRestores = getComputedStyle(ed).fontSize === "16px" &&
        getComputedStyle(ed).lineHeight === "27.2px" && $("sel-tab-size").value === "4";

      // 7) 文件页：文件关联已并入，原来的独立 Tab 不存在
      document.querySelector('#tb-tabs .tb-tab[data-tab="file"]').click(); await wait(150);
      TS.checks.filePanelShown = !$("tb-panel-file").classList.contains("hidden");
      TS.checks.assocMergedIntoFile = !!document.querySelector("#tb-panel-file .tb-assoc-block") &&
        !$("tb-panel-assoc");
      TS.checks.newFileDefaultsShown = $("sel-new-encoding").value === "" && $("sel-new-eol").value === "system";

      // 8) 新建 Markdown 另存：没有原文件，行尾应按「跟随系统」写成 CRLF（mock 平台=windows）
      document.querySelector("#toolbar-settings [data-close]").click(); await wait(250);
      document.querySelector('[data-action="new"]').click(); await wait(250);
      $("new-md").click(); await wait(400);
      ed.innerHTML = "<p>排版新建</p>";
      ed.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: "排" }));
      await wait(200);
      var savesBefore = window.__SAVES__.length;
      document.querySelector('[data-action="save"]').click(); await wait(500);
      var lastSave = window.__SAVES__[savesBefore];
      TS.detail.savedEol = lastSave ? lastSave.lineEnding : null;
      TS.checks.newFileEolFollowsSystem = !!lastSave && lastSave.lineEnding === "crlf";

      TS.assert = TS.checks;
      document.documentElement.setAttribute("data-diag", JSON.stringify(TS));
      return;
    }

    // 截图用：停在「设置 → 编辑器」页，配合 --screenshot 看版式（不做断言）
    // 想截别的页就在 URL 上加 &tab=file / &tab=other / &tab=about
    if (MODE === "shot") {
      var wantTab = (location.search.match(/[?&]tab=(\\w+)/) || [])[1] || "editor";
      clickTab(0); await wait(450);
      $("toolbar-settings-btn").click(); await wait(250);
      var st = document.querySelector('#tb-tabs .tb-tab[data-tab="' + wantTab + '"]');
      if (st) st.click();
      await wait(300);
      R.shot = { tab: wantTab, tabs: tabEls().length };
      document.documentElement.setAttribute("data-diag", JSON.stringify(R));
      return;
    }

    if (MODE === "pdf") {
      var pdfTag = tabEls().filter(function (el) {
        return /丁\.pdf/.test((el.querySelector(".tab-label") || {}).textContent || "");
      })[0];
      R.pdf = { count: tabEls().length, initial: snap("pdfInitial") };
      clickTab(0); await wait(450); snap("pdfToMd");
      clickTab(1); await wait(450);
      window.__PDF_DIRTY__ = true;
      clickTab(0); await wait(350);
      R.pdf.promptShown = modalOpen($("tab-close-dialog"));
      R.pdf.stillOnPdf = tabEls()[1].classList.contains("active");
      snap("pdfLeavePrompt");
      $("tab-close-save").click(); await wait(550);
      R.pdf.savedAndSwitched = tabEls()[0].classList.contains("active");
      R.pdf.dirtyCleared = window.__PDF_DIRTY__ === false;
      snap("pdfSavedAndSwitched");
      R.assert = {
        layoutOk: R.layoutOk,
        twoTabs: R.pdf.count === 2,
        pdfTabExists: !!pdfTag,
        pdfActiveInitially: R.pdf.initial.tabs[1].active,
        tabBarVisibleOnPdf: R.pdf.initial.tabBarHidden === false,
        pdfRootShown: R.pdf.initial.pdfRootShown === true,
        mdRestored: /甲文档/.test($("editor").innerHTML),
        promptShown: R.pdf.promptShown,
        cancelStaysOnPdf: R.pdf.stillOnPdf,
        savedAndSwitched: R.pdf.savedAndSwitched,
        dirtyCleared: R.pdf.dirtyCleared,
        sigWhiteBgDefaultOff: $("pdf-sign-white") ? $("pdf-sign-white").checked === false : true,
        noJsErrors: (window.__PAGE_ERRORS__ || []).length === 0
      };
      document.documentElement.setAttribute("data-diag", JSON.stringify(R));
      return;
    }

    if (MODE === "fav") {
      function ctx(i) {
        var el = tabEls()[i];
        if (!el) return;
        el.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 120, clientY: 160 }));
      }
      function mi(act) { return document.querySelector('[data-tab-menu="' + act + '"]'); }
      function menuState() {
        var f = mi("fav"), ml = mi("moveleft"), mr = mi("moveright");
        return {
          hidden: $("tab-menu").classList.contains("hidden"),
          favText: f ? f.textContent : null, favDisabled: f ? f.disabled : null,
          mlDisabled: ml ? ml.disabled : null, mrDisabled: mr ? mr.disabled : null
        };
      }
      function favs() {
        var out = [];
        window.__CONFIGS__.forEach(function (c) {
          try { var o = JSON.parse(c); if (Array.isArray(o.favorites)) out = o.favorites; } catch (e) {}
        });
        return out;
      }
      function savedOrder() {
        var out = [];
        window.__CONFIGS__.forEach(function (c) {
          try {
            var o = JSON.parse(c);
            if (Array.isArray(o.openTabs)) out = o.openTabs.map(function (x) { return typeof x === "string" ? x : x.path; });
          } catch (e) {}
        });
        return out;
      }
      function order() { return tabEls().map(function (el) { return (el.querySelector(".tab-label") || {}).textContent; }); }
      var F = { steps: [] };

      // 1) 右键第一个标签（甲）：收藏文案、左移禁用、右移可用
      ctx(0); await wait(80);
      F.firstMenu = menuState();
      // 2) 点「收藏此标签」→ 配置写入 + 星标出现
      mi("fav").click(); await wait(180);
      F.afterFav = { favs: favs(), starCount: document.querySelectorAll('#tab-list .tab-star').length };
      // 3) 右键最后一个标签（丙）：右移应禁用
      ctx(2); await wait(80);
      F.lastMenu = menuState();
      // 4) 丙前移一位 → 顺序变 甲/丙/乙（持久化 debounce 300ms，等足）
      mi("moveleft").click(); await wait(450);
      F.afterMove = { order: order(), persisted: savedOrder() };
      // 5) 再右键甲：文案应变「取消收藏」
      ctx(0); await wait(80);
      F.favMenuText = menuState().favText;
      document.body.click(); await wait(60);   // 关掉右键菜单
      // 6) 点标签栏 ☆ → 收藏夹下拉打开、列出 1 项
      $("tab-fav").click(); await wait(100);
      F.favDropdown = {
        shown: !$("fav-menu").classList.contains("hidden"),
        items: document.querySelectorAll('#fav-menu-list .fav-item').length,
        name: (document.querySelector('#fav-menu-list .fav-name') || {}).textContent
      };
      // 6b) 收藏项布局：名称占满剩余宽度、删除按钮贴右（验证 .fav-item .open/.del 选择器生效）
      (function () {
        var row = document.querySelector('#fav-menu-list .fav-item');
        var openBtn = row && row.querySelector(".open");
        var delBtn = row && row.querySelector(".del");
        var nameEl = row && row.querySelector(".fav-name");
        if (!row || !openBtn || !delBtn || !nameEl) return;
        function rr(el) { return el.getBoundingClientRect(); }
        var r = rr(row), o = rr(openBtn), d = rr(delBtn), n = rr(nameEl);
        F.favItemLayout = {
          rowW: Math.round(r.width), openW: Math.round(o.width),
          nameW: Math.round(n.width), delW: Math.round(d.width),
          delRightGap: Math.round(r.right - d.right),
          openFlexGrow: getComputedStyle(openBtn).flexGrow
        };
      })();
      // 7) 关闭甲标签（未脏，直接关）→ 剩 2 个
      document.body.click(); await wait(60);
      var jiaEl = tabEls().filter(function (el) { return /甲/.test(((el.querySelector(".tab-label") || {}).textContent) || ""); })[0];
      if (jiaEl) { var cb = jiaEl.querySelector("[data-tab-close]"); if (cb) cb.click(); }
      await wait(280);
      F.afterClose = { count: tabEls().length };
      // 8) 从收藏夹重新打开甲 → 回到 3 个
      $("tab-fav").click(); await wait(100);
      var op = document.querySelector('#fav-menu-list [data-fav-open]');
      if (op) op.click();
      await wait(550);
      F.afterReopen = { count: tabEls().length, hasJia: order().some(function (x) { return /甲/.test(x || ""); }) };
      // 9) 移除收藏 → favorites 清空、星标消失
      $("tab-fav").click(); await wait(100);
      var dl = document.querySelector('#fav-menu-list [data-fav-del]');
      if (dl) dl.click();
      await wait(160);
      F.afterRemove = { favs: favs(), starCount: document.querySelectorAll('#tab-list .tab-star').length };

      F.assert = {
        layoutOk: R.layoutOk,
        threeTabs: R.steps[0].tabs.length === 3,
        favLabelAdd: F.firstMenu.favText === "收藏此标签",
        firstLeftDisabled: F.firstMenu.mlDisabled === true,
        firstRightEnabled: F.firstMenu.mrDisabled === false,
        favWritten: F.afterFav.favs.length === 1 && /甲\.md/.test(F.afterFav.favs[0].path),
        starShown: F.afterFav.starCount === 1,
        lastRightDisabled: F.lastMenu.mrDisabled === true,
        movedOrder: F.afterMove.order[0] === "甲.md" && /丙\./.test(F.afterMove.order[1]),
        movedPersisted: F.afterMove.persisted.length === 3 && /丙\./.test(F.afterMove.persisted[1]),
        favLabelRemove: F.favMenuText === "取消收藏",
        dropdownShows: F.favDropdown.shown && F.favDropdown.items === 1 && /甲/.test(F.favDropdown.name || ""),
        favNameFillsWidth: F.favItemLayout && F.favItemLayout.openFlexGrow === "1" &&
          F.favItemLayout.nameW >= F.favItemLayout.openW - 40,
        favDelAtRight: F.favItemLayout && F.favItemLayout.delRightGap <= 3 &&
          F.favItemLayout.delW >= 20,
        closedOne: F.afterClose.count === 2,
        reopenedFromFav: F.afterReopen.count === 3 && F.afterReopen.hasJia,
        favRemoved: F.afterRemove.favs.length === 0 && F.afterRemove.starCount === 0,
        noJsErrors: (window.__PAGE_ERRORS__ || []).length === 0
      };
      document.documentElement.setAttribute("data-diag", JSON.stringify(F));
      return;
    }

    if (MODE === "encoding") {
      var E = { steps: [] };
      document.documentElement.setAttribute("data-enc", "entered");
      function activeTitle() {
        var a = tabEls().filter(function (el) { return el.classList.contains("active"); })[0];
        return a ? ((a.querySelector(".tab-label") || {}).textContent || "") : "";
      }
      // 初始 3 标签；切到纯文本「乙.txt」（第 2 个），记下默认打开用的编码
      clickTab(1); await wait(450);
      document.documentElement.setAttribute("data-enc", "afterClick1");
      E.beforeEnc = {
        sourceValue: $("source-view").value,
        encoding: ($("encoding-select") || {}).value,
        openCalls: (window.__OPEN_ENCS__ || []).length
      };
      // 切编码到 gbk → 触发 change → 应用用 gbk 重新 open_file 并覆盖内容
      $("encoding-select").value = "gbk";
      $("encoding-select").dispatchEvent(new Event("change", { bubbles: true }));
      document.documentElement.setAttribute("data-enc", "dispatched-gbk");
      await wait(700);
      document.documentElement.setAttribute("data-enc", "afterWait700");
      E.afterGbk = {
        sourceValue: $("source-view").value,
        encoding: ($("encoding-select") || {}).value,
        openCalls: (window.__OPEN_ENCS__ || []).length,
        lastEnc: (window.__OPEN_ENCS__ || []).slice(-1)[0],
        tabCount: tabEls().length,
        activeTitle: activeTitle(),
        scrollTop: $("source-view").scrollTop,
        savedEncoding: (function () { var v = []; window.__CONFIGS__.forEach(function (c) { try { var o = JSON.parse(c); if ("defaultEncoding" in o) v = o.defaultEncoding; } catch (e) {} }); return v; })()
      };
      // 制造未保存修改后切编码 → 应弹确认
      $("source-view").value += "\\n未保存改动";
      $("source-view").dispatchEvent(new InputEvent("input", { bubbles: true }));
      await wait(120);
      $("encoding-select").value = "utf-8";
      $("encoding-select").dispatchEvent(new Event("change", { bubbles: true }));
      await wait(200);
      E.dirtyPrompt = modalOpen($("tab-close-dialog"));
      // 选「取消」→ 内容应保留未保存改动、下拉回退到文件原编码(gbk)
      $("tab-close-cancel").click(); await wait(200);
      E.afterCancel = {
        hasLocalEdit: /未保存改动/.test($("source-view").value),
        encoding: ($("encoding-select") || {}).value
      };

      E.assert = {
        layoutOk: R.layoutOk,
        initialTextLoaded: /乙第一行/.test(E.beforeEnc.sourceValue),
        gbkReloaded: /GBK解码结果/.test(E.afterGbk.sourceValue),
        gbkPassedToOpen: E.afterGbk.lastEnc && E.afterGbk.lastEnc.encoding === "gbk" && /乙\.txt/.test(E.afterGbk.lastEnc.path),
        openCallIncremented: E.afterGbk.openCalls === E.beforeEnc.openCalls + 1,
        sameTabKept: E.afterGbk.tabCount === 3 && /乙/.test(E.afterGbk.activeTitle || ""),
        stillTextMode: $("editor-wrap").classList.contains("source"),
        encodingEchoed: E.afterGbk.encoding === "gbk",
        defaultSaved: E.afterGbk.savedEncoding === "gbk",
        dirtyPromptShown: E.dirtyPrompt,
        cancelKeepsEdit: E.afterCancel.hasLocalEdit === true,
        cancelRevertsDropdown: E.afterCancel.encoding === "gbk",
        noJsErrors: (window.__PAGE_ERRORS__ || []).length === 0
      };
      document.documentElement.setAttribute("data-diag", JSON.stringify(E));
      return;
    }

    if (MODE === "saveasenc") {
      var S = {};
      document.documentElement.setAttribute("data-sa", "entered");
      // 用纯文本「乙.txt」（GBK）做转码目标：内容已是内存文本，不应被重读覆盖
      clickTab(1); await wait(450);
      function saBtn() { return document.querySelector('#toolbar [data-action="saveas"]'); }
      function ddItems() {
        return Array.prototype.slice.call(document.querySelectorAll(".tb-dropdown [data-saveas-mode]")).map(function (b) { return b.dataset.saveasMode; });
      }
      S.before = {
        source: $("source-view").value,
        encoding: $("encoding-select").value,
        saves: window.__SAVES__.length,
        opens: (window.__OPEN_ENCS__ || []).length,
        tabs: document.querySelectorAll("#tab-list .tab").length,
        saveDialogs: window.__SAVE_DIALOGS__ || 0
      };

      // === 路径 A：箭头 → 下拉仅一项「更改编码另存」（编码窗必须在路径框之前）===
      S.btnHasCaret = !!(saBtn() && saBtn().querySelector(".tb-caret"));
      var caret = saBtn() && saBtn().querySelector(".tb-caret");
      if (caret) caret.click();
      await wait(180);
      S.dropdown = {
        shown: ddItems().length > 0,
        modes: ddItems(),
        attachedToBody: (function () { var d = document.querySelector(".tb-dropdown"); return !!(d && d.parentElement === document.body); })()
      };
      var pickItem = document.querySelector('.tb-dropdown [data-saveas-mode="pick"]');
      if (pickItem) pickItem.click();
      await wait(250);
      // 编码窗已开、路径框还没弹 —— 这是「弹窗提前」的核心证据
      S.beforeConfirm = {
        encDialogShown: modalOpen($("saveas-encoding-dialog")),
        pathDialogs: window.__SAVE_DIALOGS__ || 0,
        defaults: { enc: $("saveas-encoding").value, bom: $("saveas-bom").checked }
      };
      $("saveas-encoding").value = "gbk";
      $("saveas-encoding").dispatchEvent(new Event("change", { bubbles: true }));
      S.bomDisabledForGbk = $("saveas-bom").disabled && !$("saveas-bom").checked;
      $("saveas-encoding").value = "utf-16be";
      $("saveas-encoding").dispatchEvent(new Event("change", { bubbles: true }));
      $("saveas-bom").checked = true;
      $("saveas-enc-confirm").click();
      await wait(650);
      S.afterPick = {
        saves: window.__SAVES__.length,
        last: window.__SAVES__.slice(-1)[0] || {},
        pathDialogs: window.__SAVE_DIALOGS__ || 0,
        encoding: $("encoding-select").value,
        source: $("source-view").value,
        opens: (window.__OPEN_ENCS__ || []).length,
        lastOpen: ((window.__OPEN_ENCS__ || []).slice(-1)[0] || {}).path || "",
        tabs: Array.prototype.map.call(document.querySelectorAll("#tab-list .tab-label"), function (x) { return x.textContent; }),
        filePath: ($("file-path") || {}).textContent,
        dialogHidden: !modalOpen($("saveas-encoding-dialog"))
      };

      // === 路径 B：主按钮 → 按默认编码另存（不弹编码窗，直接路径框）===
      var b2 = saBtn();
      if (b2) b2.click();
      await wait(450);
      S.afterDefault = {
        encDialogShown: modalOpen($("saveas-encoding-dialog")),
        saves: window.__SAVES__.length,
        last: window.__SAVES__.slice(-1)[0] || {},
        pathDialogs: window.__SAVE_DIALOGS__ || 0
      };

      // === 路径 C：箭头 → 更改编码另存 → 取消编码窗 → 不弹路径框、不写盘 ===
      var caret3 = saBtn() && saBtn().querySelector(".tb-caret");
      if (caret3) caret3.click();
      await wait(180);
      var pickItem3 = document.querySelector('.tb-dropdown [data-saveas-mode="pick"]');
      if (pickItem3) pickItem3.click();
      await wait(220);
      S.cancelShown = modalOpen($("saveas-encoding-dialog"));
      $("saveas-enc-cancel").click();
      await wait(200);
      S.afterCancel = {
        pathDialogs: window.__SAVE_DIALOGS__ || 0,
        saves: window.__SAVES__.length,
        encoding: $("encoding-select").value,
        dialogHidden: !modalOpen($("saveas-encoding-dialog"))
      };

      S.assert = {
        layoutOk: R.layoutOk,
        caretShown: S.btnHasCaret === true,
        dropdownOnlyPickEncoding: S.dropdown.shown && S.dropdown.modes.length === 1 &&
          S.dropdown.modes[0] === "pick",
        dropdownOnBody: S.dropdown.attachedToBody === true,
        encDialogBeforePath: S.beforeConfirm.encDialogShown === true &&
          S.beforeConfirm.pathDialogs === S.before.saveDialogs,
        defaultsFromCurrent: S.beforeConfirm.defaults.enc === "gbk" && S.beforeConfirm.defaults.bom === false,
        gbkDisablesBom: S.bomDisabledForGbk === true,
        wroteNewFile: S.afterPick.saves === S.before.saves + 1 &&
          /转码目标\.txt/.test(S.afterPick.last.path || ""),
        pathDialogAfterConfirm: S.afterPick.pathDialogs === S.before.saveDialogs + 1,
        saveFiltersAllFiles: (function () {
          var fs = ((window.__SAVE_OPTS__ || [])[0] || {}).filters || [];
          return fs.some(function (f) { return f.name === "所有文件" && f.extensions.join(",") === "*"; });
        })(),
        saveCurrentFormatFirst: (((window.__SAVE_OPTS__ || [])[0] || {}).filters || [])[0].name === "纯文本",
        saveDefaultPathIsCurrent: ((window.__SAVE_OPTS__ || [])[0] || {}).defaultPath === "D:/文档/乙.txt",
        saveDefaultPathFollowsTab: ((window.__SAVE_OPTS__ || [])[1] || {}).defaultPath === "D:/文档/转码目标.txt",
        encodingApplied: S.afterPick.last.encoding === "utf-16be",
        bomApplied: S.afterPick.last.bom === "utf-16be",
        contentFromMemory: /乙第一行/.test(S.afterPick.last.content || ""),
        originalUntouched: (window.__SAVES__ || []).every(function (v) { return !/乙\.txt/.test(v.path || ""); }),
        // 另存副本：新文件在新标签打开，原标签（乙.txt）保留不动
        copyOpenedInNewTab: S.afterPick.tabs.length === S.before.tabs + 1 &&
          S.afterPick.tabs.indexOf("转码目标.txt") >= 0 &&
          S.afterPick.tabs.indexOf("乙.txt") >= 0 &&
          /转码目标\.txt/.test(S.afterPick.filePath || ""),
        rereadNewPathOnly: S.afterPick.opens === S.before.opens + 1 &&
          /转码目标\.txt/.test(S.afterPick.lastOpen || ""),
        contentNotOverwritten: /乙第一行/.test(S.afterPick.source || ""),
        dropdownSynced: S.afterPick.encoding === "utf-16be",
        dialogClosed: S.afterPick.dialogHidden === true,
        defaultNoEncDialog: S.afterDefault.encDialogShown === false,
        defaultWroteNewFile: S.afterDefault.saves === S.afterPick.saves + 1 &&
          /默认另存\.txt/.test(S.afterDefault.last.path || ""),
        defaultKeepsEncoding: S.afterDefault.last.encoding === "utf-16be" &&
          S.afterDefault.last.bom === "utf-16be",
        defaultPathDialog: S.afterDefault.pathDialogs === S.afterPick.pathDialogs + 1,
        cancelShows: S.cancelShown === true,
        cancelNoPathDialog: S.afterCancel.pathDialogs === S.afterDefault.pathDialogs,
        cancelDoesNotWrite: S.afterCancel.saves === S.afterDefault.saves,
        cancelKeepsEncoding: S.afterCancel.encoding === "utf-16be",
        noJsErrors: (window.__PAGE_ERRORS__ || []).length === 0
      };
      document.documentElement.setAttribute("data-diag", JSON.stringify(S));
      return;
    }

    // 未保存副本自动恢复：启动时把 manifest 里的副本内容灌回原文件标签
    if (MODE === "backuprestore") {
      var B = { checks: {}, detail: {} };
      var ed = $("editor");
      B.detail.html = ed ? ed.innerHTML : null;
      B.detail.status = ($("toast") || {}).textContent;
      B.detail.filePath = ($("file-path") || {}).textContent;
      var dot = document.querySelector("#tab-list .tab.active .tab-dot");
      B.detail.dirtyDot = dot ? dot.className : null;
      B.checks.restoredContent = /上次未保存的恢复内容/.test(B.detail.html || "");
      B.checks.originalPathKept = /甲\\.md/.test(B.detail.filePath || "");
      B.checks.markedDirty = !!dot && !dot.classList.contains("hidden");
      B.checks.statusMentionsRestore = /已自动恢复/.test(B.detail.status || "");
      B.checks.noJsErrors = (window.__PAGE_ERRORS__ || []).length === 0;
      document.documentElement.setAttribute("data-diag", JSON.stringify(B));
      return;
    }

    // 渲染侧行号逐列表项标号 + GFM 任务清单勾选框（可点、往返保真、工具栏可加）
    if (MODE === "tasklist") {
      var T = { checks: {}, detail: {} };
      await wait(900);
      var tg = $("editor-gutter"), ted = $("editor");
      T.checks.gutterVisible = tg.classList.contains("visible");
      var tnums = Array.prototype.map.call(tg.querySelectorAll(".editor-gutter-line"),
        function (n) { return n.textContent; });
      T.detail.numbers = tnums;
      // 期望：标题 1 / 有序列表 3-5 / 段落 7 / 标题 9 / 有序列表 11-12 / 任务清单 14,16,18
      T.detail.editorHtml = ted.innerHTML.slice(0, 400);
      T.detail.changedChips = Array.prototype.map.call(tg.querySelectorAll(".editor-gutter-line"),
        function (n) { return n.textContent + (n.classList.contains("changed") ? "*" : ""); });
      T.checks.lineNumbersPerListItem = tnums.join(",") === "1,3,4,5,7,9,11,12,14,16,18";
      // 刚打开、什么都没改：不许有一行被误标成"已改动"
      T.checks.noSpuriousChanged = T.detail.changedChips.every(function (x) { return x.indexOf("*") < 0; });
      var chips = ted.querySelectorAll(".md-task");
      T.detail.taskChips = chips.length;
      T.checks.taskRendered = chips.length === 3;
      T.checks.taskInitState = chips.length === 3 && chips[0].getAttribute("data-md-task") === "0"
        && chips[1].getAttribute("data-md-task") === "1";
      T.checks.taskNoNativeInput = ted.querySelectorAll('input[type="checkbox"]').length === 0;
      // 点第一个勾选框 → 勾上并标未保存
      chips[0].click();
      await wait(150);
      T.detail.afterClick = chips[0] ? chips[0].getAttribute("data-md-task") : null;
      T.checks.clickToggles = !!chips[0] && chips[0].getAttribute("data-md-task") === "1"
        && chips[0].classList.contains("checked");
      T.checks.clickMarksDirty = /未保存/.test(($("file-state") || {}).textContent || "");
      // 保存 → 写回的 .md 仍是 GFM 任务清单
      var svBefore = window.__SAVES__.length;
      document.querySelector('#toolbar [data-action="save"]').click();
      await wait(600);
      var written = (window.__SAVES__[svBefore] || {}).content || "";
      T.detail.savedMd = written;
      // 模板字面量会吃掉 \[ 的反斜杠，这里一律用 indexOf 比对，避免正则变成字符类
      T.checks.saveKeepsChecked = written.indexOf("[x] 未完成任务") >= 0;
      T.checks.saveKeepsUnchecked = written.indexOf("[ ] 第三项") >= 0;
      T.checks.saveKeepsListText = /是否支持加入类 todo list 的勾选框/.test(written);
      T.checks.saveNoZeroWidthLeak = written.indexOf(String.fromCharCode(0x200b)) < 0;
      // 工具栏「任务清单」：普通列表项 → 任务项
      var secondOl = ted.querySelectorAll("ol")[1];
      var firstLi = secondOl ? secondOl.querySelector("li") : null;
      if (firstLi) {
        var rr = document.createRange();
        rr.selectNodeContents(firstLi);
        rr.collapse(true);
        var s2 = window.getSelection();
        s2.removeAllRanges(); s2.addRange(rr);
      }
      var beforeCount = ted.querySelectorAll(".md-task").length;
      var taskBtn = document.querySelector('#toolbar [data-action="task"]');
      T.detail.taskBtn = !!taskBtn;
      if (taskBtn) taskBtn.click();
      await wait(250);
      T.detail.afterToolbar = ted.querySelectorAll(".md-task").length;
      T.checks.toolbarAddsTask = !!taskBtn && ted.querySelectorAll(".md-task").length === beforeCount + 1;
      T.detail.errors = window.__PAGE_ERRORS__ || [];
      T.checks.noJsErrors = (window.__PAGE_ERRORS__ || []).length === 0;
      document.documentElement.setAttribute("data-diag", JSON.stringify(T));
      return;
    }

    // 本次 8 条改动综合场景：行号 / 列选 / zoom / 弹窗顺序 / 圆角容器 / 心形图标
    // Markdown 渲染侧行号：块首显示源文件起始行号（不是块序号），改动块标黄，滚动/模式切换跟随
    if (MODE === "mdgutter") {
      var M = { checks: {}, detail: {} };
      await wait(500);
      clickTab(0);        // 会话恢复默认激活最后一个标签（丙.html），先切到甲.md
      await wait(500);
      var g = $("editor-gutter"), ed = $("editor");
      M.checks.visible = g.classList.contains("visible") && getComputedStyle(g).display !== "none";
      var blocks = Array.prototype.filter.call(ed.children, function (n) { return n.nodeType === 1; });
      var lines = g.querySelectorAll(".editor-gutter-line");
      M.detail.blocks = blocks.length;
      M.detail.lines = lines.length;
      M.detail.gClass = g.className;
      M.detail.editorHtml = ed.innerHTML.slice(0, 200);
      M.detail.tabs = Array.prototype.map.call(document.querySelectorAll("#tab-list .tab"), function (t) { return t.textContent; });
      M.checks.countMatches = lines.length === blocks.length;
      // 甲.md 为「# 甲文档 / 空行 / 第一段」，第二块应标源行号 3，而不是块序号 2
      M.detail.numbers = Array.prototype.map.call(lines, function (n) { return n.textContent; });
      M.checks.sourceLineNumbers = M.detail.numbers[0] === "1" && M.detail.numbers[1] === "3";
      // 行号条目与对应块顶部严格对齐
      var wrapRect = $("editor-wrap").getBoundingClientRect();
      var maxErr = 0;
      for (var i = 0; i < Math.min(lines.length, blocks.length); i++) {
        var err = Math.abs(parseFloat(lines[i].style.top)
          - (blocks[i].getBoundingClientRect().top - wrapRect.top));
        if (err > maxErr) maxErr = err;
      }
      M.detail.maxErr = maxErr;
      M.checks.aligned = maxErr <= 3;
      // 行号栏必须在白卡片（画布）左侧的留白区，不压正文；窄窗口才允许退回卡片内边距
      var gRect = g.getBoundingClientRect();
      var edRect = ed.getBoundingClientRect();
      var wrRect = $("editor-wrap").getBoundingClientRect();
      M.detail.gutterBox = { left: Math.round(gRect.left), right: Math.round(gRect.right),
        editorLeft: Math.round(edRect.left), wrapLeft: Math.round(wrRect.left) };
      M.checks.placedInsideCanvas = gRect.left >= edRect.left - 1 && gRect.right <= edRect.left + 40;  // 用户定版：行号在白画布内边距里
      M.checks.noTextOverlap = gRect.right <= edRect.left + 40;  // 绝不越过正文起点
      M.detail.wrapPadLeft = getComputedStyle($("editor-wrap")).paddingLeft;
      M.checks.canvasNotShifted = M.detail.wrapPadLeft === "24px";  // 画布不右移、不吃宽度
      M.checks.insideWrap = gRect.left >= wrRect.left - 1;
      // 编辑后对应块标黄
      ed.lastElementChild.textContent += "（改）";
      ed.dispatchEvent(new InputEvent("input", { bubbles: true }));
      await wait(350);
      M.detail.changedLines = g.querySelectorAll(".editor-gutter-line.changed").length;
      M.checks.changedMarked = M.detail.changedLines > 0;
      // 借鉴 Lexical：稳定块 ID + 事务批量提交；data-* 不得进入保存的 .md
      var ids = Array.prototype.map.call(blocks, function (n) { return n.getAttribute("data-mojian-block-id"); });
      var mdProbe = new window.TurndownService().turndown(ed.innerHTML);
      var tx0 = JSON.parse(JSON.stringify(window.__MOJIAN_GUTTER_TX__ || {}));
      M.detail.blockStore = { ids: ids, tx: { batches: tx0.batches, ops: tx0.ops, reused: tx0.reused, ids: tx0.ids },
        mdHasDataAttr: /data-mojian-block-id/.test(mdProbe) };
      M.checks.blockIdsAssigned = ids.length > 0 && ids.every(Boolean) && new Set(ids).size === ids.length;
      M.checks.mdClean = !M.detail.blockStore.mdHasDataAttr;
      M.checks.gutterTxBatched = tx0.batches > 0 && tx0.ops > 0 && tx0.ids === ids.length;
      var chipsBefore = Array.prototype.slice.call(g.querySelectorAll(".editor-gutter-line"));
      var idsBefore = ids.join(",");
      // 渲染画布与源码画布同款「无边框无圆角无阴影」
      var edCS = getComputedStyle(ed);
      M.detail.renderChrome = { radius: edCS.borderRadius, border: edCS.borderTopWidth, shadow: edCS.boxShadow };
      M.checks.renderNoCardChrome = edCS.borderRadius === "0px" && edCS.borderTopWidth === "0px"
        && edCS.boxShadow === "none";
      // 画布占满：白底挂在 .editor-wrap（铺满可视区含 padding），.editor 背景透明、正文列同样铺满
      var wrapCS = getComputedStyle($("editor-wrap"));
      M.detail.canvasFill = { wrapBg: wrapCS.backgroundColor, editorBg: edCS.backgroundColor,
        editorMaxWidth: edCS.maxWidth, editorWidth: Math.round(edRect.width) };
      M.checks.canvasFilled = wrapCS.backgroundColor === "rgb(255, 255, 255)"
        && (edCS.backgroundColor === "rgba(0, 0, 0, 0)" || edCS.backgroundColor === "transparent")
        && edCS.maxWidth === "none" && edRect.width > 1000;

      // 分栏切换：行号层是 .editor-wrap 的 absolute 子项，切换布局后必须重算 left。
      // 测两种错位：进分栏沿用单栏 left → 落进白画布；出分栏沿用分栏 left → 贴主窗口左侧。
      function gutterSnap() {
        var gr = g.getBoundingClientRect(), er = ed.getBoundingClientRect(),
            wr = $("editor-wrap").getBoundingClientRect();
        var nums = g.querySelectorAll(".editor-gutter-line");
        var nr = nums.length ? Math.max.apply(null, Array.prototype.map.call(nums, function (n) {
          return n.getBoundingClientRect().right;
        })) : -1;
        return { gLeft: Math.round(gr.left), gRight: Math.round(gr.right),
          numRight: Math.round(nr), edLeft: Math.round(er.left), wrLeft: Math.round(wr.left) };
      }
      function nearCanvas(s) { return s.numRight > s.edLeft - 1 && s.numRight <= s.edLeft + 40 && s.numRight - s.edLeft <= 32; }
      var splitBtn = document.querySelector('#toolbar [data-action="split"]');
      splitBtn.click(); await wait(250);
      // 刚打开就切分栏：源码侧行号必须立刻按当前文档补齐，不能只有 1 行
      var sg = $("line-gutter").querySelectorAll(".gutter-line");
      M.detail.splitSourceGutter = { lines: sg.length,
        valueLines: $("source-view").value.split("\\n").length };
      M.checks.splitSourceGutterComplete = sg.length === M.detail.splitSourceGutter.valueLines;
      ed.dispatchEvent(new Event("scroll")); await wait(120);   // 模拟分栏内滚动
      M.detail.split = gutterSnap();
      M.checks.splitVisible = g.classList.contains("visible");
      M.checks.splitNearCanvas = nearCanvas(M.detail.split);
      var chipsAfter = Array.prototype.slice.call(g.querySelectorAll(".editor-gutter-line"));
      var tx1 = window.__MOJIAN_GUTTER_TX__ || {};
      M.detail.txAfterScroll = { batches: tx1.batches, ops: tx1.ops, reused: tx1.reused };
      M.checks.nodesReusedOnScroll = chipsBefore.length > 0 && chipsBefore.length === chipsAfter.length
        && chipsBefore.every(function (n, i) { return chipsAfter[i] === n; });
      M.checks.idsStableOnScroll = idsBefore === Array.prototype.map.call(blocks, function (n) {
        return n.getAttribute("data-mojian-block-id");
      }).join(",");
      M.checks.txReusedNodes = tx1.reused > tx0.reused;
      // 分栏两侧行号统一 token：字号 / 行高 / 栏宽 / 改动标记样式
      var lg = $("line-gutter"), gcs = getComputedStyle(g), lcs = getComputedStyle(lg);
      M.detail.splitTokens = {
        rend: { font: gcs.fontSize, lh: gcs.lineHeight, w: gcs.width },
        src: { font: lcs.fontSize, lh: lcs.lineHeight, w: lcs.width }
      };
      M.checks.splitFontSame = gcs.fontSize === lcs.fontSize;
      M.checks.splitLineHeightSame = gcs.lineHeight === lcs.lineHeight;
      M.checks.splitWidthClose = Math.abs(parseFloat(gcs.width) - parseFloat(lcs.width)) <= 8;
      // 源码侧行号也必须在白画布外（与渲染侧一致），且文字起点不跳位
      var sLines = lg.querySelectorAll(".gutter-line");
      var sRight = sLines.length ? Math.max.apply(null, Array.prototype.map.call(sLines, function (n) {
        return n.getBoundingClientRect().right;
      })) : -1;
      var sCanvas = $("cm6-host") || $("source-view");
      var sCanvasLeft = sCanvas.getBoundingClientRect().left;
      var sWrapLeft = $("source-view-wrap").getBoundingClientRect().left;
      var sPad = parseFloat(getComputedStyle($("source-view")).paddingLeft) || 0;
      M.detail.srcGutter = { numRight: Math.round(sRight), canvasLeft: Math.round(sCanvasLeft),
        wrapLeft: Math.round(sWrapLeft), padLeft: sPad };
      M.checks.srcGutterInsideCanvas = sRight > 0 && sRight > sCanvasLeft && sRight <= sCanvasLeft + 40;
      M.checks.srcTextNotMoved = Math.abs((sCanvasLeft - sWrapLeft) + sPad - 32) <= 2;
      function changedStyle(cls, parent) {
        var d = document.createElement("div");
        d.className = cls; parent.appendChild(d);
        var cs = getComputedStyle(d);
        var r = { bg: cs.backgroundColor, color: cs.color, radius: cs.borderTopLeftRadius };
        d.remove(); return r;
      }
      M.detail.changedTokens = {
        rend: changedStyle("editor-gutter-line changed", g),
        src: changedStyle("gutter-line changed", lg)
      };
      M.checks.changedStyleSame =
        M.detail.changedTokens.rend.bg === M.detail.changedTokens.src.bg &&
        M.detail.changedTokens.rend.color === M.detail.changedTokens.src.color &&
        M.detail.changedTokens.rend.radius === M.detail.changedTokens.src.radius;
      splitBtn.click(); await wait(250);
      M.detail.exitSplit = gutterSnap();
      M.checks.exitSplitNearCanvas = nearCanvas(M.detail.exitSplit);
      // 仅宽窗口画布居中时才有意义：窄窗口画布本就贴左，不能拿离窗口左缘的距离判定
      M.checks.exitSplitNotAtWindowLeft =
        (M.detail.exitSplit.edLeft - M.detail.exitSplit.wrLeft < 120) ||
        M.detail.exitSplit.numRight > M.detail.exitSplit.wrLeft + 100;
      // 大纲开合同样会挤动画布左缘，行号层必须跟着重算
      var outlineBtn = document.querySelector('#toolbar [data-action="outline"]');
      outlineBtn.click(); await wait(180);
      M.detail.outlineOpen = gutterSnap();
      M.checks.outlineNearCanvas = nearCanvas(M.detail.outlineOpen);
      outlineBtn.click(); await wait(180);
      M.detail.outlineClose = gutterSnap();
      M.checks.outlineCloseNearCanvas = nearCanvas(M.detail.outlineClose);

      // 切到纯文本标签后隐藏
      clickTab(1); await wait(400);
      M.checks.hiddenOnText = !g.classList.contains("visible");
      M.checks.noJsErrors = (window.__PAGE_ERRORS__ || []).length === 0;
      document.documentElement.setAttribute("data-diag", JSON.stringify(M));
      return;
    }

    if (MODE === "features") {
      var F = { checks: {}, detail: {} };
      var acts = $("new-dialog").querySelector(".modal-actions").querySelectorAll("button");
      F.checks.mdLast = acts[acts.length - 1].id === "new-md";
      F.checks.scrollWrap = !!$("toolbar-settings").querySelector(".tb-scroll-body");
      var heart = $("tab-fav").querySelector("svg path");
      F.checks.heartIcon = !!heart && /M12 21s/.test(heart.getAttribute("d") || "");

      // 切到纯文本标签，验证行号栏与修改行标记
      clickTab(1); await wait(500);
      var sv = $("source-view"), g = $("line-gutter");
      await wait(120);
      F.detail.lineCount = g.querySelectorAll(".gutter-line").length;
      F.detail.sourceLines = sv.value.split("\\n").length;
      F.checks.lineNumbers = F.detail.lineCount === F.detail.sourceLines;
      F.checks.gutterVisible = getComputedStyle(g).display !== "none";
      sv.value += "新增行\\n";
      sv.dispatchEvent(new Event("input", { bubbles: true }));
      await wait(150);
      F.detail.changed = g.querySelectorAll(".gutter-line.changed").length;
      F.checks.changedMarked = F.detail.changed > 0;

      // 软换行：一个逻辑行折成多视觉行时，行号条目必须按视觉行数撑高。
      // 用整段文本镜像测出的内容高度作为独立参照（实现是逐行测，两者算法不同）。
      var longLine = Array(260).join("a");
      sv.value = longLine + "\\n尾行";
      sv.dispatchEvent(new Event("input", { bubbles: true }));
      await wait(220);
      var cs2 = getComputedStyle(sv);
      var lh2 = parseFloat(cs2.lineHeight) || 22;
      var gTotal = 0;
      g.querySelectorAll(".gutter-line").forEach(function (el) { gTotal += el.getBoundingClientRect().height; });
      var mirror = document.createElement("div");
      ["boxSizing", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft",
       "borderTopWidth", "borderRightWidth", "borderBottomWidth", "borderLeftWidth",
       "fontFamily", "fontSize", "fontWeight", "fontStyle", "letterSpacing",
       "lineHeight", "textTransform", "wordSpacing", "textIndent", "tabSize"]
        .forEach(function (p) { mirror.style[p] = cs2[p]; });
      mirror.style.position = "absolute";
      mirror.style.visibility = "hidden";
      mirror.style.left = "-99999px";
      mirror.style.whiteSpace = "pre-wrap";
      mirror.style.overflowWrap = "break-word";
      mirror.style.wordBreak = "break-word";
      mirror.style.height = "auto";
      mirror.style.width = sv.clientWidth + "px";
      mirror.style.borderWidth = "0";
      mirror.textContent = sv.value;
      document.body.appendChild(mirror);
      var tTotal = mirror.getBoundingClientRect().height
        - (parseFloat(cs2.paddingTop) || 0) - (parseFloat(cs2.paddingBottom) || 0);
      mirror.remove();
      F.detail.wrapHeights = [gTotal, tTotal, lh2];
      F.checks.wrapGutterExpanded = g.querySelector(".gutter-line").getBoundingClientRect().height > lh2 * 1.5;
      F.checks.wrapGutterAligned = Math.abs(gTotal - tTotal) <= lh2 + 2;

      // zoom 只改字号，不改画布宽度
      var edEl = $("editor");
      var fs0 = getComputedStyle(edEl).fontSize, mw0 = getComputedStyle(edEl).maxWidth;
      var zo = $("toolbar").querySelector('[data-action="zoom-out"]');
      if (zo) zo.click();
      await wait(80);
      F.detail.zoom = [fs0, getComputedStyle(edEl).fontSize, mw0, getComputedStyle(edEl).maxWidth];
      F.checks.fontSizeChanged = F.detail.zoom[0] !== F.detail.zoom[1];
      F.checks.layoutUnchanged = F.detail.zoom[2] === F.detail.zoom[3];

      // Alt+Shift 拖矩形选区 → overlay → Backspace 逐行删除
      // 用 ASCII 文本测：列宽映射按等宽字体计算，中文全角会让坐标断言失真
      sv.value = "alpha beta\\ngamma delta\\nepsilon zeta\\n";
      sv.dispatchEvent(new Event("input", { bubbles: true }));
      await wait(80);
      var r = sv.getBoundingClientRect();
      var x = r.left + 72, y = r.top + 28;
      sv.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0,
        altKey: true, shiftKey: true, clientX: x, clientY: y }));
      document.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: x + 40, clientY: y + 25 }));
      await wait(60);
      F.detail.rects = $("col-select-overlay").querySelectorAll(".col-select-rect").length;
      F.checks.overlayShown = F.detail.rects > 0 && $("col-select-overlay").style.display === "block";
      document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
      var before = sv.value;
      sv.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", bubbles: true, cancelable: true }));
      await wait(80);
      F.checks.colDeleteWorks = sv.value !== before;

      // Ctrl+Shift 拖：Windows 上 Alt+Shift 会被输入法切换截获，必须有等效触发
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      sv.value = "alpha beta\\ngamma delta\\nepsilon zeta\\n";
      sv.dispatchEvent(new Event("input", { bubbles: true }));
      await wait(80);
      sv.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0,
        ctrlKey: true, shiftKey: true, clientX: x, clientY: y }));
      document.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: x + 40, clientY: y + 25 }));
      await wait(60);
      F.checks.ctrlShiftDrag = $("col-select-overlay").querySelectorAll(".col-select-rect").length > 0;
      document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));

      // 显式「列选」按钮：开启后无需修饰键，直接拖；Esc 退出
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      $("col-mode-btn").click();
      F.checks.colModeOn = $("col-mode-btn").classList.contains("active");
      sv.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0,
        clientX: x, clientY: y }));
      document.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: x + 40, clientY: y + 25 }));
      await wait(60);
      F.checks.buttonDrag = $("col-select-overlay").querySelectorAll(".col-select-rect").length > 0;
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      F.checks.colModeOff = !$("col-mode-btn").classList.contains("active")
        && $("col-select-overlay").style.display !== "block";

      F.checks.noJsErrors = (window.__PAGE_ERRORS__ || []).length === 0;
      document.documentElement.setAttribute("data-diag", JSON.stringify(F));
      return;
    }

    // 行号专项：源码行号首次加载是否完整、渲染侧源行号映射是否跳块
    // CM6 全接管场景：适配器是否生效、value/selection/wrap/readOnly 接口是否无感
    if (MODE === "cm6live") {
      var C = { checks: {}, detail: {} };
      await wait(600);
      clickTab(1);   // 切到纯文本标签，源码栏显示
      await wait(500);
      var sv = $("source-view"), view = window.__CM6_VIEW__;
      C.checks.active = !!window.__CM6_ACTIVE__ && !!view;
      C.checks.hostExists = !!$("cm6-host") && !!document.querySelector("#cm6-host .cm-editor");
      C.checks.colBtnVisible = getComputedStyle($("col-mode-btn")).display !== "none";
      C.detail.value0 = String(sv.value).slice(0, 20);
      C.checks.valueMatches = String(sv.value) === view.state.doc.toString();
      sv.value = "甲\\n乙\\n丙"; await wait(80);
      C.detail.value1 = sv.value;
      C.checks.setValueWorks = sv.value === "甲\\n乙\\n丙" && view.state.doc.toString() === sv.value;
      sv.setSelectionRange(1, 3);
      C.detail.sel = [sv.selectionStart, sv.selectionEnd];
      C.checks.selectionWorks = sv.selectionStart === 1 && sv.selectionEnd === 3;
      sv.wrap = "off"; await wait(60);
      C.checks.wrapOff = sv.wrap === "off" && !document.querySelector("#cm6-host .cm-lineWrapping");
      sv.wrap = "soft"; await wait(60);
      C.checks.wrapOn = sv.wrap === "soft" && !!document.querySelector("#cm6-host .cm-lineWrapping");
      sv.readOnly = true; await wait(60);
      C.detail.roFacet = view.state.facet(window.CM6.EditorState.readOnly);
      C.checks.readOnly = sv.readOnly === true && C.detail.roFacet === true;
      sv.readOnly = false;
      // 列选按钮：点击后 CM6 矩形选区进入「无修饰键直接拖」模式
      var colBtn = $("col-mode-btn");
      if (window.__MOJIAN_COL_MODE__) colBtn.click();
      var wrapBeforeCol = sv.wrap;
      colBtn.click(); await wait(60);
      C.checks.colBtnMode = window.__MOJIAN_COL_MODE__ === true && colBtn.classList.contains("active");
      C.detail.colWrap = { before: wrapBeforeCol, during: sv.wrap,
        btnActive: !!document.querySelector('#toolbar [data-action="softwrap"]').classList.contains("active") };
      C.checks.colModeTurnsWrapOff = wrapBeforeCol === "soft" && sv.wrap === "off" && !C.detail.colWrap.btnActive;
      // Ctrl+Shift+拖（Alt 在 Windows 常被截获）应产生多个选区
      sv.value = "甲乙丙丁戊己庚辛\\n子丑寅卯辰巳午未"; await wait(80);
      var ct = document.querySelector("#cm6-host .cm-content");
      var cr = ct.getBoundingClientRect();
      ct.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0,
        clientX: cr.left + 22, clientY: cr.top + 8, ctrlKey: true, shiftKey: true }));
      document.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, buttons: 1,
        clientX: cr.left + 82, clientY: cr.top + 30 }));
      document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, buttons: 0 }));
      C.detail.selRanges = view.state.selection.ranges.length;
      C.detail.colHits = window.__CM6_COL_HITS__ || 0;
      C.detail.rectMoves = window.__CM6_RECT_MOVES__ || 0;
      C.detail.rectDiag = window.__CM6_RECT_DIAG__ || null;
      C.checks.rectSelection = C.detail.selRanges > 1;
      if (window.__MOJIAN_COL_MODE__) colBtn.click();
      await wait(60);
      C.detail.colWrap.after = sv.wrap;
      C.checks.colModeRestoresWrap = sv.wrap === wrapBeforeCol
        && document.querySelector('#toolbar [data-action="softwrap"]').classList.contains("active");
      // 回归：4 个空格缩进 vs 1 个 Tab 缩进，跨行列选必须按「Tab 展开后的视觉列」对齐。
      // 旧实现把字符索引当列号，36 行会选中「移与基」而不是「基线转」。
      colBtn.click(); await wait(60);
      sv.value = "    铂耐药卵巢癌 入组完成 数据处理中Q3\\n\\t基线转移与基线疗评记录\\n\\t病灶类型与记录描述";
      await wait(80);
      var tabTxt = sv.value;
      function cellXY(ln, idx, isLeft) {
        var line = view.state.doc.line(ln);
        var co = view.coordsAtPos(line.from + idx);
        return { x: isLeft ? co.left + 1 : co.right - 1, y: (co.top + co.bottom) / 2 };
      }
      var p1 = cellXY(1, 4, true), p2 = cellXY(2, 4, true), p3 = cellXY(3, 1, true);
      p2.x -= 1; p2.y = p3.y;
      var ct2 = document.querySelector("#cm6-host .cm-content");
      ct2.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true,
        button: 0, clientX: p1.x, clientY: p1.y }));
      document.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, buttons: 1,
        clientX: p2.x, clientY: p2.y }));
      document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, buttons: 0 }));
      C.detail.tabIndentPicked = view.state.selection.ranges.map(function (r) { return tabTxt.slice(r.from, r.to); });
      C.checks.tabIndentColumnAligned = C.detail.tabIndentPicked.join("|") === "铂耐药|基线转|病灶类";
      if (window.__MOJIAN_COL_MODE__) colBtn.click();
      await wait(60);
      // 两空格硬换行：源码栏行尾两空格 + 换行，渲染页应产生 <br>
      clickTab(0); await wait(400);
      var ew = $("editor-wrap");
      if (!ew.classList.contains("split")) document.querySelector('#toolbar [data-action="split"]').click();
      await wait(500);
      var sv2 = $("source-view");
      sv2.value = "甲  \\n乙";
      sv2.dispatchEvent(new Event("input", { bubbles: true }));
      await wait(650);
      C.detail.mdHtml = $("editor").innerHTML.slice(0, 240);
      C.detail.mdText = $("editor").textContent;
      C.checks.hardBreakRendered = /<br/i.test(C.detail.mdHtml);
      // 防回归：CM6 自带折叠槽（灰竖条）不能出现在自研行号栏旁边；
      // 源码画布按「贴灰边、无边框无圆角」处理，不再是独立圆角卡片。
      C.checks.noCmGutter = !document.querySelector("#cm6-host .cm-gutters");
      var hostCS = getComputedStyle($("cm6-host"));
      C.detail.hostChrome = { radius: hostCS.borderRadius, border: hostCS.borderTopWidth, shadow: hostCS.boxShadow };
      C.checks.noCardChrome = hostCS.borderRadius === "0px" && hostCS.borderTopWidth === "0px"
        && hostCS.boxShadow === "none";
      // 两侧行号必须同款：都在白画布内边距里、24px 白底栏、琥珀标记占满栏宽。
      // 旧 .source-hl 叠加层曾以白底 + 左边框铺满 wrap，制造多余竖线和白卡片。
      var slg = $("line-gutter"), slcs = getComputedStyle(slg);
      var rlg = $("editor-gutter"), rlcs = getComputedStyle(rlg);
      var sn = slg.querySelector(".gutter-line.changed") || slg.querySelector(".gutter-line");
      var rn = rlg.querySelector(".editor-gutter-line.changed") || rlg.querySelector(".editor-gutter-line");
      var sncs = sn ? getComputedStyle(sn) : null, rncs = rn ? getComputedStyle(rn) : null;
      var hlcs = getComputedStyle($("source-hl"));
      C.detail.gutterStyle = {
        legacyHl: hlcs.display,
        sourceBg: slcs.backgroundColor, sourceFont: slcs.fontSize, sourceLh: slcs.lineHeight,
        renderFont: rlcs.fontSize, renderLh: rlcs.lineHeight,
        sourceChipW: sn ? Math.round(sn.getBoundingClientRect().width) : -1,
        gutterW: Math.round(slg.getBoundingClientRect().width),
        sourceChanged: sncs ? { color: sncs.color, bg: sncs.backgroundColor } : null,
        renderChanged: rncs ? { color: rncs.color, bg: rncs.backgroundColor } : null
      };
      C.checks.legacyHlHidden = hlcs.display === "none";
      C.checks.sourceGutterOnCanvas = slcs.backgroundColor === "rgb(255, 255, 255)";
      C.checks.chipFullWidth = !!sn && C.detail.gutterStyle.sourceChipW >= C.detail.gutterStyle.gutterW - 4;
      C.checks.gutterTypeSame = slcs.fontSize === rlcs.fontSize && slcs.lineHeight === rlcs.lineHeight;
      C.checks.changedStyleSame = !!sncs && !!rncs && sncs.color === rncs.color
        && sncs.backgroundColor === rncs.backgroundColor;
      C.checks.noJsErrors = (window.__PAGE_ERRORS__ || []).length === 0;
      document.documentElement.setAttribute("data-diag", JSON.stringify(C));
      return;
    }

    // 源码侧行号与 CM6 视觉行对齐：长行软换行后逐行核对
    if (MODE === "gutteralign") {
      var A = { checks: {}, detail: {} };
      await wait(500);
      clickTab(0); await wait(400);
      var ew = $("editor-wrap");
      if (!ew.classList.contains("split")) document.querySelector('#toolbar [data-action="split"]').click();
      await wait(400);
      var sv = $("source-view");
      var L1 = "倍满：1. 没有监测到临 床看板已经启动了吗？2. 自己本身的开机启动如何取消？";
      var L2 = "墨笺 2.重启后未保存的文档（在temp中还有副本时）为何没有打开？；2. 不保存关闭时副本保存的提示就不需要了；3. 显示主界面的画布大小是怎么决定的？感觉缩小的时候是不是不应该随之缩小？（或者有什么建议吗？）；4.新建文档弹窗把md类型放到最右侧；5. 设置弹窗因为有个垂直滚动条右侧的圆角矩形就变方形了，这个有";
      var L3 = "什么优化显示建议吗？；6. 收藏的橙色五角星改成蓝色心形的吧（顶部收藏按钮的图标也跟着变？）；7. 是否可以支持那种ALT+shift多行多列文字选择的机制？；8. 能否增加一个在画布左边标记行号的功能（并且对有修改的行做一个颜色的标识）";
      sv.value = [L1, L2, L3].join("\\n");
      sv.dispatchEvent(new Event("input", { bubbles: true }));
      await wait(650);
      var g = $("line-gutter");
      var gl = Array.prototype.slice.call(g.querySelectorAll(".gutter-line"));
      var cmLines = Array.prototype.slice.call(document.querySelectorAll("#cm6-host .cm-line"));
      var baseTop = $("cm6-host").getBoundingClientRect().top;
      A.detail.gutter = gl.map(function (n) {
        var r = n.getBoundingClientRect();
        return { num: n.textContent, top: Math.round(r.top - baseTop), h: Math.round(r.height) };
      });
      A.detail.cmLines = cmLines.map(function (n) {
        var r = n.getBoundingClientRect();
        return { top: Math.round(r.top - baseTop), h: Math.round(r.height) };
      });
      var svcs = getComputedStyle(sv);
      A.detail.sv = { clientWidth: sv.clientWidth, offsetWidth: sv.offsetWidth, display: svcs.display,
        font: svcs.fontFamily.slice(0, 30), size: svcs.fontSize, lh: svcs.lineHeight,
        padL: svcs.paddingLeft, padR: svcs.paddingRight, boxSizing: svcs.boxSizing };
      var ct = document.querySelector("#cm6-host .cm-content");
      var sc = document.querySelector("#cm6-host .cm-scroller"), scs = getComputedStyle(sc);
      A.detail.cm = { contentW: Math.round(ct.getBoundingClientRect().width),
        scrollerW: Math.round(sc.getBoundingClientRect().width), scPadL: scs.paddingLeft,
        scPadR: scs.paddingRight, boxSizing: scs.boxSizing };
      var errs = A.detail.gutter.map(function (x, i) {
        var c = A.detail.cmLines[i]; return c ? Math.abs(x.top - c.top) : 9999;
      });
      A.detail.errs = errs;
      A.checks.gutterAligned = errs.length === 3 && errs.every(function (e) { return e <= 3; });
      A.checks.heightsMatchCm = A.detail.gutter.length === A.detail.cmLines.length
        && A.detail.gutter.every(function (x, i) { return Math.abs(x.h - A.detail.cmLines[i].h) <= 2; });
      // 抗偏差：故意把 textarea 几何改窄（模拟镜像 div 宽度与 CM6 不一致），
      // 行号仍须跟随 CM6 的真实行高，不能回到「第 3 行掉到正文下方」。
      sv.style.width = "180px";
      sv.dispatchEvent(new Event("input", { bubbles: true }));
      await wait(200);
      var gl2 = Array.prototype.slice.call(g.querySelectorAll(".gutter-line"));
      var cm2 = Array.prototype.slice.call(document.querySelectorAll("#cm6-host .cm-line"));
      A.detail.afterDistort = {
        gutterH: gl2.map(function (n) { return Math.round(n.getBoundingClientRect().height); }),
        cmH: cm2.map(function (n) { return Math.round(n.getBoundingClientRect().height); })
      };
      A.checks.distortionProof = gl2.length === cm2.length
        && gl2.every(function (n, i) { return Math.abs(n.getBoundingClientRect().height - cm2[i].getBoundingClientRect().height) <= 2; });
      sv.style.width = "";
      document.documentElement.setAttribute("data-diag", JSON.stringify(A));
      return;
    }

    // JSONC：带注释的 JSON 不报错、原文保留、表格禁止改值（防整篇重排冲掉注释）
    // 工作目录侧栏：默认折叠、按钮展开、渲染、双击文件开新标签、双击目录下钻、让位收回
    if (MODE === "workdir") {
      var W = { checks: {}, detail: {} };
      await wait(700);
      var wsb = $("workdir-sidebar"), wtb = $("workdir-toggle");
      W.checks.defaultCollapsed = wsb.classList.contains("hidden")
        && !document.body.classList.contains("workdir-open");
      W.checks.btnEnabled = !wtb.disabled;
      wtb.click(); await wait(350);
      W.checks.expanded = !wsb.classList.contains("hidden")
        && document.body.classList.contains("workdir-open");
      W.checks.listedDir = (window.__LISTED_DIRS__ || []).indexOf("D:/文档") >= 0;
      var items = Array.prototype.slice.call(wsb.querySelectorAll(".workdir-item"));
      W.detail.items = items.map(function (b) { return b.dataset.name || b.textContent.trim(); });
      W.checks.rendered = items.length === 5;   // 子目录 + 甲.md + 乙.txt + 丙.html + 丁.pdf
      W.checks.dirFirst = items[0] && items[0].dataset.isDir === "1";
      W.checks.pathShown = String($("workdir-path").textContent).indexOf("D:/文档") >= 0;
      // 主容器让位：展开后 editor-wrap 有 margin-right，收起后归零
      var ew = $("editor-wrap");
      W.detail.openMargin = getComputedStyle(ew).marginRight;
      W.checks.mainYielded = parseFloat(W.detail.openMargin) >= 160;
      // 侧栏让位改变画布几何后，渲染侧行号仍贴画布左缘、不越界（联动 paintEditorGutter）
      var wg = $("editor-gutter"), nums = wg.querySelectorAll(".editor-gutter-line");
      W.detail.gutterVsEditor = nums.length ? {
        numRight: Math.round(Math.max.apply(null, Array.prototype.map.call(nums, function (n) {
          return n.getBoundingClientRect().right;
        }))),
        edLeft: Math.round($("editor").getBoundingClientRect().left)
      } : null;
      W.checks.gutterStillAligned = !nums.length || (W.detail.gutterVsEditor.numRight
        > W.detail.gutterVsEditor.edLeft - 1 && W.detail.gutterVsEditor.numRight <= W.detail.gutterVsEditor.edLeft + 40);
      // 双击一个未打开的文件（丁.pdf）→ 新标签用 PDF stub 打开
      var tabsBefore = tabEls().length;
      var pdfItem = items.filter(function (b) { return /丁\.pdf/.test(b.textContent); })[0];
      if (pdfItem) { pdfItem.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })); await wait(450); }
      W.detail.tabDelta = tabEls().length - tabsBefore;
      W.detail.newTabTitles = tabEls().map(function (el) { return (el.querySelector(".tab-label") || {}).textContent; });
      W.checks.dblclickOpensTab = W.detail.tabDelta === 1
        && W.detail.newTabTitles.some(function (t) { return /丁\.pdf/.test(t || ""); });
      // 单击目录 → 进入子目录（用户反馈：点文件夹没反应，原实现只绑了 dblclick）
      var dirItem = Array.prototype.slice.call(wsb.querySelectorAll(".workdir-item"))
        .filter(function (b) { return /子目录/.test(b.textContent); })[0];
      if (dirItem) { dirItem.click(); await wait(350); }
      W.detail.drilled = (window.__LISTED_DIRS__ || []).indexOf("D:/文档/子目录") >= 0;
      W.checks.clickDrills = W.detail.drilled === true;
      // 向上一级 → 必须回到 D:/文档（旧实现把当前目录自己算成父目录，点了原地不动）
      $("workdir-up").click(); await wait(350);
      W.detail.listedDirs = (window.__LISTED_DIRS__ || []).slice(-3);
      W.checks.upGoesParent = (window.__LISTED_DIRS__ || []).slice(-1)[0] === "D:/文档"
        && String($("workdir-path").textContent).indexOf("D:/文档") >= 0;
      // 关闭按钮 → 收起 + 让位归零
      $("workdir-close").click(); await wait(200);
      W.detail.closedMargin = getComputedStyle(ew).marginRight;
      W.checks.collapsedAgain = wsb.classList.contains("hidden")
        && !document.body.classList.contains("workdir-open")
        && parseFloat(W.detail.closedMargin || "0") === 0;
      document.documentElement.setAttribute("data-diag", JSON.stringify(W));
      // 仅截图用：?mode=workdir&shot=1 时重新展开侧栏，方便核对视觉（断言已写完，不影响结果）
      if (/[?&]shot=1/.test(location.search)) {
        clickTab(0); await wait(400);
        var stb = $("workdir-toggle"); if (stb && !stb.disabled) stb.click();
        await wait(300);
      }
      return;
    }

    // 比较两个文档：工具栏入口 + 并排差分 + 跳转 + 切换对象
    if (MODE === "compare") {
      var C = { checks: {}, detail: {} };
      await wait(700);
      var cmpBtn = document.querySelector('#toolbar [data-action="compare"]');
      C.checks.btnExists = !!cmpBtn;
      if (cmpBtn) { cmpBtn.click(); await wait(500); }
      var dlg = $("compare-dialog"), cbody = $("compare-body");
      C.checks.dialogOpen = modalOpen(dlg);
      function pickOpt(sel, needle) {
        if (!sel) return false;
        for (var i = 0; i < sel.options.length; i++) {
          if (sel.options[i].textContent.indexOf(needle) >= 0) { sel.value = sel.options[i].value; return true; }
        }
        return false;
      }
      var ls = $("compare-left"), rs = $("compare-right");
      // 固定对比对象，避免依赖「当前活动标签是哪一个」
      var okL = pickOpt(ls, "旧甲.txt"), okR = pickOpt(rs, "新甲.txt");
      if (okL) { ls.dispatchEvent(new Event("change", { bubbles: true })); await wait(250); }
      if (okR) { rs.dispatchEvent(new Event("change", { bubbles: true })); await wait(350); }
      var rows = cbody.querySelectorAll(".cmp-row");
      C.detail.explicit = { okL: okL, okR: okR, rows: rows.length, stat: $("compare-stat").textContent };
      C.checks.rowsCount = rows.length === 4;          // eq / mod / eq / del
      C.checks.statText = C.detail.explicit.stat.indexOf("+1") >= 0
        && C.detail.explicit.stat.indexOf("−2") >= 0;
      var modRow = cbody.querySelector(".cmp-row.mod");
      C.checks.modMarked = !!modRow && /cmp-chg-del/.test(modRow.innerHTML) && /cmp-chg-ins/.test(modRow.innerHTML);
      // 相同行不带类型 class（.cmp-row 本身），有差异的行才带 mod/del/ins
      C.checks.rowTypes = !!rows[0] && rows[0].className === "cmp-row"
        && rows[1].classList.contains("mod")
        && rows[2].className === "cmp-row"
        && rows[3].classList.contains("del");
      // 跳到下一处差异
      $("compare-next").click(); await wait(200);
      C.checks.jumpFocus = !!cbody.querySelector(".cmp-row.cmp-focus");
      // 换成两份 Markdown 对比（走 turndown 归一，验证不崩且仍有差异）
      var mdL = pickOpt(ls, "旧版.md"), mdR = pickOpt(rs, "新版.md");
      if (mdL) { ls.dispatchEvent(new Event("change", { bubbles: true })); await wait(250); }
      if (mdR) { rs.dispatchEvent(new Event("change", { bubbles: true })); await wait(350); }
      C.detail.md = { rows: cbody.querySelectorAll(".cmp-row").length, stat: $("compare-stat").textContent };
      C.checks.mdCompared = mdL && mdR && C.detail.md.rows >= 3;
      C.checks.mdHasDiff = cbody.querySelectorAll(".cmp-row.mod, .cmp-row.del, .cmp-row.ins").length >= 1;
      // 关闭
      dlg.querySelector("[data-close]").click(); await wait(200);
      C.checks.closed = !modalOpen(dlg);
      C.checks.noJsErrors = (window.__PAGE_ERRORS__ || []).length === 0;
      document.documentElement.setAttribute("data-diag", JSON.stringify(C));
      // 仅截图用：?mode=compare&shot=1 重新打开弹窗并回到 txt 对照（断言已写完，不影响结果）
      if (/[?&]shot=1/.test(location.search)) {
        pickOpt(ls, "旧甲.txt"); pickOpt(rs, "新甲.txt");
        ls.dispatchEvent(new Event("change", { bubbles: true }));
        rs.dispatchEvent(new Event("change", { bubbles: true }));
        await wait(200);
        if (dlg && !dlg.open) dlg.showModal();
        await wait(200);
      }
      return;
    }

    // 窄窗口：工作目录侧栏默认折叠（appConfig.workdirOpen=false 时即使宽窗口也折叠）
    if (MODE === "workdirnarrow") {
      var WN = { checks: {}, detail: {} };
      await wait(600);
      var wn = $("workdir-sidebar");
      WN.checks.collapsedOnNarrow = wn.classList.contains("hidden");
      WN.detail.width = window.innerWidth;
      document.documentElement.setAttribute("data-diag", JSON.stringify(WN));
      return;
    }

    // 查找替换栏：VS Code 式两行布局 + 计数 + Aa / ab / .* 三个开关
    if (MODE === "findv2") {
      var F2 = { checks: {}, detail: {} };
      await wait(500);
      var fbtn = document.querySelector('#toolbar [data-action="find"]');
      if (fbtn) { fbtn.click(); await wait(300); }
      var bar = $("find-bar");
      F2.detail.open = !!bar && !bar.classList.contains("hidden");
      F2.detail.rows = bar ? bar.querySelectorAll(".fb-row").length : 0;
      F2.detail.toggles = bar ? bar.querySelectorAll(".fb-toggle").length : 0;
      F2.detail.hasReplaceRow = !!document.querySelector("#find-bar .fb-row-replace");
      var replRow = document.querySelector("#find-bar .fb-row-replace");
      F2.detail.replaceDisplay = replRow ? getComputedStyle(replRow).display : "(none)";
      F2.checks.replaceCollapsedByDefault = F2.detail.replaceDisplay === "none";
      $("find-expand").click(); await wait(220);
      F2.detail.replaceDisplayOpen = replRow ? getComputedStyle(replRow).display : "(none)";
      F2.checks.expandShowsReplace = F2.detail.replaceDisplayOpen !== "none";
      function R1(s) {
        var e = document.querySelector(s);
        if (!e) return null;
        var r = e.getBoundingClientRect();
        return { l: Math.round(r.left), r: Math.round(r.right), t: Math.round(r.top), b: Math.round(r.bottom), w: Math.round(r.width), h: Math.round(r.height) };
      }
      var rpOpen = R1(".fb-row-replace .fb-field"), riOpen = R1("#replace-input");
      F2.detail.replRectsOpen = { field: rpOpen, input: riOpen };
      F2.checks.replInputWide = !!(rpOpen && riOpen && riOpen.w >= rpOpen.w - 12);
      $("find-expand").click(); await wait(150);
      F2.detail.replaceDisplayClosed = replRow ? getComputedStyle(replRow).display : "(none)";
      F2.checks.collapseHidesReplace = F2.detail.replaceDisplayClosed === "none";
      var fi = $("find-input");
      function typeFind(v) { fi.value = v; fi.dispatchEvent(new Event("input", { bubbles: true })); }
      typeFind("甲");
      await wait(450);
      F2.detail.countPlain = $("find-count").textContent;
      // 全字匹配：test 在 "test 和 testing" 里只应命中 1 处；关掉 ab 应是 2 处
      typeFind("test");
      await wait(450);
      F2.detail.countTestWordOff = $("find-count").textContent;
      $("find-word").click();
      await wait(450);
      F2.detail.countTestWordOn = $("find-count").textContent;
      F2.detail.wordPressed = $("find-word").getAttribute("aria-pressed");
      $("find-word").click(); await wait(120);
      // 选区查找：把第一处 test 选中，启用后应只剩 1 处；关掉回到 1 / 2
      (function selFirstTest() {
        var w = document.createTreeWalker($("editor"), NodeFilter.SHOW_TEXT, null), n2;
        while ((n2 = w.nextNode())) {
          var i = n2.textContent.indexOf("test");
          if (i >= 0) {
            var rg = document.createRange();
            rg.setStart(n2, i); rg.setEnd(n2, i + 4);
            var sl = window.getSelection();
            sl.removeAllRanges(); sl.addRange(rg);
            return;
          }
        }
      })();
      await wait(150);
      $("find-sel").click(); await wait(550);
      F2.detail.countSel = $("find-count").textContent;
      F2.detail.selPressed = $("find-sel").getAttribute("aria-pressed");
      $("find-sel").click(); await wait(450);
      F2.detail.countSelOff = $("find-count").textContent;
      F2.checks.findInSelection = F2.detail.countSel === "1 / 1" && F2.detail.selPressed === "true";
      F2.checks.selOffRestores = F2.detail.countSelOff === "1 / 2";
      // 正则：甲|乙 命中 甲(3) + 乙(1) = 4
      $("find-regex").click();
      typeFind("甲|乙");
      await wait(450);
      F2.detail.countRegex = $("find-count").textContent;
      $("find-regex").click(); await wait(100);
      // 无结果
      typeFind("绝对不存在的词zzz");
      await wait(450);
      F2.detail.countNone = $("find-count").textContent;
      // 非法正则：不抛错，只提示
      $("find-regex").click();
      typeFind("([a-z");
      await wait(450);
      F2.detail.countBadRegex = $("find-count").textContent;
      F2.checks.barOpen = F2.detail.open === true;
      F2.checks.twoRows = F2.detail.rows === 2 && F2.detail.hasReplaceRow === true;
      F2.checks.fourToggles = F2.detail.toggles === 4;
      F2.checks.selTogglePresent = !!$("find-sel");
      F2.checks.countPlain = F2.detail.countPlain === "1 / 3";
      F2.checks.wordMatch = F2.detail.countTestWordOff === "1 / 2" && F2.detail.countTestWordOn === "1 / 1"
        && F2.detail.wordPressed === "true";
      F2.checks.regexCount = F2.detail.countRegex === "1 / 4";
      F2.checks.noResult = F2.detail.countNone === "无结果";
      F2.checks.badRegex = F2.detail.countBadRegex === "正则无效";
      F2.checks.noJsErrors = (window.__PAGE_ERRORS__ || []).length === 0;
      // 版式几何：开关必须完全落在输入框外壳内，两行输入框各自占满剩余宽度
      var fr = R1("#find-field"), rr = R1("#find-regex"), ir = R1("#find-input");
      F2.detail.rects = { bar: R1("#find-bar"), field: fr, input: ir, regex: rr };
      F2.checks.togglesInField = !!(fr && rr && rr.r <= fr.r - 4);
      F2.checks.findInputWide = !!(fr && ir && ir.w >= 120);
      // 截图用：&expand=1 时停留在「替换行展开」状态
      if (/[?&]expand=1/.test(location.search)) { $("find-expand").click(); await wait(250); }
      document.documentElement.setAttribute("data-diag", JSON.stringify(F2));
      return;
    }

    // 打开大文件：遮罩出现→带体积/行数文案→完成后收起，内容完整、无卡死
    if (MODE === "bigopen") {
      var BO = { checks: {}, detail: {} };
      await wait(900);
      var olEl = $("open-loading");
      var statusEl = $("status");
      BO.detail.history = (window.__OPEN_LOADING_HISTORY__ || []).slice();
      BO.detail.maskHiddenAtEnd = olEl ? olEl.classList.contains("hidden") : null;
      BO.detail.maskTexts = BO.detail.history.map(function (h) { return h.text; });
      BO.detail.sourceLen = ($("source-view") || {}).value ? $("source-view").value.length : 0;
      BO.detail.lineCount = BO.detail.sourceLen ? $("source-view").value.split("\\n").length : 0;
      BO.detail.statusText = statusEl ? statusEl.textContent : "";
      BO.detail.errors = (window.__PAGE_ERRORS__ || []).slice();
      var hist = BO.detail.history;
      // observer 可能晚于遮罩首次 show 安装，此时 hidden 已是 true；
      // 但文案被写入过（或曾捕捉到显示态）即证明遮罩确实参与了大文件加载提示。
      var appeared = hist.some(function (h) { return h.hidden === false; }) ||
                     hist.some(function (h) { return /正在载入/.test(h.text); });
      var sized = hist.some(function (h) { return /MB|KB/.test(h.text) && /行/.test(h.text); });
      BO.checks.maskExists = !!olEl;
      BO.checks.maskAppeared = appeared;
      BO.checks.sizedText = sized;
      BO.checks.maskHiddenAfter = BO.detail.maskHiddenAtEnd === true;
      BO.checks.contentLoaded = BO.detail.lineCount >= 46000;
      BO.checks.statusHasCount = /字数/.test(BO.detail.statusText);
      BO.checks.noJsErrors = BO.detail.errors.length === 0;
      document.documentElement.setAttribute("data-diag", JSON.stringify(BO));
      return;
    }

    // 长文本滚动条拖动诊断：模拟分步拖动，采样 scrollTop / scrollHeight 是否漂移
    if (MODE === "scrolldiag") {
      var SD = { checks: {}, detail: { steps: [] } };
      await wait(1200);
      var sc = (window.__CM6_VIEW__ && window.__CM6_VIEW__.scrollDOM) || document.querySelector(".cm-scroller");
      var sv = $("source-view");
      SD.detail.hasCm6 = !!window.__CM6_ACTIVE__;
      SD.detail.hasScroller = !!sc;
      if (sc) {
        // 用户开始拖动前先 mousedown：应中止后台预热，避免预热滚动干扰拖动
        sc.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
        await wait(200);
        var maxTop = function () { return Math.max(0, sc.scrollHeight - sc.clientHeight); };
        SD.detail.init = { top: Math.round(sc.scrollTop), sh: Math.round(sc.scrollHeight), ch: Math.round(sc.clientHeight) };
      // 各容器可滚动性：谁才是真正带滚动条的那个
      function geom(el) { if (!el) return null; return { ch: Math.round(el.clientHeight), sh: Math.round(el.scrollHeight), scrollable: el.scrollHeight - el.clientHeight > 2, overflowY: getComputedStyle(el).overflowY }; }
      SD.detail.containers = {
        editorWrap: geom($("editor-wrap")),
        sourceViewWrap: geom($("source-view-wrap")),
        cmScroller: geom(sc),
        sourceView: geom(sv)
      };
        // 模拟「鼠标持续下拖」：目标 scrollTop 按固定像素增量递增，每步等待 CM6 渲染后读回真实值。
        // 若拖动中 scrollHeight 抖动 / scrollTop 被回拉，则 target 与 real 偏差会越来越大。
        var targets = [0.05, 0.15, 0.3, 0.5, 0.7, 0.85, 0.95];
        for (var si = 0; si < targets.length; si++) {
          var t = Math.round(maxTop() * targets[si]);
          sc.scrollTop = t;
          await wait(120);
          SD.detail.steps.push({
            want: t,
            real: Math.round(sc.scrollTop),
            sh: Math.round(sc.scrollHeight),
            drift: Math.round(sc.scrollTop) - t
          });
        }
      }
      // 行号栏位数适配：大日志 5 位行号不应被裁切，正文 padding 同步让位
      var lg = $("line-gutter");
      if (lg) {
        var firstNum = lg.querySelector(".gutter-line");
        var lastNum = lg.querySelectorAll(".gutter-line")[40000];
        var lgCs = getComputedStyle(lg);
        SD.detail.gutter = {
          lines: lg.children.length,
          width: Math.round(parseFloat(lgCs.width)),
          cssVar: getComputedStyle(document.documentElement).getPropertyValue("--gutter-col-width").trim(),
          firstText: firstNum ? firstNum.textContent : null,
          lastText: lastNum ? lastNum.textContent : null,
          lastOverflow: lastNum ? (lastNum.scrollWidth > lastNum.clientWidth + 1) : null,
          lastW: lastNum ? Math.round(lastNum.getBoundingClientRect().width) : null,
          lastScrollW: lastNum ? lastNum.scrollWidth : null
        };
      }
      var svEl = $("source-view");
      if (svEl) {
        SD.detail.gutterPaddingLeft = Math.round(parseFloat(getComputedStyle(svEl).paddingLeft));
        // 方案A：超大文本默认关软换行（wrap-off），按钮态同步，且未写全局配置
        SD.detail.wrap = {
          attr: svEl.wrap,
          wrapOffClass: svEl.classList.contains("wrap-off"),
          btnActive: (function () { var b = document.querySelector('[data-action="softwrap"]'); return b ? b.classList.contains("active") : null; })(),
          savedConfigs: (window.__CONFIGS__ || []).slice()
        };
      }
      SD.detail.warmFnExists = typeof window.__CM6_WARM_HEIGHTS__ === "function";

      // 核心场景：切到软换行后启动 FUTO 预热，等收敛，再测拖动期间 scrollHeight 是否稳定
      var cmv = window.__CM6_VIEW__;
      if (cmv && svEl && typeof window.__CM6_WARM_HEIGHTS__ === "function") {
        svEl.wrap = "soft";
        await wait(100);
        window.__CM6_WARM_HEIGHTS__();
        // 轮询等待预热 done（最多 8 秒）
        for (var w = 0; w < 80; w++) {
          var wi = window.__CM6_WARM_INFO__;
          if (wi && wi.done) break;
          await wait(100);
        }
        SD.detail.warmInfo = window.__CM6_WARM_INFO__ ? JSON.parse(JSON.stringify(window.__CM6_WARM_INFO__)) : null;
        var d2 = cmv.scrollDOM;
        SD.detail.afterWarm = { sh: Math.round(d2.scrollHeight), ch: Math.round(d2.clientHeight) };
        var shUniq = {};
        var maxT = Math.max(0, d2.scrollHeight - d2.clientHeight);
        for (var k2 = 0; k2 <= 10; k2++) {
          d2.scrollTop = Math.round(maxT * k2 / 10);
          await wait(60);
          shUniq[Math.round(d2.scrollHeight)] = true;
        }
        SD.detail.afterWarmDragShValues = Object.keys(shUniq);
        SD.checks.warmConverged = !!(SD.detail.warmInfo && SD.detail.warmInfo.done);
        SD.checks.warmDragStable = SD.detail.afterWarmDragShValues.length <= 2;
      }
      SD.detail.errors = (window.__PAGE_ERRORS__ || []).slice();
      var shs = SD.detail.steps.map(function (s) { return s.sh; });
      var drifts = SD.detail.steps.map(function (s) { return Math.abs(s.drift); });
      SD.detail.shChanged = shs.length ? (Math.max.apply(null, shs) - Math.min.apply(null, shs)) : null;
      SD.detail.maxDrift = drifts.length ? Math.max.apply(null, drifts) : null;
      SD.checks.hasScroller = SD.detail.hasScroller;
      SD.checks.heightStable = SD.detail.shChanged !== null && SD.detail.shChanged < 5;
      SD.checks.noPullback = SD.detail.maxDrift !== null && SD.detail.maxDrift < 5;
      SD.checks.noJsErrors = SD.detail.errors.length === 0;
      document.documentElement.setAttribute("data-diag", JSON.stringify(SD));
      return;
    }

    // 状态栏：保存状态与文件地址合并 + 顶栏右侧组
    if (MODE === "statusbar") {
      var SB = { checks: {}, detail: {} };
      await wait(600);
      var fstate = $("file-state");
      SB.detail.initial = fstate ? fstate.textContent : "(no el)";
      SB.detail.initialClass = fstate ? fstate.className : "";
      var ed0 = $("editor");
      ed0.innerHTML += "<p>改动一行以弄脏文档</p>";
      ed0.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: "x" }));
      await wait(300);
      SB.detail.dirty = fstate.textContent;
      SB.detail.dirtyClass = fstate.className;
      var saveBtn = document.querySelector('#toolbar [data-action="save"]');
      if (saveBtn) { saveBtn.click(); await wait(800); }
      SB.detail.afterSave = fstate.textContent;
      SB.detail.statusText = $("status").textContent;
      var right = document.querySelector(".app-header .header-right");
      SB.detail.rightHas = right ? {
        workdir: !!right.querySelector("#workdir-toggle"),
        settings: !!right.querySelector("#toolbar-settings-btn")
      } : null;
      var rightBox = right ? right.getBoundingClientRect() : null;
      var leftBox = document.querySelector(".app-header .header-left").getBoundingClientRect();
      SB.detail.rightOffset = rightBox ? Math.round(rightBox.right) : 0;
      SB.detail.headerWidth = Math.round(document.querySelector(".app-header").getBoundingClientRect().right);
      SB.checks.showInitial = /已保存|未保存/.test(SB.detail.initial);
      SB.checks.dirtyMark = SB.detail.dirty === "未保存" && String(SB.detail.dirtyClass).indexOf("dirty") >= 0;
      SB.checks.savedAfter = SB.detail.afterSave === "已保存";
      SB.checks.noPathDup = SB.detail.statusText.indexOf("已保存") < 0 && SB.detail.statusText.indexOf("D:/文档") < 0;
      SB.checks.rightGroup = !!(SB.detail.rightHas && SB.detail.rightHas.workdir && SB.detail.rightHas.settings);
      SB.checks.rightAligned = !!(rightBox && leftBox) && (SB.detail.headerWidth - SB.detail.rightOffset <= 20)
        && (rightBox.left > leftBox.right);
      SB.checks.noJsErrors = (window.__PAGE_ERRORS__ || []).length === 0;
      document.documentElement.setAttribute("data-diag", JSON.stringify(SB));
      return;
    }

    // HTML 源码缩进美化：嵌套块级换行、行内不拆行、style 原样保留
    if (MODE === "prettyhtml") {
      var PH = { checks: {}, detail: {} };
      await wait(500);
      var srcBtn = document.querySelector('#toolbar [data-action="source"]');
      if (srcBtn) { srcBtn.click(); await wait(600); }
      var pv = $("source-view").value;
      PH.detail.loaded = !!window.MojianPrettyHtml;
      PH.detail.sample = window.MojianPrettyHtml
        ? window.MojianPrettyHtml.prettyHtml('<div class="x"><p>a</p><ul><li>b</li></ul></div>')
        : null;
      PH.detail.lines = pv.split("\\n");
      PH.detail.count = PH.detail.lines.length;
      var pvText = pv;
      PH.checks.indented = PH.detail.count >= 8;
      PH.checks.divOpened = pvText.indexOf('<div class="wrap">') >= 0;
      PH.checks.headIndented = pvText.indexOf('  <h1>标题</h1>') >= 0;
      PH.checks.inlineKept = pvText.indexOf('<p>段落<strong>加粗</strong>结尾</p>') >= 0;
      PH.checks.liIndented = pvText.indexOf('    <li>一</li>') >= 0;
      PH.checks.closed = pvText.indexOf("</div>") >= 0 && pvText.split("</ul>").length === 2;
      PH.checks.noJsErrors = (window.__PAGE_ERRORS__ || []).length === 0;
      document.documentElement.setAttribute("data-diag", JSON.stringify(PH));
      return;
    }

    // 直接粘贴图片：剪贴板里的位图转 data URL 插入编辑器
    if (MODE === "pasteimage") {
      var PI = { checks: {}, detail: {} };
      await wait(500);
      var edP = $("editor");
      edP.focus();
      var b64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
      var raw = atob(b64);
      var bytes = new Uint8Array(raw.length);
      for (var bi = 0; bi < raw.length; bi++) bytes[bi] = raw.charCodeAt(bi);
      var file = new File([bytes], "paste.png", { type: "image/png" });
      var dt = new DataTransfer();
      dt.items.add(file);
      var pev = new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: dt });
      edP.dispatchEvent(pev);
      await wait(800);
      var imgs = edP.querySelectorAll("img");
      PI.detail.imgCount = imgs.length;
      PI.detail.src = imgs[0] ? String(imgs[0].getAttribute("src")).slice(0, 32) : "";
      PI.checks.clipboardSupported = !!(dt && dt.items && dt.items.length === 1);
      PI.checks.inserted = imgs.length === 1
        && String(imgs[0].getAttribute("src")).indexOf("data:image/png;base64,") === 0;
      PI.checks.noJsErrors = (window.__PAGE_ERRORS__ || []).length === 0;
      document.documentElement.setAttribute("data-diag", JSON.stringify(PI));
      return;
    }

    // 代码高亮：渲染侧 hljs token + 源码侧 CM6 fenced code 语言着色 + Markdown 往返保真
    if (MODE === "codehl") {
      var K = { checks: {}, detail: {} };
      var BT = String.fromCharCode(96);
      await wait(400);
      var ed = $("editor");
      var codes = ed.querySelectorAll("pre > code.hljs");
      K.detail.renderCodes = codes.length;
      K.detail.langs = Array.prototype.map.call(codes, function (c) { return c.className; });
      var jsTokens = codes[0] ? Array.prototype.map.call(codes[0].querySelectorAll("span[class^=hljs-]"), function (s) { return s.className; }) : [];
      var pyTokens = codes[1] ? Array.prototype.map.call(codes[1].querySelectorAll("span[class^=hljs-]"), function (s) { return s.className; }) : [];
      K.detail.jsTokens = jsTokens.slice(0, 10);
      K.detail.pyTokens = pyTokens.slice(0, 10);
      function tokenColors(codeEl) {
        return codeEl ? Array.prototype.map.call(codeEl.querySelectorAll("span"), function (s) {
          return s.className + "=" + getComputedStyle(s).color + "/" + getComputedStyle(s).fontWeight;
        }).slice(0, 12) : [];
      }
      K.detail.jsTokenColors = tokenColors(codes[0]);
      K.detail.pyTokenColors = tokenColors(codes[1]);
      K.checks.renderHighlighted = codes.length === 2 && jsTokens.indexOf("hljs-keyword") >= 0 && jsTokens.indexOf("hljs-number") >= 0;
      K.detail.distinctColors = Array.from(new Set(K.detail.jsTokenColors.map(function (x) { return x.split("=")[1].split("/")[0]; }))).length;
      K.checks.vividRender = K.detail.distinctColors >= 4 &&
        K.detail.jsTokenColors.some(function (x) { return x.indexOf("hljs-keyword=") === 0 && x.indexOf("/600") > 0; });
      K.checks.codeBlockContrast = (function () {
        var pre = ed.querySelector("pre");
        return !!pre && getComputedStyle(pre).backgroundColor !== "rgb(255, 255, 255)";
      })();
      K.checks.langDetected = /language-js/.test(K.detail.langs[0] || "") && /language-python/.test(K.detail.langs[1] || "");
      K.checks.pythonHighlighted = pyTokens.indexOf("hljs-keyword") >= 0;
      K.checks.noClassLeak = !/hljs/.test(ed.textContent || "");

      // CM6 在渲染模式下宿主隐藏、不布局 .cm-line；先切到源码模式再读源码 token
      var srcBtn = document.querySelector('#toolbar [data-action="source"]');
      if (srcBtn) srcBtn.click();
      await wait(250);
      var cm = window.__CM6_VIEW__;
      K.detail.cm6 = !!cm;
      K.detail.mdLangs = (window.CM6 && window.CM6.mdCodeLanguages) || [];
      K.checks.cm6Languages = K.detail.mdLangs.indexOf("Python") >= 0 &&
        K.detail.mdLangs.indexOf("JSON") >= 0 && K.detail.mdLangs.indexOf("Bash") >= 0;
      var cmLines = cm ? cm.contentDOM.querySelectorAll(".cm-line") : [];
      var constLine = Array.prototype.find.call(cmLines, function (l) { return /const x/.test(l.textContent || ""); });
      var defLine = Array.prototype.find.call(cmLines, function (l) { return /def foo/.test(l.textContent || ""); });
      K.detail.cmConstHTML = constLine ? constLine.innerHTML.slice(0, 240) : null;
      K.detail.cmDefHTML = defLine ? defLine.innerHTML.slice(0, 240) : null;
      function tokenSpans(el) { return el ? el.querySelectorAll("span[class]").length : 0; }
      K.detail.cmConstSpans = tokenSpans(constLine);
      K.detail.cmDefSpans = tokenSpans(defLine);
      K.detail.cmConstColors = constLine ? Array.prototype.map.call(constLine.querySelectorAll("span"), function (s) {
        return s.className + "=" + getComputedStyle(s).color + "/" + getComputedStyle(s).fontWeight;
      }) : [];
      K.checks.cmCodeHighlighted = K.detail.cmConstSpans >= 2 && K.detail.cmDefSpans >= 2;
      K.checks.vividSource = K.detail.cmConstColors.some(function (x) { return x.indexOf("/600") > 0; }) &&
        new Set(K.detail.cmConstColors.map(function (x) { return x.split("=")[1].split("/")[0]; })).size >= 3;

      // 往返：源码栏内容即 serializeMarkdown 结果，不得把 hljs class / span 写回 .md
      var back = $("source-view").value;
      K.detail.roundtrip = back.slice(0, 180);
      K.checks.roundtripClean = back.indexOf("hljs") < 0 && back.indexOf("<span") < 0 &&
        back.indexOf(BT + "js") >= 0 && back.indexOf(BT + "python") >= 0 &&
        /const x = 42;/.test(back);
      K.checks.noJsErrors = (window.__PAGE_ERRORS__ || []).length === 0;
      // 仅截图用：断言完成后切回渲染模式核对 hljs 视觉（不影响默认场景）
      if (/[?&]shot=1/.test(location.search) && srcBtn) { srcBtn.click(); await wait(300); }
      document.documentElement.setAttribute("data-diag", JSON.stringify(K));
      return;
    }

    if (MODE === "jsonc") {
      var J = { checks: {}, detail: {} };
      await wait(700);
      var jerr = document.querySelector("#editor .json-error");
      var jsv = $("source-view");
      J.detail.error = jerr ? jerr.textContent.slice(0, 80) : null;
      J.detail.rows = document.querySelectorAll("#editor table.json-table tbody tr").length;
      J.detail.srcHasComment = String(jsv.value).indexOf("//") >= 0;
      J.checks.parsedWithComments = !jerr && J.detail.rows > 0 && J.detail.srcHasComment;
      var jcell = document.querySelector("#editor td.json-cell[data-path]");
      if (jcell) {
        jcell.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
        await wait(100);
        J.checks.cellEditBlocked = !jcell.querySelector("input,select");
      }
      J.checks.originalKept = String(jsv.value).indexOf("业务配置") >= 0
        && String(jsv.value).indexOf("/*") >= 0;
      document.documentElement.setAttribute("data-diag", JSON.stringify(J));
      return;
    }

    // md 草稿另存为 .json：内容不得丢失，重载后原文仍可见
    if (MODE === "mdsavejson") {
      var D = { checks: {}, detail: {} };
      await wait(600);
      clickTab(0); await wait(400);
      var mdEd = $("editor");
      mdEd.innerHTML = "<p>保存测试甲段落</p><p>第二段乙内容</p>";
      mdEd.dispatchEvent(new InputEvent("input", { bubbles: true }));
      await wait(250);
      document.querySelector('#toolbar [data-action="saveas"]').click();
      await wait(900);
      var lastSave = (window.__SAVES__ || []).slice(-1)[0] || {};
      D.detail.save = { path: lastSave.path, kind: lastSave.kind,
        content: String(lastSave.content || "").slice(0, 160) };
      D.checks.wroteJson = lastSave.kind === "json"
        && String(lastSave.path || "").endsWith("草稿.json");
      D.checks.contentKept = String(lastSave.content || "").indexOf("保存测试甲段落") >= 0
        && String(lastSave.content || "").indexOf("第二段乙内容") >= 0;
      var msv = $("source-view");
      D.detail.after = { src: String(msv.value || "").slice(0, 160),
        hasError: !!document.querySelector("#editor .json-error") };
      D.checks.reloadKeepsText = String(msv.value || "").indexOf("保存测试甲段落") >= 0;
      document.documentElement.setAttribute("data-diag", JSON.stringify(D));
      return;
    }

    // CM6 禁用开关：localStorage.mojianNoCm6=1 应回到原生 textarea
    if (MODE === "cm6off") {
      var O = { checks: {}, detail: {} };
      await wait(600);
      clickTab(1); await wait(400);
      var osv = $("source-view");
      O.checks.notActive = !window.__CM6_ACTIVE__ && !window.__CM6_VIEW__;
      O.checks.noHost = !$("cm6-host");
      O.checks.nativeValue = /乙第一行/.test(osv.value);
      O.checks.colBtnVisible = getComputedStyle($("col-mode-btn")).display !== "none";
      O.checks.gutterVisible = getComputedStyle($("line-gutter")).display !== "none";
      O.checks.noJsErrors = (window.__PAGE_ERRORS__ || []).length === 0;
      document.documentElement.setAttribute("data-diag", JSON.stringify(O));
      return;
    }

    // CM6 B 路线预研：离线 bundle 能否加载、行号/高亮是否渲染、长文档替换性能
    if (MODE === "cm6probe") {
      var P = { checks: {}, detail: {} };
      var cmScript = document.createElement("script");
      cmScript.src = "/tools/cm6probe/dist/cm6.min.js";
      cmScript.onload = function () {
        try {
          var NL = String.fromCharCode(10);
          var BT = String.fromCharCode(96);
          var doc = ["# 标题", "", "段落 **粗体** 与 " + BT + "代码" + BT + "。", "", "- 列表1", "- 列表2"].join(NL);
          var host = document.createElement("div");
          host.style.cssText = "position:absolute;left:-10000px;top:0;width:600px;height:400px";
          document.body.appendChild(host);
          var t0 = performance.now();
          var view = new window.CM6.EditorView({ doc: doc, parent: host, extensions: window.CM6.baseExtensions });
          P.detail.initMs = Math.round(performance.now() - t0);
          P.detail.gutterLines = host.querySelectorAll(".cm-lineNumbers .cm-gutterElement").length;
          P.detail.highlightSpans = host.querySelectorAll(".cm-line span").length;
          P.detail.textContent = view.state.doc.toString().slice(0, 40);
          var big = Array(1200).join("行" + NL);
          var t1 = performance.now();
          view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: big } });
          P.detail.bigReplaceMs = Math.round(performance.now() - t1);
          P.detail.bigLines = view.state.doc.lines;
          P.detail.bigGutterVisible = host.querySelectorAll(".cm-lineNumbers .cm-gutterElement").length;
          P.checks.loaded = !!window.CM6 && !!window.CM6.EditorView;
          P.checks.gutterRendered = P.detail.gutterLines >= 6;
          P.checks.highlightRendered = P.detail.highlightSpans > 0;
          P.checks.bigDocOk = P.detail.bigLines === 1200;
          P.checks.fastEnough = P.detail.bigReplaceMs < 800;
          P.checks.noJsErrors = (window.__PAGE_ERRORS__ || []).length === 0;
        } catch (e) {
          P.detail.error = String(e) + (e && e.stack ? e.stack.slice(0, 240) : "");
          P.checks.loaded = false;
        }
        document.documentElement.setAttribute("data-diag", JSON.stringify(P));
      };
      cmScript.onerror = function () {
        P.checks.loaded = false;
        P.detail.error = "script load failed";
        document.documentElement.setAttribute("data-diag", JSON.stringify(P));
      };
      document.head.appendChild(cmScript);
      return;
    }

    // 硬换行往返：源码尾两空格 <br> → 切渲染 → 回源码，空格是否被吃掉
    if (MODE === "hardbreak") {
      var H = { checks: {}, detail: {} };
      var HNL = String.fromCharCode(10);
      await wait(500);
      clickTab(0); await wait(400);
      var hv = $("source-view"), he = $("editor");
      // 1) 纯源码模式输入标准硬换行
      document.querySelector('#toolbar [data-action="source"]').click(); await wait(300);
      hv.value = "甲  " + HNL + "乙  " + HNL + "丙";   // 两处硬换行 → 渲染 3 个视觉行，仍是同一个 <p>
      hv.dispatchEvent(new Event("input", { bubbles: true }));
      await wait(120);
      H.detail.srcModeValue = hv.value;
      // 2) 回渲染：marked 应渲染 <br>
      document.querySelector('#toolbar [data-action="source"]').click(); await wait(400);
      H.detail.renderHtml = he.innerHTML;
      H.checks.brInRender = (H.detail.renderHtml.match(/<br/gi) || []).length === 2;
      // 2b) 一个 <p> 里 3 个硬换行视觉行：渲染侧行号必须逐行标 1/2/3，不能只标块首 1
      var hg = $("editor-gutter");
      var hLines = hg.querySelectorAll(".editor-gutter-line");
      H.detail.brGutter = Array.prototype.map.call(hLines, function (n) { return n.textContent; });
      H.detail.brTops = Array.prototype.map.call(hLines, function (n) { return Math.round(parseFloat(n.style.top) || 0); });
      H.checks.hardBreakLinesNumbered = H.detail.brGutter.join(",") === "1,2,3";
      H.checks.brLinesAligned = H.detail.brTops.length === 3 && H.detail.brTops[0] < H.detail.brTops[1]
        && H.detail.brTops[1] < H.detail.brTops[2] && (H.detail.brTops[1] - H.detail.brTops[0]) > 10;
      // 3) 编辑渲染页使 serializeMarkdown 走一遍：切回源码看尾空格是否还在
      document.querySelector('#toolbar [data-action="source"]').click(); await wait(300);
      H.detail.afterRoundTrip = hv.value;
      H.checks.spacesKept = H.detail.afterRoundTrip.indexOf("甲  " + HNL) >= 0;
      // 4) 直接测 turndown 对 <br> 的序列化结果
      try {
        var ts = new window.TurndownService();
        H.detail.turndownBr = ts.turndown("<p>甲<br>乙</p>");
      } catch (e) { H.detail.turndownErr = String(e); }
      H.checks.noJsErrors = (window.__PAGE_ERRORS__ || []).length === 0;
      document.documentElement.setAttribute("data-diag", JSON.stringify(H));
      return;
    }

    if (MODE === "gutterdiag") {
      var G = { checks: {}, detail: {} };
      var NL = String.fromCharCode(10), BT = String.fromCharCode(96);
      function gutterSnap() {
        var lg = $("line-gutter"), sv = $("source-view");
        return {
          lines: lg ? lg.querySelectorAll(".gutter-line").length : -1,
          nums: lg ? Array.prototype.map.call(lg.querySelectorAll(".gutter-line"), function (n) { return n.textContent; }) : [],
          heights: lg ? Array.prototype.map.call(lg.querySelectorAll(".gutter-line"), function (n) { return Math.round(parseFloat(n.style.height) || 0); }) : [],
          valueLines: sv ? sv.value.split(NL).length : -1,
          display: sv ? getComputedStyle(sv).display : "",
          wrapClass: $("editor-wrap").className,
          gutterHeight: lg ? Math.round(lg.getBoundingClientRect().height) : -1
        };
      }
      await wait(300);
      clickTab(0); await wait(350);   // 甲.md 渲染模式
      var rich = ["# 标题", "", "第一段第一行", "第一段第二行", "", "## 小标题", "", "- 列表1", "- 列表2", "", BT + BT + BT + "js", "const a=1;", BT + BT + BT, "", "结尾段", ""].join(NL);
      $("editor").innerHTML = window.marked.parse(rich);
      $("editor").dispatchEvent(new InputEvent("input", { bubbles: true }));
      await wait(400);
      var rg = $("editor-gutter");
      G.detail.rich = {
        numbers: Array.prototype.map.call(rg.querySelectorAll(".editor-gutter-line"), function (n) { return n.textContent; }),
        gaps: rg.querySelectorAll(".editor-gutter-gap").length,
        gapText: (rg.querySelector(".editor-gutter-gap") || {}).textContent || "",
        blocks: $("editor").children.length,
        sourceLines: rich.split(NL).length
      };
      clickTab(1); await wait(20);    // 乙.txt 源码模式：刚切入就采样
      G.detail.immediate = gutterSnap();
      await wait(350);
      G.detail.settled = gutterSnap();
      var sv = $("source-view");
      sv.value += NL + "新增行"; sv.dispatchEvent(new InputEvent("input", { bubbles: true }));
      await wait(350);
      G.detail.afterEdit = gutterSnap();
      // 单栏源码模式：行号在白画布内边距里，白底 / 无右边框 / 无圆角，数字不压正文
      var slg = $("line-gutter"), slcs = getComputedStyle(slg);
      var scanvas = $("cm6-host") || $("source-view");
      var snums = slg.querySelectorAll(".gutter-line");
      var snumRight = snums.length ? Math.max.apply(null, Array.prototype.map.call(snums, function (n) {
        return n.getBoundingClientRect().right;
      })) : -1;
      G.detail.soloStyle = {
        bg: slcs.backgroundColor, borderRight: slcs.borderRightWidth,
        radius: slcs.borderTopLeftRadius, gutterW: slcs.width,
        canvasLeft: Math.round(scanvas.getBoundingClientRect().left),
        canvasPadLeft: getComputedStyle($("source-view")).paddingLeft,
        numRight: Math.round(snumRight)
      };
      G.checks.soloCanvasBg = slcs.backgroundColor === "rgb(255, 255, 255)";
      G.checks.soloNoBorder = parseFloat(slcs.borderRightWidth) === 0;
      G.checks.soloNoRadius = parseFloat(slcs.borderTopLeftRadius) === 0;
      G.checks.soloNumInsideCanvas = snumRight > scanvas.getBoundingClientRect().left
        && snumRight <= scanvas.getBoundingClientRect().left + 40;
      G.checks.gapsMarked = G.detail.rich.gaps === 5 && G.detail.rich.gapText === "⋯";
      G.checks.immediateComplete = G.detail.immediate.lines === G.detail.immediate.valueLines;
      G.checks.initialComplete = G.detail.settled.lines === G.detail.settled.valueLines;
      G.checks.noJsErrors = (window.__PAGE_ERRORS__ || []).length === 0;
      document.documentElement.setAttribute("data-diag", JSON.stringify(G));
      return;
    }

    // Tab 键行为场景：编辑区/源码区插 4 空格，列表缩进，Ctrl+Tab 与表单 Tab 保持原样
    if (MODE === "tabkey") {
      var T = { checks: {}, detail: {} };
      function key(target, k, opts) {
        opts = opts || {};
        var ev = new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true,
          shiftKey: !!opts.shiftKey, ctrlKey: !!opts.ctrlKey,
          metaKey: !!opts.metaKey, altKey: !!opts.altKey });
        target.dispatchEvent(ev);
        return ev.defaultPrevented;
      }
      function caretIn(el, offset) {
        var n = el.firstChild;
        if (!n || n.nodeType !== 3) { n = document.createTextNode(""); el.appendChild(n); }
        var r = document.createRange(), s = window.getSelection();
        r.setStart(n, offset); r.collapse(true);
        s.removeAllRanges(); s.addRange(r);
      }
      function activeTabId() {
        var a = document.querySelector("#tab-list .tab.active");
        return a ? a.dataset.tabId : null;
      }
      // 干净状态下 Ctrl+Tab 仍能切标签
      var id0 = activeTabId();
      T.checks.ctrlTabPrevented = key($("editor"), "Tab", { ctrlKey: true });
      await wait(450);
      var id1 = activeTabId();
      T.checks.ctrlTabSwitches = !!id0 && !!id1 && id0 !== id1;
      T.detail.tabIds = [id0, id1];

      // 源码栏裸 Tab：插 4 空格、光标后移、脏点出现
      var sv = $("source-view");
      sv.focus();
      sv.value = "开头";
      sv.setSelectionRange(2, 2);
      sv.dispatchEvent(new InputEvent("input", { bubbles: true }));
      await wait(80);
      T.detail.afterInputTitle = document.title;
      T.checks.sourceTabPrevented = key(sv, "Tab");
      T.detail.sourceValue = sv.value;
      T.detail.sourceCaret = sv.selectionStart;
      T.checks.sourceInserted = sv.value === "开头    ";
      T.checks.sourceCaretMoved = sv.selectionStart === 6 && sv.selectionEnd === 6;
      T.detail.sourceDirtyDotHidden = document.querySelector("#tab-list .tab.active .tab-dot").classList.contains("hidden");
      T.detail.sourceTitle = document.title;
      T.detail.sourceTabDots = Array.prototype.slice.call(document.querySelectorAll("#tab-list .tab")).map(function (t) {
        return [t.dataset.tabId, t.classList.contains("active"), t.querySelector(".tab-dot").className];
      });

      // 切回 Markdown：脏标签先确认丢弃（改用点标签，避免 Ctrl+Tab 的异步干扰）
      clickTab(0);
      await wait(180);
      T.detail.dialogShown = modalOpen($("tab-close-dialog"));
      if (T.detail.dialogShown) {
        $("tab-close-discard").click();
        await wait(900);
      }
      T.detail.afterBack = activeTabId();

      // 富文本裸 Tab：插 4 空格而不是跳焦点
      var e = $("editor");
      e.focus();
      e.innerHTML = "<p>abc</p>";
      e.dispatchEvent(new InputEvent("input", { bubbles: true }));
      await wait(80);
      caretIn(e.querySelector("p"), 3);
      T.checks.editorTabPrevented = key(e, "Tab");
      T.detail.editorHtml = e.innerHTML;
      T.checks.editorInserted = /abc {4}/.test(e.textContent);
      T.checks.editorDirty = !document.querySelector("#tab-list .tab.active .tab-dot").classList.contains("hidden");

      // 列表内 Tab：仍走缩进，不插裸空格
      e.innerHTML = "<ul><li>项目一</li></ul>";
      e.dispatchEvent(new InputEvent("input", { bubbles: true }));
      await wait(80);
      caretIn(e.querySelector("li"), 1);
      T.checks.listTabPrevented = key(e, "Tab");
      T.detail.listHtml = e.innerHTML;
      T.checks.listNoRawSpaces = e.textContent.indexOf("项目一    ") < 0;

      // Shift+Tab（非列表）与查找框 Tab：不拦截，保留原生焦点导航
      e.innerHTML = "<p>末尾段落</p>";
      e.dispatchEvent(new InputEvent("input", { bubbles: true }));
      await wait(60);
      caretIn(e.querySelector("p"), 2);
      T.checks.shiftTabNotPrevented = key(e, "Tab", { shiftKey: true }) === false;
      T.checks.findTabNotPrevented = key($("find-input"), "Tab") === false;
      T.checks.noJsErrors = (window.__PAGE_ERRORS__ || []).length === 0;
      document.documentElement.setAttribute("data-diag", JSON.stringify(T));
      return;
    }

    // 1) 切到第 1 个标签（Markdown），验证内容与编码
    clickTab(0); await wait(450);
    snap("switchToMd");

    // 2) 改内容制造脏标记，再切到第 2 个标签（纯文本）
    var e = $("editor");
    e.innerHTML += "<p>临时改动XYZ</p>";
    e.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: "X" }));
    await wait(180);
    snap("editedMd");
    clickTab(1); await wait(450);
    snap("switchToTxt", { mdDirtyKept: R.steps.filter(function (s) { return s.label === "editedMd"; })[0].tabs[0].dirty });

    // 3) 切回 Markdown，验证快照恢复（改动还在、脏点还在）
    clickTab(0); await wait(450);
    snap("backToMd");

    // 4) 切到 HTML，验证 #file-style 按标签恢复
    clickTab(2); await wait(450);
    snap("switchToHtml");

    // 5) 切回 Markdown 并关闭它 → 脏标签应弹确认
    clickTab(0); await wait(400);
    var closeBtn = document.querySelector('#tab-list .tab [data-tab-close]');
    if (closeBtn) closeBtn.click();
    await wait(250);
    R.closeDialogShown = modalOpen($("tab-close-dialog"));
    snap("closePrompt");

    // 6) 点「不保存，留副本」→ 应调用 save_unsaved_backup 且标签数 -1
    var discard = $("tab-close-discard");
    if (discard) discard.click();
    await wait(600);
    R.backups = window.__BACKUPS__.map(function (b) {
      return { path: b.path, encoding: b.encoding, bom: b.bom,
               lineEnding: b.lineEnding, content: String(b.content).slice(0, 80) };
    });
    snap("afterDiscard");

    // 7) 新建标签
    $("tab-new").click(); await wait(120);
    R.newDialogShown = modalOpen($("new-dialog"));
    $("new-md").click(); await wait(450);
    snap("afterNew");

    // 8) 最终断言
    var byLabel = function (l) { return R.steps.filter(function (s) { return s.label === l; })[0]; };
    var ini = byLabel("initial"), md = byLabel("switchToMd"), ed = byLabel("editedMd"),
        tx = byLabel("switchToTxt"), back = byLabel("backToMd"), hm = byLabel("switchToHtml"),
        af = byLabel("afterDiscard"), nw = byLabel("afterNew");
    R.assert = {
      threeTabs: ini.tabs.length === 3,
      layoutOk: R.layoutOk,
      initialActive: ini.tabs.filter(function (t) { return t.active; }).length === 1,
      mdLoaded: /甲文档/.test(md.editorHtml) && md.tabs[0].active,
      txtLoaded: /乙第一行/.test(tx.sourceValue) && tx.wrapSource && tx.toolbarTextMode && tx.encoding === "gbk",
      mdSnapshotKept: /临时改动XYZ/.test(back.editorHtml) && back.tabs[0].dirty,
      htmlStyleIsolated: /丙段落/.test(hm.editorHtml) && hm.fileStyle === true,
      dirtyIsolated: tx.tabs[0].dirty === true && tx.tabs[1].dirty === false,
      closePromptShown: R.closeDialogShown,
      backupWritten: R.backups.length === 1 && R.backups[0].lineEnding === "lf",
      tabClosed: af.tabs.length === 2,
      newTabAdded: nw.tabs.length === 3 && R.newDialogShown,
      noJsErrors: (window.__PAGE_ERRORS__ || []).length === 0
    };
    document.documentElement.setAttribute("data-diag", JSON.stringify(R));
  }, 1900);
})();
</script>
`;
  return html.replace(/<\/body>/i, inject + "\n</body>");
}

http.createServer(function (req, res) {
  const url = decodeURIComponent(req.url.split("?")[0]);
  if (url === "/tabdiag.html") {
    const mm = req.url.match(/[?&]mode=(\w+)/);
    res.writeHead(200, { "Content-Type": TYPES[".html"] });
    res.end(buildPage(mm ? mm[1] : "multi"));
    return;
  }
  const file = path.join(root, url);
  fs.readFile(file, function (err, buf) {
    if (err) { res.writeHead(404); res.end("404 " + url); return; }
    res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] || "application/octet-stream" });
    res.end(buf);
  });
}).listen(PORT, "127.0.0.1", function () {
  console.log("tabdiag server on http://127.0.0.1:" + PORT + "/tabdiag.html");
});
