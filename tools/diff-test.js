/* diff.js 的单测：node tools/diff-test.js
   覆盖：相同 / 改行 / 增行 / 删行 / 末尾换行 / CRLF / 空格 / 超大兜底 / HTML 转义 / 行号单调 */
const D = require("../src/diff.js");

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; return; }
  fail++;
  console.log("FAIL " + name + (extra !== undefined ? "  -> " + JSON.stringify(extra) : ""));
}
function eq(name, got, want) { ok(name, JSON.stringify(got) === JSON.stringify(want), { got, want }); }

// 1. 完全相同
let r = D.buildRows("a\nb\nc", "a\nb\nc");
eq("identical.rows", r.rows.length, 3);
eq("identical.stats", r.stats, { added: 0, removed: 0, changed: 0, same: 3 });
ok("identical.allEq", r.rows.every(x => x.t === "eq"));

// 2. 单行修改 → mod + 行内标记
r = D.buildRows("hello world\nsecond", "hello there\nsecond");
eq("mod.count", r.rows.filter(x => x.t === "mod").length, 1);
eq("mod.stats", r.stats, { added: 1, removed: 1, changed: 1, same: 1 });
ok("mod.leftHasDelSpan", /cmp-chg-del/.test(r.rows[0].lhtml), r.rows[0].lhtml);
ok("mod.rightHasInsSpan", /cmp-chg-ins/.test(r.rows[0].rhtml), r.rows[0].rhtml);

// 3. 插入行
r = D.buildRows("a\nc", "a\nb\nc");
eq("ins.stats", r.stats, { added: 1, removed: 0, changed: 0, same: 2 });
eq("ins.types", r.rows.map(x => x.t), ["eq", "ins", "eq"]);
eq("ins.bNo", r.rows[1].bn, 2);
eq("ins.aNoNull", r.rows[1].an, null);

// 4. 删除行
r = D.buildRows("a\nb\nc", "a\nc");
eq("del.stats", r.stats, { added: 0, removed: 1, changed: 0, same: 2 });
eq("del.types", r.rows.map(x => x.t), ["eq", "del", "eq"]);
eq("del.lNo", r.rows[1].an, 2);

// 5. 末尾换行不产生假差异
eq("trailingNewline.rows", D.buildRows("a\nb\n", "a\nb").rows.length, 2);
eq("emptyVsEmpty.rows", D.buildRows("", "").rows.length, 0);

// 6. CRLF 与 LF 等价
eq("crlf.rows", D.buildRows("a\r\nb", "a\nb").rows.map(x => x.t), ["eq", "eq"]);

// 7. 空白差异算真差异（不做静默归一）
eq("spaceDiff.types", D.buildRows("a b", "a  b").rows.map(x => x.t), ["mod"]);

// 8. 整段替换：3 删 3 增 → 配对成 3 个 mod
r = D.buildRows("1\n2\n3\nx", "4\n5\n6\nx");
eq("blockReplace.stats", r.stats, { added: 3, removed: 3, changed: 3, same: 1 });

// 9. 删多于增：多出的行独立成 del
r = D.buildRows("1\n2\n3\nx", "4\nx");
eq("delMore.types", r.rows.map(x => x.t), ["mod", "del", "del", "eq"]);

// 10. 超大文档走兜底，不崩且数量正确
const big1 = Array.from({ length: 6000 }, (_, i) => "line " + i).join("\n");
const big2 = big1.replace("line 3000", "LINE 3000");
r = D.buildRows(big1, big2);
ok("big.rowsCount", r.rows.length === 6000, r.rows.length);
ok("big.noCrash", r.stats.removed >= 1 && r.stats.added >= 1, r.stats);

// 11. HTML 转义：原文含标签不能变成真节点
r = D.buildRows("<b>x</b>", "<i>x</i>");
// 改动行会按字符切成多段，转义检查看「尖括号是否全部实体化」而不是连续子串
ok("escape.left", r.rows[0].lhtml.indexOf("&lt;") >= 0 && r.rows[0].lhtml.indexOf("&gt;") >= 0,
  r.rows[0].lhtml);
ok("escape.noRawTag", !/<b>|<i>/.test(r.rows[0].lhtml + r.rows[0].rhtml));

// 12. 空行渲染成 &nbsp; 保持行高
r = D.buildRows("a\n\nb", "a\n\nb");
ok("emptyLineNbsp", r.rows[1].lhtml === "&nbsp;", r.rows[1].lhtml);

// 13. 行号单调不减（并排视图不错位的前提）
r = D.buildRows("a\nb\nc\nd", "a\nB\nc\nD\ne");
let an = 0, bn = 0, mono = true;
r.rows.forEach(x => {
  if (x.an !== null) { if (x.an <= an) mono = false; an = x.an; }
  if (x.bn !== null) { if (x.bn <= bn) mono = false; bn = x.bn; }
});
ok("lineNoMonotonic", mono, { an, bn });

// 14. 每行两侧至少有一边有内容（配对不丢行）
ok("noEmptyRow", r.rows.every(x => x.an !== null || x.bn !== null));

// 15. 覆盖行数守恒：左侧总行数 = 原文件行数，右侧 = 新文件行数
const aLines = D.splitLines("a\nb\nc\nd"), bLines = D.splitLines("a\nB\nc\nD\ne");
r = D.buildRows("a\nb\nc\nd", "a\nB\nc\nD\ne");
eq("leftCount", r.rows.filter(x => x.an !== null).length, aLines.length);
eq("rightCount", r.rows.filter(x => x.bn !== null).length, bLines.length);

// 16. charDiff 长行退化不 O(n·m) 爆掉
const longA = "x".repeat(2000), longB = "y".repeat(2000);
const seg = D.charDiff(longA, longB);
eq("charDiffLong.len", seg.length, 2);

console.log("diff-test: PASS " + pass + " / FAIL " + fail);
process.exit(fail ? 1 : 0);
