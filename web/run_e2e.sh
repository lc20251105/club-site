#!/bin/sh
# 一次跑完：建置 → 起本機模擬環境 → 建測試資料 → 全部端對端測試 → 關閉自己開的程序
cd "$(dirname "$0")" || exit 1
export LANG=C.UTF-8
[ -d node_modules/pg ] || npm install --no-audit --no-fund || exit 1
python3 build.py || exit 1
exec node tests/e2e.js "$@"
