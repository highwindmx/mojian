import { EditorState, Compartment, EditorSelection, countColumn, findColumn } from "@codemirror/state";
import {
  EditorView, ViewPlugin, lineNumbers, highlightActiveLine, highlightActiveLineGutter,
  keymap, drawSelection, highlightSpecialChars
} from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, indentLess } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import {
  syntaxHighlighting, defaultHighlightStyle, bracketMatching,
  indentOnInput, foldGutter, foldKeymap, indentUnit,
  LanguageDescription, LanguageSupport, StreamLanguage, HighlightStyle
} from "@codemirror/language";
import { tags as T } from "@lezer/highlight";
import { searchKeymap, highlightSelectionMatches } from "@codemirror/search";
import { autocompletion, completionKeymap, closeBrackets, closeBracketsKeymap } from "@codemirror/autocomplete";
import { javascript } from "@codemirror/lang-javascript";
import { python } from "@codemirror/lang-python";
import { json } from "@codemirror/lang-json";
import { css } from "@codemirror/lang-css";
import { html } from "@codemirror/lang-html";
import { sql } from "@codemirror/lang-sql";
import { shell } from "@codemirror/legacy-modes/mode/shell";

/* 矩形（列）选区：不依赖 CM6 原生 Alt+拖（Windows 上 Alt 常被系统/输入法截获）。
 * 触发：Ctrl+Shift+拖，或「列选」按钮进入模式后直接拖；按钮状态由 app.js 同步到 window。
 * 用 posAtCoords 逐行算列，dispatch 多段选区，复制/剪切/删除走 CM6 原生多选区处理。 */
const mojianRectSelection = ViewPlugin.fromClass(class {
  constructor(view) {
    this.view = view;
    this.drag = null;
    this.down = this.down.bind(this);
    this.move = this.move.bind(this);
    this.up = this.up.bind(this);
    const doc = view.contentDOM.ownerDocument;
    view.contentDOM.addEventListener("mousedown", this.down, true);
    doc.addEventListener("mousemove", this.move);
    doc.addEventListener("mouseup", this.up);
  }
  byKey(e) {
    return e.button === 0 && (window.__MOJIAN_COL_MODE__ || (e.ctrlKey && e.shiftKey) || e.altKey);
  }
  cell(e) {
    const pos = this.view.posAtCoords({ x: e.clientX, y: e.clientY }, false);
    if (pos == null) return null;
    const line = this.view.state.doc.lineAt(pos);
    // 列号必须是「Tab 展开后的视觉列」，不能是字符索引：
    // 4 个空格 = 4 列，1 个 Tab 也 = tabSize(4) 列；若按字符索引跨行复用，
    // 36 行（\t基线转移…）会整体前移 3 列，选中「移与基」而非「基线转」。
    return { line: line.number, col: countColumn(line.text, this.view.state.tabSize, pos - line.from) };
  }
  down(e) {
    if (!this.byKey(e)) return;
    const a = this.cell(e);
    if (!a) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    this.drag = { a: a, b: a };
    window.__CM6_COL_HITS__ = (window.__CM6_COL_HITS__ || 0) + 1;
    this.apply();
  }
  move(e) {
    window.__CM6_RECT_MOVES__ = (window.__CM6_RECT_MOVES__ || 0) + 1;
    if (!this.drag || e.buttons === 0) return;
    const b = this.cell(e);
    if (!b) return;
    e.preventDefault();
    this.drag.b = b;
    this.apply();
  }
  up() { this.drag = null; }
  apply() {
    const d = this.drag;
    if (!d) return;
    const l1 = Math.min(d.a.line, d.b.line), l2 = Math.max(d.a.line, d.b.line);
    const c1 = Math.min(d.a.col, d.b.col), c2 = Math.max(d.a.col, d.b.col);
    const ranges = [];
    const tabSize = this.view.state.tabSize;
    for (let n = l1; n <= l2; n++) {
      const line = this.view.state.doc.line(n);
      // 反向换算：视觉列 → 该行字符索引。每行独立换算，Tab / 空格缩进自动对齐。
      const from = line.from + findColumn(line.text, c1, tabSize);
      const to = line.from + findColumn(line.text, c2, tabSize);
      if (to > from) ranges.push(EditorSelection.range(from, to));
    }
    window.__CM6_RECT_DIAG__ = { l1: l1, l2: l2, c1: c1, c2: c2, n: ranges.length };
    if (ranges.length) {
      this.view.dispatch({ selection: EditorSelection.create(ranges, ranges.length - 1) });
    }
  }
  destroy() {
    const doc = this.view.contentDOM.ownerDocument;
    this.view.contentDOM.removeEventListener("mousedown", this.down, true);
    doc.removeEventListener("mousemove", this.move);
    doc.removeEventListener("mouseup", this.up);
  }
});

/* Markdown fenced code 内按语言着色：只带常用语言，不引 language-data 全量包（体积可控）。
 * alias 与常见写法对齐（```js / ```py / ```sh）。未识别的语言回落为纯文本。 */
const mdCodeLanguages = [
  LanguageDescription.of({ name: "JavaScript", alias: ["js", "jsx", "mjs", "cjs"], support: javascript({ jsx: true }) }),
  LanguageDescription.of({ name: "TypeScript", alias: ["ts", "tsx"], support: javascript({ jsx: true, typescript: true }) }),
  LanguageDescription.of({ name: "Python", alias: ["py"], support: python() }),
  LanguageDescription.of({ name: "JSON", alias: [], support: json() }),
  LanguageDescription.of({ name: "CSS", alias: ["scss", "less"], support: css() }),
  LanguageDescription.of({ name: "HTML", alias: ["xml", "svg", "vue"], support: html() }),
  LanguageDescription.of({ name: "SQL", alias: [], support: sql() }),
  LanguageDescription.of({ name: "Bash", alias: ["sh", "shell", "zsh"], // StreamLanguage 必须包进 LanguageSupport：Markdown 嵌套解析器读 support.language.parser，
  // 直接传 StreamLanguage 会在 ```bash 围栏处抛 "Cannot read properties of undefined (reading 'parser')"。
  support: new LanguageSupport(StreamLanguage.define(shell)) })
];

/* 墨笺配色：CM6 默认 defaultHighlightStyle 太淡（用户实测「看不到明显颜色」），
 * 改成高对比 token 配色 + 关键字/函数加粗；与渲染侧 hljs 主题同一思路。 */
const mojianHighlight = HighlightStyle.define([
  { tag: [T.keyword, T.controlKeyword, T.moduleKeyword, T.operatorKeyword], color: "#b91c1c", fontWeight: "600" },
  { tag: [T.string, T.special(T.string)], color: "#005a9e" },
  { tag: [T.number, T.bool, T.null, T.atom], color: "#0b6b3a", fontWeight: "600" },
  { tag: [T.function(T.variableName), T.function(T.propertyName), T.definition(T.variableName)], color: "#7c3aed", fontWeight: "600" },
  { tag: [T.typeName, T.className, T.namespace], color: "#b45309" },
  { tag: [T.propertyName, T.attributeName], color: "#0369a1" },
  { tag: [T.variableName], color: "#0f766e" },
  { tag: [T.comment], color: "#6b7280", fontStyle: "italic" },
  { tag: [T.heading], color: "#1d4ed8", fontWeight: "700" },
  { tag: [T.strong], fontWeight: "700" },
  { tag: [T.emphasis], fontStyle: "italic" },
  { tag: [T.link, T.url], color: "#2563eb", textDecoration: "underline" },
  { tag: [T.monospace], color: "#b91c1c" }
]);

// 语言按文件类型切换：纯文本必须走无语言模式，否则 Markdown 会把「空行 + 4 空格/Tab 缩进」
// 当成缩进代码块，命中 T.monospace 的红色高亮（记事.txt 33–40 行就是这么变红的）。
const langCompartment = new Compartment();
const markdownLanguage = markdown({ codeLanguages: mdCodeLanguages });
const plainLanguage = [];
// .json 文件源码栏用真正的 JSON 语法：套 Markdown 会把根数组的 [ ... ] 当成链接，
// 整段染成蓝字加下划线。
const jsonLanguage = json();

// Tab 键：在光标处插入「Tab 宽度」对应的空格（或制表符，按前端设置），
// 取代 indentWithTab 的整行缩进行为；缩进文本由 app.js 的 tabIndent() 提供。
function insertTabIndent(view) {
  var text = typeof window.__MOJIAN_TAB_TEXT__ === "function"
    ? window.__MOJIAN_TAB_TEXT__()
    : "    ";
  view.dispatch(view.state.replaceSelection(text));
  return true;
}

// 墨笺用自研 #line-gutter（与渲染侧统一规格），故提供无行号版扩展集
const gutterExtensions = [lineNumbers(), highlightActiveLineGutter(), foldGutter()];
const editorExtensions = [
  highlightSpecialChars(),
  history(),
  drawSelection(),
  indentOnInput(),
  syntaxHighlighting(mojianHighlight),
  syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
  bracketMatching(),
  closeBrackets(),
  autocompletion(),
  mojianRectSelection,
  highlightActiveLine(),
  highlightSelectionMatches(),
  langCompartment.of(markdownLanguage),
  EditorState.tabSize.of(4),
  EditorState.allowMultipleSelections.of(true),  // 矩形选区需要多段同时选中
  indentUnit.of("    "),
  keymap.of([
    ...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap,
    ...historyKeymap, ...completionKeymap,
    // Tab 只在光标处插入缩进（按「Tab 宽度」补空格 / 或制表符），不再用 indentWithTab 整行右移
    { key: "Tab", run: insertTabIndent },
    { key: "Shift-Tab", run: indentLess }
  ])
];

window.CM6 = {
  EditorState, EditorView, Compartment, EditorSelection, countColumn, findColumn, markdown, mojianRectSelection,
  mdCodeLanguages: mdCodeLanguages.map(function (d) { return d.name; }),
  langCompartment: langCompartment,
  markdownLanguage: markdownLanguage,
  plainLanguage: plainLanguage,
  jsonLanguage: jsonLanguage,
  baseExtensions: gutterExtensions.concat(editorExtensions),
  noGutterExtensions: editorExtensions
};
