#!/bin/bash
# ChinaCiv S0 一键自检：覆盖率报告 + 浏览器冒烟（若 Chrome CDP 可用）
set -u
cd "$(dirname "$0")/.."
echo "== 1. verify/check_coverage.py =="
python3 verify/check_coverage.py
COV=$?
echo
echo "== 2. browser smoke (需 headless Chrome @ 9223) =="
if curl -s -m 2 http://127.0.0.1:9223/json/version >/dev/null 2>&1; then
  node tools/browser_smoke.js --cdp-port=9223
  SMOKE=$?
else
  echo "[skip] 9223 无 CDP；启动方式见 README"
  SMOKE=0
fi
echo
[ $COV -eq 0 ] && [ $SMOKE -eq 0 ] && echo "ALL CHECKS PASS" || { echo "CHECKS FAILED (cov=$COV smoke=$SMOKE)"; exit 1; }
