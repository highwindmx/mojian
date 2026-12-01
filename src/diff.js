/* =====================================================================
 * diff.js —— 墨笺「比较两个文档」的纯逻辑层（零 DOM，可在 node 里单测）
 *
 * 提供：按行差分（Myers）、左右配对成行、行内字符级差分、HTML 片段生成。
 * 之所以独立成 UMD 模块：doc 对比的边界情况（空行、末尾换行、超长文档）
 * 必须能用 node 逐条断言，而不是靠肉眼看界面。
 * ===================================================================== */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.MojianDiff = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  /** 统一行尾后切行；末尾换行不算一行（避免"最后多一个空行"的假差异） */
  function splitLines(text) {
    var s = String(text == null ? "" : text).replace(/\r\n?/g, "\n");
    if (s === "") return [];
    var lines = s.split("\n");
    if (lines.length && lines[lines.length - 1] === "") lines.pop();
    return lines;
  }

  /** Myers 最短编辑脚本（逐元素），返回 [{op:"equal"|"delete"|"insert", a, b}] */
  function myers(a, b) {
    var N = a.length, M = b.length, MAX = N + M;
    var out = [];
    if (MAX === 0) return out;
    var v = new Map();
    v.set(1, 0);
    var trace = [];
    var done = false, d, k, x, y;
    for (d = 0; d <= MAX && !done; d++) {
      trace.push(new Map(v));
      for (k = -d; k <= d; k += 2) {
        var down = (k === -d) || (k !== d && (v.get(k - 1) || 0) < (v.get(k + 1) || 0));
        x = down ? (v.get(k + 1) || 0) : (v.get(k - 1) || 0) + 1;
        y = x - k;
        while (x < N && y < M && a[x] === b[y]) { x++; y++; }
        v.set(k, x);
        if (x >= N && y >= M) { done = true; break; }
      }
    }
    // 回溯
    x = N; y = M;
    for (var dd = trace.length - 1; dd >= 0; dd--) {
      var vv = trace[dd];
      var kk = x - y;
      var downStep = (kk === -dd) || (kk !== dd && (vv.get(kk - 1) || 0) < (vv.get(kk + 1) || 0));
      var prevK = downStep ? kk + 1 : kk - 1;
      var prevX = vv.get(prevK) || 0;
      var prevY = prevX - prevK;
      while (x > prevX && y > prevY) {
        out.push({ op: "equal", a: x - 1, b: y - 1 });
        x--; y--;
      }
      if (dd > 0) {
        if (downStep) out.push({ op: "insert", a: -1, b: y - 1 });
        else out.push({ op: "delete", a: x - 1, b: -1 });
      }
      x = prevX; y = prevY;
    }
    out.reverse();
    return out;
  }

  /** 超大文档或差异过大时的兜底：掐掉公共前后缀，中间整段替换。
   *  目的只有一个——不因为两份毫无关系的长文档把内存打爆。 */
  function coarseOps(a, b) {
    var pre = 0;
    while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
    var suf = 0;
    while (suf < a.length - pre && suf < b.length - pre &&
           a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
    var ops = [];
    for (var i = 0; i < pre; i++) ops.push({ op: "equal", a: i, b: i });
    for (var i2 = pre; i2 < a.length - suf; i2++) ops.push({ op: "delete", a: i2, b: -1 });
    for (var i3 = pre; i3 < b.length - suf; i3++) ops.push({ op: "insert", a: -1, b: i3 });
    for (var i4 = 0; i4 < suf; i4++) {
      ops.push({ op: "equal", a: a.length - suf + i4, b: b.length - suf + i4 });
    }
    return ops;
  }

  /** 行级差分：先把行映射成整数 id 再比较，避免长行反复比字符串 */
  function diffLines(aLines, bLines) {
    if (aLines.length + bLines.length > 5000) return coarseOps(aLines, bLines);
    var map = new Map(), id = 1;
    function ids(list) {
      var r = new Array(list.length);
      for (var i = 0; i < list.length; i++) {
        var v = map.get(list[i]);
        if (v === undefined) { v = id++; map.set(list[i], v); }
        r[i] = v;
      }
      return r;
    }
    return myers(ids(aLines), ids(bLines));
  }

  function escapeHtml(s) {
    return String(s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  /** 行内字符级差分：仅用于成对的"改动行"，让用户一眼看到哪几个字变了。
   *  行太长时退化为整行替换（避免 O(n·m) 拖死界面）。 */
  function charDiff(a, b) {
    a = String(a || ""); b = String(b || "");
    if (a === b) return [{ t: "=", s: a }];
    if (a.length + b.length > 1200) {
      return [{ t: "-", s: a }, { t: "+", s: b }];
    }
    var ops = myers(a.split(""), b.split("")), out = [], buf = "", bt = null;
    function push(t, ch) {
      if (bt !== t) { if (buf) out.push({ t: bt, s: buf }); buf = ""; bt = t; }
      buf += ch;
    }
    ops.forEach(function (op) {
      if (op.op === "equal") push("=", a[op.a]);
      else if (op.op === "delete") push("-", a[op.a]);
      else push("+", b[op.b]);
    });
    if (buf) out.push({ t: bt, s: buf });
    return out;
  }

  function rowHtml(text, changed) {
    if (text === null || text === undefined) return "";
    if (text === "") return "&nbsp;";
    if (!changed) return escapeHtml(text);
    return changed.map(function (seg) {
      var cls = seg.t === "-" ? "cmp-chg-del" : (seg.t === "+" ? "cmp-chg-ins" : "");
      return cls ? '<span class="' + cls + '">' + escapeHtml(seg.s) + "</span>" : escapeHtml(seg.s);
    }).join("");
  }

  /**
   * 生成左右并排的对比行。
   * @returns {{rows:Array, stats:{added:number, removed:number, changed:number, same:number}}}
   * row: { t:"eq"|"mod"|"del"|"ins", an, bn, lhtml, rhtml, a, b }
   */
  function buildRows(aText, bText) {
    var a = splitLines(aText), b = splitLines(bText);
    var ops = diffLines(a, b);
    var rows = [], pendDel = [], pendIns = [];
    var stats = { added: 0, removed: 0, changed: 0, same: 0 };

    function makeRow(A, B) {
      var t = A && B ? "mod" : (A ? "del" : "ins");
      var row = {
        t: t,
        an: A ? A.no : null,
        bn: B ? B.no : null,
        a: A ? A.text : null,
        b: B ? B.text : null,
        lhtml: "",
        rhtml: ""
      };
      if (t === "mod") {
        var seg = charDiff(A.text, B.text);
        row.lhtml = rowHtml(A.text, seg.filter(function (s) { return s.t !== "+"; }));
        row.rhtml = rowHtml(B.text, seg.filter(function (s) { return s.t !== "-"; }));
        stats.changed++;
      } else if (t === "del") {
        row.lhtml = rowHtml(A.text);
        stats.removed++;
      } else {
        row.rhtml = rowHtml(B.text);
        stats.added++;
      }
      return row;
    }
    function flush() {
      var n = Math.max(pendDel.length, pendIns.length);
      for (var i = 0; i < n; i++) {
        rows.push(makeRow(i < pendDel.length ? pendDel[i] : null,
                          i < pendIns.length ? pendIns[i] : null));
      }
      pendDel = []; pendIns = [];
    }

    ops.forEach(function (op) {
      if (op.op === "equal") {
        flush();
        var A = { no: op.a + 1, text: a[op.a] }, B = { no: op.b + 1, text: b[op.b] };
        rows.push({
          t: "eq", an: A.no, bn: B.no, a: A.text, b: B.text,
          lhtml: rowHtml(A.text), rhtml: rowHtml(B.text)
        });
        stats.same++;
      } else if (op.op === "delete") {
        pendDel.push({ no: op.a + 1, text: a[op.a] });
      } else {
        pendIns.push({ no: op.b + 1, text: b[op.b] });
      }
    });
    flush();

    // 输出侧口径：修改算「+1 / −1」各一次，和编辑器里看到的增删一致
    return {
      rows: rows,
      stats: {
        added: stats.added + stats.changed,
        removed: stats.removed + stats.changed,
        changed: stats.changed,
        same: stats.same
      }
    };
  }

  return {
    splitLines: splitLines,
    diffLines: diffLines,
    charDiff: charDiff,
    buildRows: buildRows,
    escapeHtml: escapeHtml
  };
});
