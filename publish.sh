#!/usr/bin/env bash
# 把網站組好放進 docs/（GitHub Pages 的根目錄）。先在 web/config/lc.js、mami.js 填好 Supabase 網址與 anon key。
set -euo pipefail
cd "$(dirname "$0")"
if grep -q "YOUR-PROJECT" web/config/lc.js web/config/mami.js; then echo "請先在 web/config/ 填好 Supabase 網址與 anon key"; exit 1; fi
python3 web/build.py
rm -rf docs/lc docs/mami
cp -r web/dist/lc web/dist/mami docs/
sed -i 's/var OPEN = false;/var OPEN = true;/' docs/index.html
echo "完成：docs/lc、docs/mami 已更新，提交並推送後 GitHub Pages 會自動上線"
