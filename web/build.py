#!/usr/bin/env python3
"""把 src/ 內聯成 dist/<俱樂部>/index.html 與 admin/index.html；config.js 與 supabase.js 另外放（不內聯）。"""
import pathlib, re, shutil

root = pathlib.Path(__file__).resolve().parent
src = root / "src"
shell = (src / "shell.html").read_text(encoding="utf-8")

def page(app, base):
    html = re.sub(r"<!--INLINE:([\w.\-]+)-->", lambda m: (src / m.group(1)).read_text(encoding="utf-8").rstrip(), shell)
    return html.replace("__APP__", app).replace("__BASE__", base)

for cfg in sorted((root / "config").glob("*.js")):
    out = root / "dist" / cfg.stem
    (out / "admin").mkdir(parents=True, exist_ok=True)
    (out / "vendor").mkdir(exist_ok=True)
    (out / "index.html").write_text(page("site", ""), encoding="utf-8")
    (out / "admin" / "index.html").write_text(page("admin", "../"), encoding="utf-8")
    shutil.copy(cfg, out / "config.js")
    shutil.copy(root / "vendor" / "supabase.js", out / "vendor" / "supabase.js")
    (out / "bg").mkdir(exist_ok=True)
    for f in (root / "bg").glob("*.webp"): shutil.copy(f, out / "bg" / f.name)
    print("built", out.relative_to(root))
