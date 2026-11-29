import { EditorState, Compartment, EditorSelection } from "@codemirror/state";
import {
  EditorView, ViewPlugin, lineNumbers, highlightActiveLine, highlightActiveLineGutter,
  keymap, drawSelection, highlightSpecialChars
} from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import {
  syntaxHighlighting, defaultHighlightStyle, bracketMatching,
  indentOnInput, foldGutter, foldKeymap, indentUnit
} from "@codemirror/language";
import { searchKeymap, highlightSelectionMatches } from "@codemirror/search";
import { autocompletion, completionKeymap, closeBrackets, closeBracketsKeymap } from "@codemirror/autocomplete";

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
    return { line: line.number, col: pos - line.from };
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
    for (let n = l1; n <= l2; n++) {
      const line = this.view.state.doc.line(n);
      const from = line.from + Math.min(c1, line.length);
      const to = line.from + Math.min(c2, line.length);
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

// 墨笺用自研 #line-gutter（与渲染侧统一规格），故提供无行号版扩展集
const gutterExtensions = [lineNumbers(), highlightActiveLineGutter(), foldGutter()];
const editorExtensions = [
  highlightSpecialChars(),
  history(),
  drawSelection(),
  indentOnInput(),
  syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
  bracketMatching(),
  closeBrackets(),
  autocompletion(),
  mojianRectSelection,
  highlightActiveLine(),
  highlightSelectionMatches(),
  markdown(),
  EditorState.tabSize.of(4),
  EditorState.allowMultipleSelections.of(true),  // 矩形选区需要多段同时选中
  indentUnit.of("    "),
  keymap.of([
    ...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap,
    ...historyKeymap, ...completionKeymap, indentWithTab
  ])
];

window.CM6 = {
  EditorState, EditorView, Compartment, EditorSelection, markdown, mojianRectSelection,
  baseExtensions: gutterExtensions.concat(editorExtensions),
  noGutterExtensions: editorExtensions
};
