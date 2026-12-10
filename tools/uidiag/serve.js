/* 界面改造无头验证：把真实 src/index.html + app.js 装进 Edge，mock 掉 Tauri 后端，
 * 按 ?mode= 跑一个场景，把断言结果写进 <html data-diag>。
 *
 *   node tools/uidiag/serve.js
 *   msedge --headless=new --disable-gpu --virtual-time-budget=12000 \
 *          --dump-dom "http://127.0.0.1:8898/uidiag.html?mode=htmlimage" | grep -o 'data-diag="[^"]*"'
 *
 * 覆盖：HTML 文档插图 / Markdown 文档插图 / 粘贴图片 / 查找栏结构 /
 *       状态栏「已保存」并入地址区 / 设置「其他」与「关于」页 / 顶部按钮靠右 /
 *       另存为后会话立即落盘。
 */
const http = require("http");
const fs = require("fs");
const path = require("path");

const root = path.resolve(__dirname, "../..");
const PORT = 8898;

const TYPES = {
  ".html": "text/html;charset=utf-8", ".js": "text/javascript",
  ".css": "text/css;charset=utf-8", ".json": "application/json",
  ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf",
  ".png": "image/png", ".jpg": "image/jpeg", ".svg": "image/svg+xml",
};

const PNG_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

const FILES = {
  "D:/文档/甲.md": {
    path: "D:/文档/甲.md", kind: "markdown",
    content: "# 甲文档\n\n这是甲的第一段。\n",
    encoding: "utf-8", bom: "", line_ending: "lf", read_only: false,
  },
  "D:/文档/丙.html": {
    path: "D:/文档/丙.html", kind: "html",
    content: '<!DOCTYPE html><html><head><meta charset="UTF-8"><title>丙</title></head><body><p>丙段落</p></body></html>',
    encoding: "utf-8", bom: "", line_ending: "lf", read_only: false,
  },
};

const TARGET = {
  htmlimage: "D:/文档/丙.html",
  mdimage: "D:/文档/甲.md",
  paste: "D:/文档/甲.md",
  findbar: "D:/文档/甲.md",
  savechip: "D:/文档/甲.md",
  saveasflush: "D:/文档/甲.md",
  settings: "D:/文档/甲.md",
  header: "D:/文档/甲.md",
};

function buildPage(mode) {
  const initial = TARGET[mode] || "D:/文档/甲.md";
  const inject = `
<script>
(function () {
  window.__PAGE_ERRORS__ = [];
  window.addEventListener("error", function (e) {
    window.__PAGE_ERRORS__.push(String(e.message) + " @ " + String(e.filename||"").split("/").pop() + ":" + e.lineno);
  });
  window.addEventListener("unhandledrejection", function (e) {
    window.__PAGE_ERRORS__.push("reject: " + String((e.reason && (e.reason.stack || e.reason.message)) || e.reason));
  });
  var FILES = ${JSON.stringify(FILES)};
  window.__SAVES__ = [];
  window.__CONFIGS__ = [];
  window.__OPENED__ = [];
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
    destroy: function () {
      window.__DESTROYED__ = true;
      window.__CONFIGS_AT_DESTROY__ = window.__CONFIGS__.slice();
      return Promise.resolve();
    }
  };
  window.__TAURI__ = {
    core: {
      invoke: function (cmd, args) {
        args = args || {};
        if (cmd === "get_initial_file") return Promise.resolve(${JSON.stringify(initial)});
        if (cmd === "read_config") return Promise.resolve(JSON.stringify({ openTabs: [] }));
        if (cmd === "write_config") { window.__CONFIGS__.push(args.content); return Promise.resolve(null); }
        if (cmd === "open_file") {
          window.__OPENED__.push(args.path);
          var f = FILES[args.path];
          if (!f) return Promise.reject(new Error("no such file: " + args.path));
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
        if (cmd === "save_file_bytes") { window.__BYTES__ = (window.__BYTES__||[]); window.__BYTES__.push(args); return Promise.resolve({ path: args.path, kind: "png" }); }
        if (cmd === "read_image_base64") return Promise.resolve({ mime: "image/png", data: ${JSON.stringify(PNG_B64)} });
        if (cmd === "save_unsaved_backup") return Promise.resolve("C:/Temp/mojian/unsaved/backup.txt");
        if (cmd === "list_supported_files") return Promise.resolve([]);
        if (cmd === "list_directory") return Promise.resolve([]);
        if (cmd === "get_file_association_state") return Promise.resolve({});
        if (cmd === "load_signatures") return Promise.resolve("[]");
        if (cmd === "get_app_version") return Promise.resolve("1.1.3");
        if (cmd === "open_containing_folder") return Promise.resolve(null);
        if (cmd === "open_config_dir") return Promise.resolve("C:/Users/x/AppData/Roaming/com.maokk.mojian");
        if (cmd === "open_external_url") { window.__OPEN_URL__ = args.url; return Promise.resolve(null); }
        if (cmd === "open_new_instance") return Promise.resolve(null);
        return Promise.resolve(null);
      },
      convertFileSrc: function (p) { return p; }
    },
    event: { listen: function () { return Promise.resolve(function () {}); }, emit: function () { return Promise.resolve(); } },
    dialog: {
      open: function (opts) {
        window.__DIALOG_OPTS__ = opts;
        var f = (opts && opts.filters && opts.filters[0] && opts.filters[0].name) || "";
        if (f.indexOf("图片") >= 0) return Promise.resolve("D:/图/照片.png");
        return Promise.resolve(null);
      },
      save: function (opts) {
        window.__SAVE_DIALOGS__ = (window.__SAVE_DIALOGS__ || 0) + 1;
        return Promise.resolve("D:/文档/甲改.md");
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
<script src="vendor/reveal/reveal.js"></script>
<script src="vendor/cm6.min.js"></script>
<script src="cm6-adapter.js"></script>
<script src="diff.js"></script>
<script src="app.js"></script>
<script>
(function () {
  var MODE = ${JSON.stringify(mode)};
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function q(sel) { return document.querySelector(sel); }
  function txt(sel) { var el = q(sel); return el ? el.textContent.trim() : null; }
  function click(sel) { var el = q(sel); if (!el) return false; el.click(); return true; }
  function pngFile() {
    var bin = atob(${JSON.stringify(PNG_B64)});
    var arr = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    return new File([arr], "shot.png", { type: "image/png" });
  }
  async function run() {
    var R = {};
    var step = "start";
    try {
      step = "boot"; await sleep(900);
      var editor = document.getElementById("editor");
      if (MODE === "htmlimage" || MODE === "mdimage") {
        R.kind = window.__OPENED__[0];
        step = "click-image";
        click('[data-action="image"]');
        await sleep(120);
        R.dialogOpen = !!q("#image-dialog") && q("#image-dialog").open;
        step = "pick";
        click("#image-pick");
        await sleep(200);
        R.pickText = txt("#image-pick");
        step = "ok";
        click("#image-ok");
        await sleep(400);
        step = "inspect";
        var img = editor.querySelector("img");
        R.imgCount = editor.querySelectorAll("img").length;
        R.imgSrcHead = img ? String(img.getAttribute("src")).slice(0, 22) : null;
        R.imgW = img ? img.offsetWidth : 0;
        R.editorLen = editor.innerHTML.length;
        // 保存一次：看写回文件的 HTML 里图片是否还在
        step = "save";
        editor.dispatchEvent(new KeyboardEvent("keydown", { key: "s", ctrlKey: true, bubbles: true, cancelable: true }));
        await sleep(400);
        step = "saved";
        var saved = (window.__SAVES__[0] || {}).content || "";
        R.savedLen = saved.length;
        R.savedHasImg = saved.indexOf("data:image/png") >= 0;
        R.savedHead = saved.slice(0, 220);
      } else if (MODE === "paste") {
        var dt = new DataTransfer();
        dt.items.add(pngFile());
        var ev = new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true });
        var ok = editor.dispatchEvent(ev);
        await sleep(500);
        R.pasteDefaultPrevented = !ok;
        R.imgCount = editor.querySelectorAll("img").length;
        R.bytes = (window.__BYTES__ || []).length;
        R.editorHtml = editor.innerHTML.slice(0, 160);
      } else if (MODE === "findbar") {
        click('[data-action="find"]');
        await sleep(150);
        R.visible = !!q("#find-bar") && !q("#find-bar").classList.contains("hidden");
        R.hasCount = !!q("#find-count");
        R.hasToggle = !!q("#find-replace-toggle");
        var inp = q("#find-input");
        inp.value = "甲";
        inp.dispatchEvent(new Event("input", { bubbles: true }));
        await sleep(200);
        R.countText = txt("#find-count");
        R.rect = q("#find-bar") ? (function (r) { return { top: Math.round(r.top), right: Math.round(window.innerWidth - r.right), w: Math.round(r.width) }; })(q("#find-bar").getBoundingClientRect()) : null;
        R.replaceHidden = q("#find-replace-row") ? q("#find-replace-row").classList.contains("hidden") : null;
        click("#find-replace-toggle");
        await sleep(100);
        R.replaceShown = q("#find-replace-row") ? !q("#find-replace-row").classList.contains("hidden") : null;
      } else if (MODE === "savechip") {
        editor.innerHTML = "<p>改了内容</p>";
        editor.dispatchEvent(new Event("input", { bubbles: true }));
        await sleep(100);
        var kd = new KeyboardEvent("keydown", { key: "s", ctrlKey: true, bubbles: true, cancelable: true });
        editor.dispatchEvent(kd);
        await sleep(400);
        R.saves = window.__SAVES__.length;
        R.pathText = txt("#file-path");
        R.chipText = txt("#save-chip");
        R.chipVisible = !!q("#save-chip") && !q("#save-chip").classList.contains("hidden");
        R.statusText = txt("#status");
        R.toastShown = !!q("#toast") && q("#toast").classList.contains("show");
      } else if (MODE === "saveasflush") {
        click('[data-toolbar-action="saveas"]') || click('[data-action="saveas"]');
        await sleep(500);
        R.saveDialogs = window.__SAVE_DIALOGS__ || 0;
        var last = window.__CONFIGS__[window.__CONFIGS__.length - 1] || "";
        R.configHasNewPath = last.indexOf("甲改.md") >= 0;
        R.configCount = window.__CONFIGS__.length;
        R.tabPath = txt("#file-path");
      } else if (MODE === "settings") {
        click("#toolbar-settings-btn");
        await sleep(150);
        R.tabsText = Array.prototype.map.call(document.querySelectorAll("#tb-tabs .tb-tab"), function (b) { return b.textContent.trim(); }).join("|");
        click('[data-tab="other"]');
        await sleep(120);
        R.otherRows = document.querySelectorAll("#tb-panel-other .setting-row").length;
        R.otherResetBtn = !!q("#tb-reset-defaults");
        click('[data-tab="about"]');
        await sleep(200);
        R.aboutVisible = !!q("#tb-panel-about") && !q("#tb-panel-about").classList.contains("hidden");
        R.aboutText = (txt("#tb-panel-about") || "").replace(/\\s+/g, " ").slice(0, 200);
        R.aboutVersion = txt("#about-version");
        var gh = q("#tb-panel-about [data-href]");
        R.hasGithubLink = !!gh;
        if (gh) { gh.click(); await sleep(100); R.openUrl = window.__OPEN_URL__ || null; }
      } else if (MODE === "header") {
        var s = q("#toolbar-settings-btn"), d = q("#workdir-toggle");
        var w = window.innerWidth;
        R.settingsX = s ? Math.round(s.getBoundingClientRect().left) : -1;
        R.dirX = d ? Math.round(d.getBoundingClientRect().left) : -1;
        R.half = Math.round(w / 2);
        R.bothRight = !!(s && d && s.getBoundingClientRect().left > w / 2 && d.getBoundingClientRect().left > w / 2);
        R.settingsRightmost = !!(s && d && s.getBoundingClientRect().left > d.getBoundingClientRect().left);
      }
      R.pageErrors = window.__PAGE_ERRORS__;
      R.step = step;
    } catch (e) {
      R.fatal = String((e && e.stack) || e);
      R.pageErrors = window.__PAGE_ERRORS__;
      R.step = step;
    }
    document.documentElement.setAttribute("data-diag", JSON.stringify(R));
  }
  run();
})();
</script>
`;
  let html = fs.readFileSync(path.join(root, "src", "index.html"), "utf8");
  html = html.replace(/<script[\s\S]*?<\/script>/gi, "");
  html = html.replace(/<head>/i, '<head>\n<base href="/src/">');
  return html.replace(/<\/body>/i, inject + "\n</body>");
}

http.createServer(function (req, res) {
  const url = decodeURIComponent(req.url.split("?")[0]);
  if (url === "/uidiag.html") {
    const mm = req.url.match(/[?&]mode=(\w+)/);
    res.writeHead(200, { "Content-Type": TYPES[".html"] });
    res.end(buildPage(mm ? mm[1] : "htmlimage"));
    return;
  }
  const file = path.join(root, url);
  fs.readFile(file, function (err, buf) {
    if (err) { res.writeHead(404); res.end("404 " + url); return; }
    res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] || "application/octet-stream" });
    res.end(buf);
  });
}).listen(PORT, "127.0.0.1", function () {
  console.log("uidiag server on http://127.0.0.1:" + PORT + "/uidiag.html");
});
