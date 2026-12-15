/* CodeMirror 6 适配器：以无感接口把 #source-view 的编辑内核换成 CM6。
 *
 * 设计要点：
 * - 保留 textarea 节点做几何测量（行号栏/查找/状态栏都读它的 computed style），
 *   视觉上隐藏它，在其上叠加 CM6。app.js 里 ~130 处 value/selection/scroll 访问无需改动。
 * - 不转发 keydown / mousedown：Tab 缩进、矩形选区、复制剪切删除全部交给 CM6 原生；
 *   自研「列选」按钮在 CM6 模式下隐藏。
 * - 只转发 CM6 产生的 input / select / scroll / focus / blur / keyup / mouseup / click，
 *   让状态栏、分栏光标联动、查找侧别继续工作。
 * - 行号仍用自研 #line-gutter（与渲染侧统一规格），CM6 用无行号扩展集。
 * - 禁用开关：localStorage.mojianNoCm6 = "1" 后刷新，回到原生 textarea。
 */
(function () {
  "use strict";
  const CM = window.CM6;
  if (!CM || !CM.EditorView || !CM.Compartment) return;
  try { if (localStorage.getItem("mojianNoCm6") === "1") return; } catch (e) {}

  const ta = document.getElementById("source-view");
  const wrap = document.getElementById("source-view-wrap");
  if (!ta || !wrap) return;

  const wrapComp = new CM.Compartment();
  const roComp = new CM.Compartment();
  let wrapMode = ta.wrap || "soft";
  let readOnly = !!ta.readOnly;
  let suppress = false;
  let cmView = null;

  function wrapExt() { return wrapMode === "off" ? [] : CM.EditorView.lineWrapping; }
  function roExt() { return readOnly ? [CM.EditorState.readOnly.of(true)] : []; }

  const host = document.createElement("div");
  host.id = "cm6-host";
  host.className = "cm6-host";
  wrap.appendChild(host);

  const updateListener = CM.EditorView.updateListener.of(function (u) {
    if (!cmView || suppress) return;
    if (u.docChanged) ta.dispatchEvent(new Event("input", { bubbles: true }));
    if (u.selectionSet) ta.dispatchEvent(new Event("select", { bubbles: true }));
    if (u.focusChanged) ta.dispatchEvent(new Event(u.view.hasFocus ? "focus" : "blur"));
  });

  const extensions = CM.noGutterExtensions.concat([
    wrapComp.of(wrapExt()),
    roComp.of(roExt()),
    updateListener,
    CM.EditorView.domEventHandlers({
      scroll: function () { ta.dispatchEvent(new Event("scroll")); return false; },
      keyup: function (e) {
        ta.dispatchEvent(new KeyboardEvent("keyup", { key: e.key, bubbles: true }));
        return false;
      },
      mouseup: function () { ta.dispatchEvent(new MouseEvent("mouseup", { bubbles: true })); return false; },
      click: function () { ta.dispatchEvent(new MouseEvent("click", { bubbles: true })); return false; }
    })
  ]);

  cmView = new CM.EditorView({ doc: ta.value, parent: host, extensions: extensions });
  ta.style.visibility = "hidden";
  document.body.classList.add("cm6-active");
  window.__CM6_ACTIVE__ = true;
  window.__CM6_VIEW__ = cmView;

  // 超大文档高度预热（FUTO Notes heightMapWarm 方案）：
  // CM6 对视口外的行用「估算行高」，软换行时长行折行后真实高度与估算差巨大
  // （实测 4.7 万行日志 137 万→61 万 px），用户拖滚动条时边滚边测、总高度持续变化 → 滑块脱节。
  // 关键：不能直接写 scrollDOM.scrollTop——CM6 下次 measure 会用滚动锚点把它拉回，视口根本没移动、
  // 等于白测。必须用 EditorView.scrollIntoView() 重设锚点 + 同步 view.measure() 逐段实测。
  // 实测高度一旦写入 height map 会永久保留（只有文档改动那一段才会失效），
  // 所以预热一次后后续滚动不再发生大幅高度修正。
  // 采用 requestIdleCallback / setTimeout 分批，避免一次性长任务卡住 UI。
  let warmToken = 0;
  let warming = false;
  window.__CM6_WARM_HEIGHTS__ = function () {
    if (!cmView || typeof cmView.measure !== "function" || typeof CM.EditorView.scrollIntoView !== "function") return;
    const view = cmView;
    const dom = view.scrollDOM;
    const my = ++warmToken;
    const origin = dom.scrollTop;
    const startH = dom.scrollHeight;
    const docLen = view.state.doc.length;
    warming = true;
    let pos = 0, steps = 0, lastPos = -1;
    const MAX_STEPS = 4000;          // 安全上限：每步推进约一屏，4000 屏足够覆盖任意合理文档
    const BATCH = 12;                // 每个时间片同步测 12 屏，兼顾吞吐与响应
    // 统一用 setTimeout：requestIdleCallback / rAF 在部分 WebView 后台会暂停，导致预热永远跑不完
    function idle(cb) { setTimeout(cb, 0); }
    function batch() {
      if (my !== warmToken) return;  // 被新文档 / 新一轮预热取代
      for (let i = 0; i < BATCH; i++) {
        if (steps >= MAX_STEPS || pos >= docLen) break;
        view.dispatch({ effects: CM.EditorView.scrollIntoView(Math.min(pos, docLen), { y: "start" }) });
        view.measure();
        steps++;
        let nextPos = pos;
        try {
          const vpBottom = dom.scrollTop + dom.clientHeight;
          nextPos = view.lineBlockAtHeight(vpBottom).to;
        } catch (e) { nextPos = docLen; }
        if (nextPos <= pos) nextPos = pos + 1;   // 保证前进，即使某块高于视口
        if (nextPos === lastPos) break;
        lastPos = pos;
        pos = Math.min(nextPos, docLen);
      }
      if (steps >= MAX_STEPS || pos >= docLen || lastPos === pos) {
        // 收敛：回到起点，恢复原滚动位置
        view.dispatch({ effects: CM.EditorView.scrollIntoView(0, { y: "start" }) });
        view.measure();
        if (dom.scrollTop !== origin) { dom.scrollTop = origin; view.measure(); }
        window.__CM6_WARM_INFO__ = { grew: Math.round(dom.scrollHeight - startH), steps: steps, done: true };
        warming = false;
        return;
      }
      idle(batch);
    }
    window.__CM6_WARM_INFO__ = { grew: 0, steps: 0, done: false };
    idle(batch);
  };

  // 按文件类型切语言：纯文本不套 Markdown（否则「空行 + Tab/4 空格缩进」会被当成缩进代码块，
  // 命中 T.monospace 的红色）；JSON 也不套 Markdown（根数组的 [ ... ] 会被解析成链接，
  // 整段渲染成蓝字加下划线），改用真正的 JSON 语法。app.js 在打开/切标签时按 currentFile.kind 发事件。
  document.addEventListener("mojian:filekind", function (e) {
    if (!cmView) return;
    var kind = (e.detail && e.detail.kind) || "markdown";
    var ext;
    if (kind === "json") ext = CM.jsonLanguage || CM.plainLanguage;
    else if (kind === "text") ext = CM.plainLanguage;
    else ext = CM.markdownLanguage;
    cmView.dispatch({ effects: CM.langCompartment.reconfigure(ext) });
  });

  Object.defineProperty(ta, "value", {
    configurable: true,
    get: function () { return cmView.state.doc.toString(); },
    set: function (v) {
      const s = String(v == null ? "" : v);
      suppress = true;
      try {
        cmView.dispatch({ changes: { from: 0, to: cmView.state.doc.length, insert: s } });
      } finally { suppress = false; }
    }
  });

  Object.defineProperty(ta, "selectionStart", {
    configurable: true,
    get: function () {
      const m = cmView.state.selection.main;
      return Math.min(m.anchor, m.head);
    },
    set: function (v) {
      const m = cmView.state.selection.main;
      ta.setSelectionRange(v, Math.max(m.anchor, m.head));
    }
  });
  Object.defineProperty(ta, "selectionEnd", {
    configurable: true,
    get: function () {
      const m = cmView.state.selection.main;
      return Math.max(m.anchor, m.head);
    },
    set: function (v) {
      const m = cmView.state.selection.main;
      ta.setSelectionRange(Math.min(m.anchor, m.head), v);
    }
  });
  ta.setSelectionRange = function (start, end) {
    const max = cmView.state.doc.length;
    const a = Math.max(0, Math.min(max, Number(start) || 0));
    const b = Math.max(a, Math.min(max, end == null ? a : (Number(end) || 0)));
    suppress = true;
    try { cmView.dispatch({ selection: { anchor: a, head: b } }); }
    finally { suppress = false; }
  };

  Object.defineProperty(ta, "scrollTop", {
    configurable: true,
    get: function () { return cmView.scrollDOM.scrollTop; },
    set: function (v) { cmView.scrollDOM.scrollTop = v; }
  });
  Object.defineProperty(ta, "scrollLeft", {
    configurable: true,
    get: function () { return cmView.scrollDOM.scrollLeft; },
    set: function (v) { cmView.scrollDOM.scrollLeft = v; }
  });

  ta.focus = function () { cmView.focus(); };

  Object.defineProperty(ta, "wrap", {
    configurable: true,
    get: function () { return wrapMode; },
    set: function (v) {
      const nv = v === "off" ? "off" : "soft";
      if (nv === wrapMode) return;
      wrapMode = nv;
      cmView.dispatch({ effects: wrapComp.reconfigure(wrapExt()) });
      // 换行开/关都会让 CM6 重新估算所有未测行高 → 大文档必须重预热，否则拖动又脱节。
      // 用 0ms 让 reconfigure 先完成 DOM 更新，再预热。
      if (cmView.state.doc.lines >= 10000) setTimeout(function () { window.__CM6_WARM_HEIGHTS__(); }, 0);
    }
  });
  Object.defineProperty(ta, "readOnly", {
    configurable: true,
    get: function () { return readOnly; },
    set: function (v) {
      const nv = !!v;
      if (nv === readOnly) return;
      readOnly = nv;
      cmView.dispatch({ effects: roComp.reconfigure(roExt()) });
    }
  });
})();
