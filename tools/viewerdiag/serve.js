/* 阅读器视图回归验证（真实 app.js + mock Tauri 后端）：
 *   mode=pdf   ：PDF 另存为 → 新标签打开 → 关闭该标签，断言无 PDF 页面残留
 *   mode=epub  ：EPUB 正文目录链接点击，断言跳到对应章节且不触发 WebView 导航
 *   mode=pdfbm ：PDF 书签添加 / 跳转 / 位置记忆（真实 pdf.js + 轻量 pdfjsLib 替身）
 *   mode=epubbm：EPUB 书签添加 / 跳转 / 位置记忆
 *   mode=epubexit：EPUB 点击「退出阅读」关闭标签页，断言不残留空标签
 *
 *   node tools/viewerdiag/serve.js
 *   bash tools/viewerdiag/run.sh pdfbm
 */
const http = require("http");
const fs = require("fs");
const path = require("path");
const root = path.resolve(__dirname, "../..");
const PORT = 8911;

const TYPES = {
  ".html": "text/html;charset=utf-8", ".js": "text/javascript",
  ".css": "text/css;charset=utf-8", ".json": "application/json",
  ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf",
  ".png": "image/png", ".jpg": "image/jpeg", ".svg": "image/svg+xml",
};

/* 可控 PDFApp：open() 期间 __pdfActive 为 false（与真实 pdf.js 相同），
   便于验证「加载在途 / 异常态下关闭标签」是否仍会漏收 PDF 视图。 */
const PDF_STUB = `<script>
(function () {
  var seq = 0;
  function $(id) { return document.getElementById(id); }
  window.__PDF_CLOSE_COUNT__ = 0;
  window.PDFApp = {
    open: function (p) {
      var s = ++seq;
      window.__pdfActive = false;
      window.__pdfPath = p;
      $("editor-wrap").style.display = "none";
      $("toolbar").classList.add("hidden");
      $("pdf-root").classList.remove("hidden");
      $("pdf-toolbar").classList.remove("hidden");
      $("pdf-status-bar").classList.remove("hidden");
      $("pdf-pages").innerHTML = '<div class="pdf-page" data-num="1"><canvas class="pdf-canvas"></canvas></div>';
      return new Promise(function (resolve) {
        setTimeout(function () { if (s === seq) { window.__pdfActive = true; resolve(); } }, 120);
      });
    },
    close: function () {
      seq++;
      window.__PDF_CLOSE_COUNT__++;
      $("pdf-root").classList.add("hidden");
      $("pdf-toolbar").classList.add("hidden");
      $("pdf-status-bar").classList.add("hidden");
      $("editor-wrap").style.display = "";
      $("toolbar").classList.remove("hidden");
      $("pdf-pages").replaceChildren();
      window.__pdfActive = false;
      window.__pdfPath = null;
    },
    saveAs: function () {
      return window.__TAURI__.core.invoke("save_file_bytes", { path: "D:/doc/副本.pdf", data: "" })
        .then(function () { return window.__mjOpenSavedFileInTab("D:/doc/副本.pdf"); });
    },
    isDirty: function () { return false; },
    save: function () { return Promise.resolve(); },
    init: function () {}, isActive: function () { return !!window.__pdfActive; },
    getToolbarCtx: function () { return {}; }, resetToolbar: function () {}, renderToolbar: function () {}
  };
})();
</script>`;

/* 轻量 pdfjsLib 替身：不启动 Worker，但给每页 600x800 视口，让真实 pdf.js 的
   空壳、滚动、页内比例、书签与位置恢复逻辑全部按真实布局跑通。 */
const PDF_FAKE_LIB = `<script>
(function () {
  function fakePage() {
    return {
      rotate: 0,
      getViewport: function (o) {
        var s = (o && o.scale) || 1;
        return { width: 600 * s, height: 800 * s, convertToPdfPoint: function (x, y) { return [x, y]; } };
      },
      render: function () { return { promise: Promise.resolve() }; },
      getTextContent: function () { return Promise.resolve({ items: [] }); },
      getOperatorList: function () { return Promise.resolve({ fnArray: [], argsArray: [] }); }
    };
  }
  window.pdfjsLib = {
    GlobalWorkerOptions: { workerSrc: "" },
    getDocument: function () {
      return { promise: Promise.resolve({
        numPages: 5,
        getPage: function () { return Promise.resolve(fakePage()); },
        getOutline: function () { return Promise.resolve([]); },
        getDestination: function () { return Promise.resolve(null); },
        getPageIndex: function () { return Promise.resolve(0); }
      }) };
    }
  };
})();
</script>`;

function buildPage(mode) {
  let html = fs.readFileSync(path.join(root, "src/index.html"), "utf8");
  html = html.replace(/<script[\s\S]*?<\/script>/gi, "");
  html = html.replace(/<head>/i, '<head>\n<base href="/src/">');
  const isEpub = mode === "epub" || mode === "epubbm" || mode === "epubexit";
  const files = isEpub
    ? ["D:/doc/甲.md", "D:/doc/书.epub"]
    : ["D:/doc/甲.md", "D:/doc/原.pdf"];

  const inject = `
<script>
(function () {
  window.__PAGE_ERRORS__ = [];
  window.addEventListener("error", function (e) { window.__PAGE_ERRORS__.push(String(e.message)); });
  window.addEventListener("unhandledrejection", function (e) { window.__PAGE_ERRORS__.push(String(e.reason)); });
  window.MODE = ${JSON.stringify(mode)};
  window.__CONFIG__ = JSON.stringify({ openTabs: ${JSON.stringify(files)} });
  var FILES = {
    "D:/doc/甲.md": { path: "D:/doc/甲.md", kind: "markdown", content: "# 甲文档\\n\\n正文。\\n", encoding: "utf-8", bom: "", line_ending: "lf", read_only: false }
  };
  window.__EPUB_CHAPTERS__ = [
    { id: "toc", title: "目录", href: "OEBPS/toc.xhtml" },
    { id: "c1", title: "第一章", href: "OEBPS/ch1.xhtml" },
    { id: "c2", title: "第二章", href: "OEBPS/ch2.xhtml" }
  ];
  window.__EPUB_HTML__ = {
    "OEBPS/toc.xhtml": '<html><body><h1>目录</h1><ul><li><a href="ch1.xhtml">第一章</a></li><li><a href="ch2.xhtml#sec">第二章</a></li></ul></body></html>',
    "OEBPS/ch1.xhtml": '<html><body><h1>第一章</h1><p>第一章正文</p>' + new Array(60).join('<p>长内容，用于滚动。</p>') + '</body></html>',
    "OEBPS/ch2.xhtml": '<html><body><h1>第二章</h1><h2 id="sec">第二节</h2><p>第二章正文</p>' + new Array(60).join('<p>长内容，用于滚动。</p>') + '</body></html>'
  };
  window.__EPUB_REQS__ = [];
  var winProxy = {
    innerSize: function () { return Promise.resolve({ width: 1132, height: 700 }); },
    outerSize: function () { return Promise.resolve({ width: 1132, height: 700 }); },
    scaleFactor: function () { return Promise.resolve(1); },
    isMaximized: function () { return Promise.resolve(false); },
    setSize: function () { return Promise.resolve(); }, center: function () { return Promise.resolve(); },
    show: function () { return Promise.resolve(); }, setFocus: function () { return Promise.resolve(); },
    onResized: function () { return Promise.resolve(function () {}); },
    onCloseRequested: function () { return Promise.resolve(function () {}); },
    onMoved: function () { return Promise.resolve(function () {}); },
    setTitle: function () { return Promise.resolve(); }, destroy: function () { return Promise.resolve(); }
  };
  window.__TAURI__ = {
    core: {
      invoke: function (cmd, args) {
        args = args || {};
        if (cmd === "get_initial_file") return Promise.resolve(null);
        if (cmd === "read_config") return Promise.resolve(window.__CONFIG__);
        if (cmd === "write_config") { window.__CONFIG__ = args.content; return Promise.resolve(null); }
        if (cmd === "get_app_version") return Promise.resolve("1.1.8");
        if (cmd === "get_platform") return Promise.resolve("windows");
        if (cmd === "load_signatures") return Promise.resolve("[]");
        if (cmd === "list_supported_files") return Promise.resolve(files);
        if (cmd === "list_directory") return Promise.resolve([]);
        if (cmd === "open_file") return Promise.resolve(FILES[args.path] || Promise.reject(new Error("no such file")));
        if (cmd === "read_file_base64") return Promise.resolve({ kind: "pdf", data: "JVBERi0=" });
        if (cmd === "save_file_bytes") return Promise.resolve(null);
        if (cmd === "open_epub") return Promise.resolve({ chapters: window.__EPUB_CHAPTERS__ });
        if (cmd === "get_epub_chapter") {
          window.__EPUB_REQS__.push(args.href);
          return Promise.resolve({ html: window.__EPUB_HTML__[args.href] || "<p>missing</p>" });
        }
        return Promise.resolve(null);
      },
      convertFileSrc: function (p) { return p; }
    },
    event: { listen: function () { return Promise.resolve(function () {}); }, emit: function () { return Promise.resolve(); } },
    dialog: {
      open: function () { return Promise.resolve(null); },
      save: function () { return Promise.resolve("D:/doc/副本.pdf"); },
      message: function () { return Promise.resolve(null); },
      ask: function () { return Promise.resolve(false); }
    },
    window: { getCurrentWindow: function () { return winProxy; }, PhysicalSize: function (w, h) { this.width = w; this.height = h; } }
  };
})();
</script>
<script src="vendor/pdfjs/pdf.min.js"></script>
${mode === "pdf" ? PDF_STUB : `${mode === "pdfbm" ? PDF_FAKE_LIB : ""}<script src="pdf.js"></script>`}
<script src="vendor/pdf-lib/pdf-lib.min.js"></script>
<script src="vendor/highlight.min.js"></script>
<script src="vendor/marked.min.js"></script>
<script src="vendor/turndown.js"></script>
<script src="vendor/mermaid.min.js"></script>
<script src="vendor/katex/katex.min.js"></script>
<script src="tooltip.js"></script>
<script src="pdf-cache.js"></script>
<script src="vendor/reveal/reveal.js"></script>
<script src="vendor/cm6.min.js"></script>
<script src="cm6-adapter.js"></script>
<script src="diff.js"></script>
<script src="pretty-html.js"></script>
<script src="app.js"></script>
<script>
(function () {
  function $(id) { return document.getElementById(id); }
  function wait(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function tabs() { return Array.prototype.slice.call(document.querySelectorAll("#tab-list .tab")); }
  function cfg() { try { return JSON.parse(window.__CONFIG__ || "{}"); } catch (e) { return {}; } }
  function clickTab(name) {
    var t = tabs().filter(function (el) { return (el.querySelector(".tab-label") || {}).textContent === name; })[0];
    if (t) t.click();
    return !!t;
  }
  function snapshot() {
    var a = tabs().filter(function (el) { return el.classList.contains("active"); })[0];
    return {
      active: a ? (a.querySelector(".tab-label") || {}).textContent : "",
      tabs: tabs().map(function (el) { return (el.querySelector(".tab-label") || {}).textContent; }),
      pdfRootHidden: $("pdf-root").classList.contains("hidden"),
      pdfToolbarHidden: $("pdf-toolbar").classList.contains("hidden"),
      pdfStatusBarHidden: $("pdf-status-bar").classList.contains("hidden"),
      pdfPages: $("pdf-pages").children.length,
      pdfPageInfo: $("pdf-page-info").textContent,
      pdfBmItems: $("pdf-bookmark-list").children.length,
      epubRootHidden: $("epub-root").classList.contains("hidden"),
      epubTitle: $("epub-title").textContent,
      epubBmItems: $("epub-bookmark-list").children.length,
      editorWrapDisplay: $("editor-wrap").style.display,
      toolbarHidden: $("toolbar").classList.contains("hidden"),
      filePath: $("file-path").textContent,
      cfgBookmarks: cfg().viewerBookmarks || {},
      cfgPositions: cfg().viewerPositions || {},
    };
  }
  setTimeout(async function () {
    var R = { steps: [], assert: {} };
    try {
      for (var k = 0; k < 40 && !tabs().length; k++) await wait(100);
      await wait(250);
      R.steps.push(Object.assign({ label: "initial" }, snapshot()));
      if (MODE === "pdf") {
        await window.PDFApp.saveAs();
        await wait(80);
        R.steps.push(Object.assign({ label: "afterSaveAs" }, snapshot()));
        // 立刻关闭「另存为」新标签
        document.querySelector("#tab-list .tab.active .tab-close").click();
        await wait(250);
        var s = Object.assign({ label: "afterClose" }, snapshot());
        R.steps.push(s);
        // 再切到 Markdown 标签，验证 PDF 页面渲染不残留在下一个标签页
        document.querySelectorAll("#tab-list .tab")[0].click();
        await wait(200);
        var m = Object.assign({ label: "afterSwitchToMd" }, snapshot());
        R.steps.push(m);
        R.assert = {
          savedTabOpened: R.steps[1].tabs.indexOf("副本.pdf") >= 0 && R.steps[1].active === "副本.pdf",
          prevPdfRebuilt: s.active === "原.pdf" && !s.pdfRootHidden && s.pdfPages === 1 && s.filePath === "D:/doc/原.pdf",
          noPdfResidue: m.pdfRootHidden && m.pdfToolbarHidden && m.pdfStatusBarHidden && m.pdfPages === 0,
          editorRestored: m.editorWrapDisplay === "" && !m.toolbarHidden && m.filePath === "D:/doc/甲.md",
          noErrors: window.__PAGE_ERRORS__.length === 0,
        };
      } else if (MODE === "epub") {
        var link = $("epub-content").shadowRoot.querySelector('a[href="ch1.xhtml"]');
        R.linkHref = link ? link.getAttribute("href") : null;
        if (link) link.click();
        await wait(250);
        var s = Object.assign({ label: "afterTocLink" }, snapshot());
        R.steps.push(s);
        R.assert = {
          linkKeptRelative: R.linkHref === "ch1.xhtml",
          jumpedToChapter: window.__EPUB_REQS__.indexOf("OEBPS/ch1.xhtml") >= 0 && s.epubTitle === "第一章",
          stayedInEpub: !s.epubRootHidden && s.pdfRootHidden && s.filePath === "D:/doc/书.epub",
          noErrors: window.__PAGE_ERRORS__.length === 0,
        };
      } else if (MODE === "pdfbm") {
        clickTab("原.pdf");
        await wait(500);
        var jump = $("pdf-page-jump");
        jump.value = "3";
        jump.dispatchEvent(new Event("change", { bubbles: true }));
        await wait(300);
        $("pdf-bookmark-add").click();
        await wait(150);
        var bm = Object.assign({ label: "afterBookmark" }, snapshot());
        R.steps.push(bm);
        // 切走再切回，验证位置记忆与书签持久化
        clickTab("甲.md");
        await wait(200);
        clickTab("原.pdf");
        await wait(700);
        var back = Object.assign({ label: "afterReopen" }, snapshot());
        R.steps.push(back);
        // 先跳回第 1 页，再点书签项，验证书签跳转
        jump.value = "1";
        jump.dispatchEvent(new Event("change", { bubbles: true }));
        await wait(250);
        var item = $("pdf-bookmark-list").querySelector(".pdf-bookmark-label");
        if (item) item.click();
        await wait(300);
        var jumped = Object.assign({ label: "afterBookmarkJump" }, snapshot());
        R.steps.push(jumped);
        R.assert = {
          bookmarkAdded: bm.pdfBmItems === 1 && (bm.cfgBookmarks["D:/doc/原.pdf"] || [])[0].page === 3,
          positionSaved: bm.cfgPositions["D:/doc/原.pdf"] && bm.cfgPositions["D:/doc/原.pdf"].page === 3,
          positionRestored: back.pdfPageInfo === "3 / 5" && back.pdfBmItems === 1,
          bookmarkJump: jumped.pdfPageInfo === "3 / 5",
          noErrors: window.__PAGE_ERRORS__.length === 0,
        };
      } else if (MODE === "epubexit") {
        clickTab("书.epub");
        await wait(400);
        var before = Object.assign({ label: "beforeExit" }, snapshot());
        R.steps.push(before);
        $("epub-close").click();
        await wait(400);
        var after = Object.assign({ label: "afterExit" }, snapshot());
        R.steps.push(after);
        R.assert = {
          epubOpened: before.active === "书.epub" && !before.epubRootHidden,
          tabClosed: after.tabs.indexOf("书.epub") < 0 && after.tabs.length === 1,
          nextTabActive: after.active === "甲.md" && after.editorWrapDisplay === "" && !after.toolbarHidden,
          epubHidden: after.epubRootHidden && after.filePath === "D:/doc/甲.md",
          noErrors: window.__PAGE_ERRORS__.length === 0,
        };
      } else if (MODE === "epubbm") {
        clickTab("书.epub");
        await wait(400);
        var tocItems = document.querySelectorAll("#epub-toc-list .epub-toc-item");
        if (tocItems[2]) tocItems[2].click();   // 第二章
        await wait(300);
        $("epub-bookmark-add").click();
        await wait(150);
        var bm = Object.assign({ label: "afterBookmark" }, snapshot());
        R.steps.push(bm);
        // 切走再切回，验证位置记忆与书签持久化
        clickTab("甲.md");
        await wait(200);
        clickTab("书.epub");
        await wait(600);
        var back = Object.assign({ label: "afterReopen" }, snapshot());
        R.steps.push(back);
        // 先切第一章，再点书签项，验证书签跳转
        var toc2 = document.querySelectorAll("#epub-toc-list .epub-toc-item");
        if (toc2[1]) toc2[1].click();
        await wait(250);
        var item = $("epub-bookmark-list").querySelector(".epub-bookmark-label");
        if (item) item.click();
        await wait(300);
        var jumped = Object.assign({ label: "afterBookmarkJump" }, snapshot());
        R.steps.push(jumped);
        R.assert = {
          bookmarkAdded: bm.epubBmItems === 1 && (bm.cfgBookmarks["D:/doc/书.epub"] || [])[0].href === "OEBPS/ch2.xhtml",
          positionSaved: bm.cfgPositions["D:/doc/书.epub"] && bm.cfgPositions["D:/doc/书.epub"].href === "OEBPS/ch2.xhtml",
          positionRestored: back.epubTitle === "第二章" && back.epubBmItems === 1,
          bookmarkJump: jumped.epubTitle === "第二章",
          noErrors: window.__PAGE_ERRORS__.length === 0,
        };
      }
    } catch (e) { R.fatal = String(e && e.stack || e); }
    document.documentElement.setAttribute("data-diag", JSON.stringify(R));
  }, 250);
})();
</script>`;
  return html.replace(/<\/body>/i, inject + "\n</body>");
}

http.createServer(function (req, res) {
  const u = new URL(req.url, "http://127.0.0.1:" + PORT);
  if (u.pathname === "/probe.html") {
    res.writeHead(200, { "Content-Type": "text/html;charset=utf-8" });
    res.end(buildPage(u.searchParams.get("mode") || "pdf"));
    return;
  }
  const p = path.join(root, u.pathname.replace(/^\/+/, ""));
  if (fs.existsSync(p) && fs.statSync(p).isFile()) {
    res.writeHead(200, { "Content-Type": TYPES[path.extname(p)] || "application/octet-stream" });
    res.end(fs.readFileSync(p));
  } else {
    res.writeHead(404); res.end("not found: " + p);
  }
}).listen(PORT, "127.0.0.1", function () { console.log("viewerdiag on " + PORT); });
