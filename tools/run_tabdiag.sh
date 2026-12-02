#!/bin/sh
# 跑 tabdiag 的单个 mode，输出 data-diag JSON
MODE="$1"
EDGE="/c/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"
[ -f "$EDGE" ] || EDGE="/c/Program Files/Microsoft/Edge/Application/msedge.exe"
OUT="/tmp/diag-$MODE.html"
"$EDGE" --headless=new --disable-gpu --no-first-run \
  --user-data-dir="$TEMP/edge-tabdiag-$MODE" --window-size=1560,900 \
  --virtual-time-budget=12000 --dump-dom \
  "http://127.0.0.1:8899/tabdiag.html?mode=$MODE" > "$OUT" 2>/dev/null
python3 - "$OUT" <<'PY'
import sys, re, io, json, html
s = io.open(sys.argv[1], encoding='utf-8', errors='replace').read()
m = re.search(r'data-diag="([^"]*)"', s)
if not m:
    print("NO DIAG"); sys.exit(1)
print(html.unescape(m.group(1)))
PY
