#!/usr/bin/env python3
"""
把 BoardUI 自托管的 Inter / JetBrains Mono latin 子集再削一刀，好内联进 HTML。

原始文件从 boardui.com 取回（见 src/boardui.ts 顶部注释），已经是 latin 子集，
但仍带全套标点和扩展拉丁，73KB + 40KB base64 后接近 152KB。
这里只留实际用到的字形，两个都保住 fvar 轴（Inter wght 100-900 / JB 100-800），
所以一个 @font-face 就能覆盖 400/500/600/700 四档，不用为每档单独内联一份。

中文不进子集 —— 交给 PingFang SC 等系统栈，内联中文会让文件涨到 MB 级。
"""
import base64
import os
import sys

from fontTools import subset

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# 页面实际出现的 latin 字形：数字、判定符号、token 名里的下划线、单位斜杠等
CHARS = (
    "0123456789/.:%·—–-+()[]{}<>#$&*,;!?'\"|"
    "abcdefghijklmnopqrstuvwxyz"
    "ABCDEFGHIJKLMNOPQRSTUVWXYZ_ "
)

JOBS = [
    ("public/fonts/inter-latin.woff2", "out/subset/inter.woff2", "Inter"),
    ("public/fonts/jetbrains-latin.woff2", "out/subset/jb.woff2", "JetBrains Mono"),
]


def main() -> int:
    os.makedirs(os.path.join(ROOT, "out/subset"), exist_ok=True)
    for src, out, name in JOBS:
        src_p, out_p = os.path.join(ROOT, src), os.path.join(ROOT, out)
        if not os.path.exists(src_p):
            print(f"FAIL  缺少源字体 {src}", file=sys.stderr)
            return 1
        opts = subset.Options()
        opts.flavor = "woff2"
        opts.desubroutinize = True
        # tnum/zero 必须留：表格数字要等宽 + 斜杠零，这是仪表盘数字不抖的前提
        opts.layout_features = ["kern", "liga", "tnum", "zero", "calt"]
        opts.name_IDs = ["*"]
        opts.notdef_outline = True
        font = subset.load_font(src_p, opts)
        sub = subset.Subsetter(options=opts)
        sub.populate(text=CHARS)
        sub.subset(font)
        subset.save_font(font, out_p, opts)
        raw = os.path.getsize(out_p)
        b64 = len(base64.b64encode(open(out_p, "rb").read()))
        print(f"OK    {name}: {os.path.getsize(src_p)} → {raw} bytes (base64 {b64})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
