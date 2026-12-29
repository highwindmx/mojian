#!/bin/sh
# 跑单个 viewerdiag 场景并打印断言结果
MODE="$1"
EDGE="/c/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"
[ -f "$EDGE" ] || EDGE="/c/Program Files/Microsoft/Edge/Application/msedge.exe"
OUT="$TEMP/edge-viewerdiag-$MODE.html"
"$EDGE" --headless=new --disable-gpu --no-first-run \
  --user-data-dir="$TEMP/edge-viewerdiag-profile-$MODE" --window-size=1560,900 \
  --virtual-time-budget=12000 --dump-dom \
  "http://127.0.0.1:8911/probe.html?mode=$MODE" > "$OUT" 2>/dev/null
python3 - "$OUT" <<'PY'
import sys, re, io, json, html
s = io.open(sys.argv[1], encoding='utf-8', errors='replace').read()
m = re.search(r'data-diag="([^"]*)"', s)
if not m:
    print("NO DIAG"); sys.exit(1)
d = json.loads(html.unescape(m.group(1)))
a = d.get("assert", {})
print(d.get("fatal") or "")
for k, v in a.items():
    print(("PASS " if v else "FAIL ") + k)
print("ALL PASS" if a and all(a.values()) else "FAILED")
PY
