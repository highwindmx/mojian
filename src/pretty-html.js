/*! 墨笺 · HTML 缩进美化（UMD，零依赖）
 *
 * 把编辑器序列化出的 HTML 片段整理成「块级换行 + 2 空格缩进、行内不拆行」的形态，
 * 供源码栏显示与保存写回使用。
 *
 * 规则：
 *   - 块级元素独占一行；其内容若全部是文本 / 行内元素，则整体保持一行（与 VSCode 一致）
 *   - 行内元素永远不换行，避免 <p><strong>x</strong></p> 被拆成三行
 *   - pre / textarea / script / style / svg 内部原样保留（缩进进不去、也不许动）
 *   - 属性顺序与取值保持解析后的既有形态，不重排、不改写
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.MojianPrettyHtml = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  var VOID = {
    area: 1, base: 1, br: 1, col: 1, embed: 1, hr: 1, img: 1, input: 1,
    link: 1, meta: 1, param: 1, source: 1, track: 1, wbr: 1
  };

  // 内部内容不许动：缩进会改变语义（pre、textarea）或破坏脚本样式
  var RAW = { pre: 1, textarea: 1, script: 1, style: 1, svg: 1 };

  // 行内元素：出现时并入当前行，不单独起行
  var INLINE = {
    a: 1, abbr: 1, b: 1, bdi: 1, bdo: 1, big: 1, br: 1, cite: 1, code: 1, del: 1, dfn: 1,
    em: 1, font: 1, i: 1, img: 1, input: 1, ins: 1, kbd: 1, label: 1, mark: 1, q: 1, s: 1,
    samp: 1, small: 1, span: 1, strike: 1, strong: 1, sub: 1, sup: 1, time: 1, tt: 1, u: 1,
    var: 1, wbr: 1
  };

  function escAttr(v) {
    return String(v)
      .replace(/&/g, "&amp;")
      .replace(/"/g, "&quot;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
  }

  function attrsOf(el) {
    var s = "";
    for (var i = 0; i < el.attributes.length; i++) {
      var a = el.attributes[i];
      s += " " + a.name + '="' + escAttr(a.value) + '"';
    }
    return s;
  }

  /** 把节点摊平成单行文本（行内上下文专用） */
  function serializeInline(node) {
    if (node.nodeType === 3) return String(node.nodeValue || "").replace(/\s+/g, " ");
    if (node.nodeType === 8) return "<!--" + node.nodeValue + "-->";
    if (node.nodeType !== 1) return "";
    var name = node.tagName.toLowerCase();
    var open = "<" + name + attrsOf(node) + ">";
    if (VOID[name]) return open;
    if (RAW[name]) return open + node.innerHTML + "</" + name + ">";
    var inner = "";
    for (var i = 0; i < node.childNodes.length; i++) inner += serializeInline(node.childNodes[i]);
    return open + inner + "</" + name + ">";
  }

  /** 内容里没有块级元素 → 整个元素可以作为一行输出 */
  function isInlineOnly(el) {
    for (var i = 0; i < el.childNodes.length; i++) {
      var n = el.childNodes[i];
      if (n.nodeType === 3 || n.nodeType === 8) continue;
      if (n.nodeType !== 1) continue;
      var name = n.tagName.toLowerCase();
      if (!INLINE[name]) return false;
      if (!isInlineOnly(n)) return false;
    }
    return true;
  }

  function pad(depth, unit) {
    var s = "";
    for (var i = 0; i < depth; i++) s += unit;
    return s;
  }

  function formatChildren(parent, depth, out, unit) {
    var buffer = "";
    function flush() {
      var t = buffer.replace(/\s+/g, " ").trim();
      if (t) out.push(pad(depth, unit) + t);
      buffer = "";
    }
    for (var i = 0; i < parent.childNodes.length; i++) {
      var n = parent.childNodes[i];
      if (n.nodeType === 3) {
        var raw = String(n.nodeValue || "");
        if (!raw.trim()) {
          // 纯空白：行内上下文里保留一个空格，否则丢弃（换行由格式化自己决定）
          if (buffer && raw.indexOf("\n") < 0) buffer += " ";
          continue;
        }
        buffer += raw;
        continue;
      }
      if (n.nodeType === 8) {
        flush();
        out.push(pad(depth, unit) + "<!--" + n.nodeValue + "-->");
        continue;
      }
      if (n.nodeType !== 1) continue;
      var name = n.tagName.toLowerCase();
      if (INLINE[name]) { buffer += serializeInline(n); continue; }

      flush();   // 块级元素必须另起一行
      if (VOID[name]) { out.push(pad(depth, unit) + serializeInline(n)); continue; }
      if (RAW[name]) {
        out.push(pad(depth, unit) + "<" + name + attrsOf(n) + ">");
        var inner = n.innerHTML;
        if (inner.trim()) out.push(inner.replace(/\s+$/, ""));
        out.push(pad(depth, unit) + "</" + name + ">");
        continue;
      }
      if (isInlineOnly(n)) { out.push(pad(depth, unit) + serializeInline(n)); continue; }
      out.push(pad(depth, unit) + "<" + name + attrsOf(n) + ">");
      formatChildren(n, depth + 1, out, unit);
      out.push(pad(depth, unit) + "</" + name + ">");
    }
    flush();
  }

  /** 美化一个 HTML 片段（body 内部内容）。解析失败时原样返回，绝不抛错打断保存。 */
  function prettyHtml(html, indentUnit) {
    if (!html || !String(html).trim()) return "";
    var unit = indentUnit || "  ";
    var doc;
    try {
      doc = new DOMParser().parseFromString("<!doctype html><body>" + html + "</body>", "text/html");
    } catch (e) {
      return String(html);
    }
    var body = doc.body;
    if (!body) return String(html);
    var out = [];
    formatChildren(body, 0, out, unit);
    return out.join("\n");
  }

  return { prettyHtml: prettyHtml, isInlineOnly: isInlineOnly };
});
