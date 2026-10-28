#!/usr/bin/env python3
"""Compose App Store marketing frames for Exit Rush (逼落車).

Top-game style: brand gradient + bold caption ribbon + floating phone inset
with real gameplay. Outputs 1320×2868 for iPhone 6.9\".

Usage:
  python3 scripts/compose-store-frames.py
"""
from __future__ import annotations

import math
import os
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / "store/screenshots/iphone-6.9"
OUT_ZH = ROOT / "store/screenshots/framed/zh-Hant"
OUT_EN = ROOT / "store/screenshots/framed/en-US"
ICON = ROOT / "store/app-icon-1024.png"
FONT_BOLD = "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc"
FONT_REG = "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc"

W, H = 1320, 2868
NAVY = (18, 28, 48)
HCR_RED = (196, 32, 48)
GOLD = (242, 194, 48)
SOFT = (230, 236, 245)
WHITE = (255, 255, 255)

FRAMES = [
    # Story order after Creative/PR: ACTION hook → core → shove → skills → chars → finale
    {
        "stem": "01-hook",
        "src": "01-hook.jpg",
        "zh": ("落車啦！", "唔好俾人逼返入去"),
        "en": ("GET OFF NOW", "Don't get shoved back in"),
        "crop": (0.055, 0.06),
        "bg": (NAVY, (90, 20, 30)),
        "zoom_sides": 0.04,
    },
    {
        "stem": "02-core",
        "src": "02-core.jpg",
        "zh": ("十秒逃出", "車廂迫爆 · 推開人群"),
        "en": ("10-SECOND EXIT", "Packed car — shove through"),
        "crop": (0.055, 0.02),
        "bg": (NAVY, (20, 50, 70)),
        "zoom_sides": 0.0,
    },
    {
        "stem": "03-shove",
        "src": "03-shove.jpg",
        "zh": ("推開先至走", "門一開就衝"),
        "en": ("SHOVE. THEN EXIT", "Doors open — go"),
        "crop": (0.055, 0.10),
        "bg": ((24, 36, 28), NAVY),
        "zoom_sides": 0.10,
    },
    {
        "stem": "04-skills",
        "src": "04-skills.jpg",
        "zh": ("越推越勁", "加點開技"),
        "en": ("STRONGER EVERY EXIT", "Spend points · unlock skills"),
        "crop": (0.055, 0.0),
        "bg": ((40, 20, 60), NAVY),
        "zoom_sides": 0.0,
    },
    {
        "stem": "05-chars",
        "src": "05-chars.jpg",
        "zh": ("邊個落車最叻？", "自選玩法 · 已解鎖角色"),
        "en": ("WHO EXITS FIRST?", "Pick a playstyle · owned casts"),
        "crop": (0.055, 0.0),
        "bg": ((20, 40, 50), NAVY),
        "zoom_sides": 0.0,
    },
    {
        "stem": "06-finale",
        "src": "06-finale.jpg",
        "zh": ("100關 · 撐過夜晚車", "終章夜景"),
        "en": ("100 LEVELS · NIGHT TRAIN", "Finale night run"),
        "crop": (0.055, 0.05),
        "bg": ((70, 25, 20), NAVY),
        "zoom_sides": 0.06,
    },
]


def load_font(path: str, size: int) -> ImageFont.FreeTypeFont:
    return ImageFont.truetype(path, size=size)


def gradient_bg(w: int, h: int, c1, c2) -> Image.Image:
    im = Image.new("RGB", (w, h), c1)
    px = im.load()
    cx, cy = w / 2, h * 0.45
    for y in range(h):
        t = y / (h - 1)
        r = int(c1[0] + (c2[0] - c1[0]) * t)
        g = int(c1[1] + (c2[1] - c1[1]) * t)
        b = int(c1[2] + (c2[2] - c1[2]) * t)
        for x in range(w):
            d = math.hypot(x - cx, y - cy) / (w * 0.85)
            k = max(0.0, min(1.0, d * 0.35))
            px[x, y] = (
                max(0, int(r * (1 - k * 0.25))),
                max(0, int(g * (1 - k * 0.25))),
                max(0, int(b * (1 - k * 0.25))),
            )
    return im


def rounded_mask(size, radius: int) -> Image.Image:
    m = Image.new("L", size, 0)
    ImageDraw.Draw(m).rounded_rectangle([0, 0, size[0] - 1, size[1] - 1], radius=radius, fill=255)
    return m


def drop_shadow(size, radius=48, blur=28, opacity=160) -> Image.Image:
    pad = blur * 3
    canvas = Image.new("RGBA", (size[0] + pad * 2, size[1] + pad * 2), (0, 0, 0, 0))
    ImageDraw.Draw(canvas).rounded_rectangle(
        [pad, pad + 8, pad + size[0], pad + size[1] + 8], radius=radius, fill=(0, 0, 0, opacity)
    )
    return canvas.filter(ImageFilter.GaussianBlur(blur))


def ribbon(draw: ImageDraw.ImageDraw, text: str, cy: int, font) -> int:
    bbox = draw.textbbox((0, 0), text, font=font)
    tw, th = bbox[2] - bbox[0], bbox[3] - bbox[1]
    pad_x, pad_y = 48, 22
    rw, rh = tw + pad_x * 2, th + pad_y * 2
    x0 = (W - rw) // 2
    y0 = cy - rh // 2
    notch = 28
    pts = [
        (x0 + notch, y0),
        (x0 + rw - notch, y0),
        (x0 + rw, y0 + rh // 2),
        (x0 + rw - notch, y0 + rh),
        (x0 + notch, y0 + rh),
        (x0, y0 + rh // 2),
    ]
    draw.polygon([(p[0] + 3, p[1] + 5) for p in pts], fill=(10, 10, 20))
    draw.polygon(pts, fill=HCR_RED)
    draw.line([pts[0], pts[1]], fill=GOLD, width=4)
    draw.line([pts[3], pts[4]], fill=GOLD, width=4)
    tx = (W - tw) // 2 - bbox[0]
    ty = y0 + (rh - th) // 2 - bbox[1]
    draw.text((tx, ty), text, font=font, fill=WHITE)
    return y0 + rh


def paste_phone(base, shot, top, scale=0.82, radius=52, crop_top=0.0, crop_bottom=0.0):
    w, h = shot.size
    shot = shot.crop((0, int(h * crop_top), w, int(h * (1 - crop_bottom))))
    tw = int(W * scale)
    th = int(shot.size[1] * (tw / shot.size[0]))
    shot = shot.resize((tw, th), Image.Resampling.LANCZOS)
    sh = drop_shadow((tw, th), radius=radius, blur=32, opacity=170)
    base.alpha_composite(sh, ((W - sh.size[0]) // 2, top - 20))
    bezel = 14
    frame = Image.new("RGBA", (tw + bezel * 2, th + bezel * 2), (0, 0, 0, 0))
    fd = ImageDraw.Draw(frame)
    fd.rounded_rectangle([0, 0, frame.size[0] - 1, frame.size[1] - 1], radius=radius + 8, fill=(12, 16, 24, 255))
    fd.rounded_rectangle(
        [2, 2, frame.size[0] - 3, frame.size[1] - 3], radius=radius + 6, outline=GOLD + (220,), width=3
    )
    mask = rounded_mask((tw, th), radius)
    shot_rgba = shot.convert("RGBA")
    shot_rgba.putalpha(mask)
    frame.alpha_composite(shot_rgba, (bezel, bezel))
    base.alpha_composite(frame, ((W - frame.size[0]) // 2, top))
    return top + frame.size[1]


def make_one(cfg, lang: str = "zh") -> Path:
    title, sub = cfg["zh"] if lang == "zh" else cfg["en"]
    out_dir = OUT_ZH if lang == "zh" else OUT_EN
    out_dir.mkdir(parents=True, exist_ok=True)
    bg = gradient_bg(W, H, cfg["bg"][0], cfg["bg"][1]).convert("RGBA")
    overlay = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    od = ImageDraw.Draw(overlay)
    for cx, cy, r, a in [(180, 420, 260, 28), (1100, 2400, 320, 22), (200, 2500, 180, 18), (1000, 600, 140, 16)]:
        od.ellipse([cx - r, cy - r, cx + r, cy + r], fill=HCR_RED + (a,))
    bg = Image.alpha_composite(bg, overlay)

    icon = Image.open(ICON).convert("RGBA").resize((96, 96), Image.Resampling.LANCZOS)
    icon.putalpha(rounded_mask((96, 96), 22))
    bg.alpha_composite(icon, (48, 56))
    d = ImageDraw.Draw(bg)
    d.text((160, 72), "逼落車" if lang == "zh" else "Exit Rush", font=load_font(FONT_BOLD, 42), fill=WHITE)
    d.text(
        (160, 118),
        "香城鐵路 · 非港鐵項目" if lang == "zh" else "HCR · fiction, not affiliated",
        font=load_font(FONT_REG, 28),
        fill=SOFT,
    )

    ribbon_bottom = ribbon(d, title, 280, load_font(FONT_BOLD, 92 if lang == "zh" else 78))
    sub_font = load_font(FONT_REG, 40 if lang == "zh" else 36)
    bbox = d.textbbox((0, 0), sub, font=sub_font)
    d.text(((W - (bbox[2] - bbox[0])) // 2 - bbox[0], ribbon_bottom + 28), sub, font=sub_font, fill=SOFT)

    shot = Image.open(SRC / cfg["src"]).convert("RGB")
    zs = cfg.get("zoom_sides", 0) or 0
    if zs:
        sw, sh = shot.size
        shot = shot.crop((int(sw * zs), 0, int(sw * (1 - zs)), sh))
    paste_phone(bg, shot, ribbon_bottom + 110, crop_top=cfg["crop"][0], crop_bottom=cfg["crop"][1])

    tip = "真實玩法畫面 · 粵語／繁中" if lang == "zh" else "Real gameplay · EN + 繁中"
    foot = load_font(FONT_REG, 30)
    bbox = d.textbbox((0, 0), tip, font=foot)
    d.text(((W - (bbox[2] - bbox[0])) // 2, H - 70), tip, font=foot, fill=(180, 190, 210))

    path = out_dir / f"{cfg['stem']}.jpg"
    bg.convert("RGB").save(path, quality=92, optimize=True)
    print("wrote", path)
    return path


def main() -> None:
    for cfg in FRAMES:
        make_one(cfg, "zh")
        make_one(cfg, "en")


if __name__ == "__main__":
    main()
