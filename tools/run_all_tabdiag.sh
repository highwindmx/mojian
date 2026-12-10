#!/bin/sh
# 跑全部 tabdiag 场景，输出每个场景的断言通过数
OUT="$1"
: > "$OUT"
for m in multi single settings typeset readmeprobe textwidth notecolor pdf fav encoding saveasenc backuprestore mdgutter features cm6live gutteralign workdir workdirnarrow compare findv2 statusbar prettyhtml pasteimage codehl jsonc mdsavejson cm6off cm6probe hardbreak gutterdiag tabkey tasklist; do
  sh tools/run_tabdiag.sh "$m" > tools/_one.json 2>/dev/null
  python3 - "$m" "$OUT" <<'PY'
import sys, json, io
mode, out = sys.argv[1], sys.argv[2]
try:
    d = json.loads(io.open('tools/_one.json', encoding='utf-8').read())
except Exception as e:
    line = json.dumps({"mode": mode, "error": "no diag"})
    io.open(out, 'a', encoding='utf-8').write(line + "\n")
    print(mode, "ERROR")
    sys.exit()
a = d.get("assert") or d.get("checks") or {}
if not isinstance(a, dict) or not a:
    # 有些场景把断言放在 detail/checks 里
    a = d.get("checks") or {}
ok = sum(1 for v in a.values() if v is True)
bad = [k for k, v in a.items() if v is not True]
io.open(out, 'a', encoding='utf-8').write(json.dumps({"mode": mode, "ok": ok, "total": len(a), "bad": bad}, ensure_ascii=False) + "\n")
print(mode, ok, "/", len(a), ("FAIL:" + ",".join(bad)) if bad else "")
PY
done
