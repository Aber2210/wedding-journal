# -*- coding: utf-8 -*-
"""
古风字体子集化工具（P-05）。

把本机 Windows 字体目录里的源字体切成 woff2 子集，输出到
public/invite/assets/fonts/（文件名保持不变，注入代码零改动）。

用法（需要 Python 3 + fonttools + brotli）：
  pip install fonttools brotli
  python build/subset-fonts.py [--fonts-dir "C:/Users/.../Windows/Fonts"]

字表来源（已随仓库提交，改字表后重跑即可）：
  - build/font-charset-seal.txt   印章字体（chongxi_seal.otf）→ gufeng-seal-min.woff2
  - build/font-charset-poem.txt   诗句字体（篆书/墨趣）      → gufeng-zhuan-min.woff2 / gufeng-moqu-min.woff2

体积目标（W3-3 验收）：印章 < 50KB；开启古风请柬首屏字体总传输较旧版（4.37MB）下降 ≥ 70%。
"""
import argparse
import os
import sys

from fontTools.ttLib import TTFont
from fontTools.subset import Subsetter, Options

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_DIR = os.path.join(ROOT, "public", "invite", "assets", "fonts")
DEFAULT_FONTS = r"C:\Users\Admin\AppData\Local\Microsoft\Windows\Fonts"

# 印章字体的源是繁体码位；把常见简体码位映射到同字形（与旧版 subset.py 一致）
S2T = {
    "龙": "龍", "凤": "鳳", "双": "雙", "梦": "夢", "灯": "燈", "剑": "劍",
    "连": "連", "营": "營", "发": "發", "华": "華", "万": "萬",
    "与": "與", "为": "為", "从": "從", "会": "會", "来": "來",
    "儿": "兒", "风": "風", "飞": "飛", "云": "雲", "无": "無", "乐": "樂",
    "东": "東", "见": "見", "门": "門", "间": "間", "开": "開", "关": "關",
    "时": "時", "结": "結", "缘": "緣", "圆": "圓", "诗": "詩", "语": "語",
    "记": "記", "礼": "禮", "爱": "愛", "恋": "戀", "亲": "親", "庆": "慶",
    "贺": "賀", "愿": "願", "顺": "順", "兴": "興", "长": "長", "禄": "祿",
    "寿": "壽", "联": "聯", "满": "滿", "执": "執", "鸣": "鳴", "并": "並",
    "宁": "寧", "国": "國", "齐": "齊",
}


def read_charset(name):
    path = os.path.join(ROOT, "build", name)
    chars = set()
    with open(path, encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line or line.startswith("#"):
                continue
            chars.update(line)
    chars.discard(" ")
    return chars


def subset_font(src, chars, out_path, s2t=False):
    font = TTFont(src)
    if s2t:
        added = 0
        for table in font["cmap"].tables:
            if not table.isUnicode():
                continue
            for s, t in S2T.items():
                if ord(s) not in table.cmap and ord(t) in table.cmap:
                    table.cmap[ord(s)] = table.cmap[ord(t)]
                    added += 1
        print("  简→繁码位映射：%d 个" % added)
    opts = Options()
    opts.flavor = "woff2"
    opts.notdef_outline = True
    ss = Subsetter(options=opts)
    ss.populate(text="".join(sorted(chars)))
    ss.subset(font)
    font.flavor = "woff2"
    font.save(out_path)
    font.close()
    return os.path.getsize(out_path)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--fonts-dir", default=os.environ.get("GUFENG_FONTS_DIR", DEFAULT_FONTS))
    a = ap.parse_args()
    fd = a.fonts_dir

    seal_chars = read_charset("font-charset-seal.txt")
    for c in list(seal_chars):
        if c in S2T:
            seal_chars.add(S2T[c])
    poem_chars = read_charset("font-charset-poem.txt")

    jobs = [
        ("chongxi_seal.otf", "gufeng-seal-min.woff2", seal_chars, True, 50 * 1024),
        ("JFZSKSealScript_V3.5.ttf", "gufeng-zhuan-min.woff2", poem_chars, False, None),
        ("墨趣古风体.ttf", "gufeng-moqu-min.woff2", poem_chars, False, None),
    ]
    total = 0
    for src_name, out_name, chars, s2t, limit in jobs:
        src = os.path.join(fd, src_name)
        if not os.path.exists(src):
            print("跳过（源字体不存在）：" + src)
            continue
        out = os.path.join(OUT_DIR, out_name)
        size = subset_font(src, chars, out, s2t)
        total += size
        flag = ""
        if limit is not None and size > limit:
            flag = "  ← 超过预算 %dKB" % (limit // 1024)
        print("%-28s %6d 字表 → %7d bytes (%5.1f KB)%s" % (out_name, len(chars), size, size / 1024, flag))
        if limit is not None and size > limit:
            sys.exit(1)
    print("合计 %.1f KB" % (total / 1024))


if __name__ == "__main__":
    main()
