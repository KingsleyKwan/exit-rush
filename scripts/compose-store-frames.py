#!/usr/bin/env python3
"""Compose App Store marketing frames for Exit Rush (逼落車).

Top-game style: multi-layer overlapping Preview frames —
gameplay wash → brand wash → atmosphere → floating tilted phone →
caption ribbon (overlaps phone top) → accent chips → footer.
Outputs 1320×2868 for iPhone 6.9\".

Usage:
  python3 scripts/compose-store-frames.py
"""
from __future__ import annotations

import math
import random
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageEnhance, ImageFilter, ImageFont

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

# Alternating phone tilt by frame index (degrees)
TILTS = (3.0, -2.5, 3.0, -2.5, 2.0, -3.0)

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


def rounded_mask(size, radius: int) -> Image.Image:
    m = Image.new("L", size, 0)
    ImageDraw.Draw(m).rounded_rectangle(
        [0, 0, size[0] - 1, size[1] - 1], radius=radius, fill=255
    )
    return m


def cover_crop(im: Image.Image, tw: int, th: int, scale: float = 1.15) -> Image.Image:
    """Scale-up then center-crop to fill tw×th (soft edges via overscale)."""
    w, h = im.size
    target_w, target_h = int(tw * scale), int(th * scale)
    r = max(target_w / w, target_h / h)
    nw, nh = int(w * r), int(h * r)
    im = im.resize((nw, nh), Image.Resampling.LANCZOS)
    x0 = (nw - tw) // 2
    y0 = (nh - th) // 2
    return im.crop((x0, y0, x0 + tw, y0 + th))


def gameplay_wash(shot: Image.Image) -> Image.Image:
    """Heavily blurred + darkened full-canvas crop of the gameplay shot."""
    wash = cover_crop(shot.convert("RGB"), W, H, scale=1.18)
    wash = wash.filter(ImageFilter.GaussianBlur(radius=36))
    wash = ImageEnhance.Brightness(wash).enhance(0.62)
    wash = ImageEnhance.Color(wash).enhance(0.95)
    wash = ImageEnhance.Contrast(wash).enhance(1.08)

    # Soft radial vignette via numpy (gentler — keep wash readable)
    ys = np.linspace(0, H - 1, H, dtype=np.float32)
    xs = np.linspace(0, W - 1, W, dtype=np.float32)
    xx, yy = np.meshgrid(xs, ys)
    cx, cy = W / 2.0, H * 0.48
    max_d = math.hypot(W * 0.55, H * 0.55)
    d = np.sqrt((xx - cx) ** 2 + (yy - cy) ** 2) / max_d
    vig = np.clip((d - 0.45) * 200.0, 0, 200).astype(np.uint8)
    vig_im = Image.fromarray(vig, mode="L")
    dark = Image.new("RGB", (W, H), (10, 14, 22))
    wash = Image.composite(dark, wash, vig_im)
    return wash.convert("RGBA")


def brand_wash(c1, c2, alpha: int = 150) -> Image.Image:
    """Semi-transparent vertical brand gradient + soft center falloff."""
    t = np.linspace(0, 1, H, dtype=np.float32)[:, None]  # (H,1)
    r = c1[0] + (c2[0] - c1[0]) * t
    g = c1[1] + (c2[1] - c1[1]) * t
    b = c1[2] + (c2[2] - c1[2]) * t

    ys = np.linspace(0, H - 1, H, dtype=np.float32)
    xs = np.linspace(0, W - 1, W, dtype=np.float32)
    xx, yy = np.meshgrid(xs, ys)
    cx, cy = W / 2.0, H * 0.42
    dist = np.sqrt((xx - cx) ** 2 + (yy - cy) ** 2) / (W * 0.9)
    k = np.clip(dist * 0.4, 0.0, 1.0)

    rr = np.clip(r * (1 - k * 0.2), 0, 255)
    gg = np.clip(g * (1 - k * 0.2), 0, 255)
    bb = np.clip(b * (1 - k * 0.2), 0, 255)
    aa = np.clip(alpha * (0.85 + 0.15 * (1 - k)), 0, 255)

    arr = np.stack(
        [rr.astype(np.uint8), gg.astype(np.uint8), bb.astype(np.uint8), aa.astype(np.uint8)],
        axis=-1,
    )
    # Broadcast r,g,b columns across width
    if arr.shape[1] == 1:
        arr = np.broadcast_to(arr, (H, W, 4)).copy()
    # Fix: r,g,b were (H,1) broadcast against k (H,W) — arr should already be (H,W,4)
    return Image.fromarray(arr, mode="RGBA")


def soft_orb(cx: int, cy: int, radius: int, color_a: tuple) -> Image.Image:
    blob = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    ImageDraw.Draw(blob).ellipse(
        [cx - radius, cy - radius, cx + radius, cy + radius], fill=color_a
    )
    return blob.filter(ImageFilter.GaussianBlur(radius=max(8, int(radius * 0.45))))


def atmosphere_behind(idx: int, accent) -> Image.Image:
    """Soft orbs, gold dust, diagonal slabs — sits behind the phone."""
    layer = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    rng = random.Random(42 + idx)

    orbs = [
        (160, 380, 300, HCR_RED + (48,)),
        (1180, 520, 240, GOLD + (38,)),
        (200, 2100, 320, accent + (40,)),
        (1100, 2400, 280, HCR_RED + (34,)),
        (660, 1600, 200, GOLD + (28,)),
        (900, 1100, 160, HCR_RED + (22,)),
    ]
    for cx, cy, r, fill in orbs:
        layer = Image.alpha_composite(layer, soft_orb(cx, cy, r, fill))

    d = ImageDraw.Draw(layer)
    for _ in range(55):
        x = rng.randint(40, W - 40)
        y = rng.randint(200, H - 120)
        s = rng.randint(2, 6)
        a = rng.randint(40, 110)
        d.ellipse([x, y, x + s, y + s], fill=GOLD + (a,))

    slab = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    sd = ImageDraw.Draw(slab)
    pts = [
        (-100, 700 + idx * 40),
        (W + 80, 420 + idx * 30),
        (W + 80, 580 + idx * 30),
        (-100, 900 + idx * 40),
    ]
    sd.polygon(pts, fill=HCR_RED + (48,))
    pts2 = [
        (-80, 1900 - idx * 20),
        (W + 60, 1550 - idx * 25),
        (W + 60, 1630 - idx * 25),
        (-80, 2020 - idx * 20),
    ]
    sd.polygon(pts2, fill=GOLD + (32,))
    slab = slab.filter(ImageFilter.GaussianBlur(radius=18))
    layer = Image.alpha_composite(layer, slab)
    return layer


def atmosphere_front(idx: int) -> Image.Image:
    """Thin ribbons / dust that pass slightly in front of the phone."""
    layer = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    ribbon_l = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    rd = ImageDraw.Draw(ribbon_l)
    y_off = 80 * (idx % 3)
    pts = [
        (W * 0.55, 1450 + y_off),
        (W + 40, 1180 + y_off),
        (W + 40, 1235 + y_off),
        (W * 0.55, 1510 + y_off),
    ]
    rd.polygon(pts, fill=GOLD + (55,))
    pts_r = [
        (W * 0.72, 780 - idx * 15),
        (W + 20, 620 - idx * 10),
        (W + 20, 655 - idx * 10),
        (W * 0.72, 820 - idx * 15),
    ]
    rd.polygon(pts_r, fill=HCR_RED + (58,))
    ribbon_l = ribbon_l.filter(ImageFilter.GaussianBlur(radius=6))
    layer = Image.alpha_composite(layer, ribbon_l)

    d = ImageDraw.Draw(layer)
    rng = random.Random(99 + idx)
    for _ in range(18):
        x = rng.randint(int(W * 0.15), int(W * 0.85))
        y = rng.randint(700, 2200)
        s = rng.randint(3, 7)
        d.ellipse([x, y, x + s, y + s], fill=GOLD + (rng.randint(70, 140),))
    return layer


def drop_shadow(size, radius=56, blur=40, opacity=200) -> Image.Image:
    pad = blur * 3
    canvas = Image.new("RGBA", (size[0] + pad * 2, size[1] + pad * 2), (0, 0, 0, 0))
    ImageDraw.Draw(canvas).rounded_rectangle(
        [pad, pad + 14, pad + size[0], pad + size[1] + 18],
        radius=radius,
        fill=(0, 0, 0, opacity),
    )
    return canvas.filter(ImageFilter.GaussianBlur(blur))


def build_phone(
    shot: Image.Image,
    scale: float = 0.80,
    radius: int = 52,
    crop_top: float = 0.0,
    crop_bottom: float = 0.0,
    tilt: float = 0.0,
) -> Image.Image:
    """Phone device with gold bezel; optional slight tilt."""
    w, h = shot.size
    shot = shot.crop((0, int(h * crop_top), w, int(h * (1 - crop_bottom))))
    tw = int(W * scale)
    th = int(shot.size[1] * (tw / shot.size[0]))
    shot = shot.resize((tw, th), Image.Resampling.LANCZOS)

    bezel = 14
    fw, fh = tw + bezel * 2, th + bezel * 2
    frame = Image.new("RGBA", (fw, fh), (0, 0, 0, 0))
    fd = ImageDraw.Draw(frame)
    fd.rounded_rectangle([0, 0, fw - 1, fh - 1], radius=radius + 8, fill=(12, 16, 24, 255))
    fd.rounded_rectangle(
        [2, 2, fw - 3, fh - 3], radius=radius + 6, outline=GOLD + (230,), width=3
    )
    mask = rounded_mask((tw, th), radius)
    shot_rgba = shot.convert("RGBA")
    shot_rgba.putalpha(mask)
    frame.alpha_composite(shot_rgba, (bezel, bezel))

    sh = drop_shadow((fw, fh), radius=radius + 8, blur=40, opacity=200)
    pad = 80
    pack_w = max(sh.size[0], fw) + pad * 2
    pack_h = max(sh.size[1], fh) + pad * 2
    pack = Image.new("RGBA", (pack_w, pack_h), (0, 0, 0, 0))
    sx = (pack_w - sh.size[0]) // 2
    sy = (pack_h - sh.size[1]) // 2 + 6
    pack.alpha_composite(sh, (sx, sy))
    fx = (pack_w - fw) // 2
    fy = (pack_h - fh) // 2
    pack.alpha_composite(frame, (fx, fy))

    if abs(tilt) > 0.05:
        pack = pack.rotate(tilt, resample=Image.Resampling.BICUBIC, expand=True)
    return pack


def ribbon(draw: ImageDraw.ImageDraw, text: str, cy: int, font) -> tuple[int, int]:
    """Draw caption ribbon; returns (y0, y1) of ribbon bounds."""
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
    draw.polygon([(p[0] + 3, p[1] + 5) for p in pts], fill=(10, 10, 20, 200))
    draw.polygon(pts, fill=HCR_RED + (255,))
    draw.line([pts[0], pts[1]], fill=GOLD + (255,), width=4)
    draw.line([pts[3], pts[4]], fill=GOLD + (255,), width=4)
    tx = (W - tw) // 2 - bbox[0]
    ty = y0 + (rh - th) // 2 - bbox[1]
    draw.text((tx, ty), text, font=font, fill=WHITE)
    return y0, y0 + rh


def accent_chips(base: Image.Image, idx: int, lang: str) -> None:
    """1–2 small side chips; never over phone center."""
    d = ImageDraw.Draw(base)
    font = load_font(FONT_BOLD, 28)
    if lang == "zh":
        variants = [
            [("香城", HCR_RED), ("Rush", GOLD)],
            [("香城", HCR_RED)],
            [("Lv.↑", GOLD), ("香城", HCR_RED)],
            [("開技", GOLD)],
            [("角色", HCR_RED)],
            [("100關", GOLD), ("香城", HCR_RED)],
        ]
    else:
        variants = [
            [("HCR", HCR_RED), ("Rush", GOLD)],
            [("HCR", HCR_RED)],
            [("Lv.↑", GOLD), ("HCR", HCR_RED)],
            [("Skills", GOLD)],
            [("Casts", HCR_RED)],
            [("100 Lv", GOLD), ("HCR", HCR_RED)],
        ]
    chips = variants[idx % len(variants)][:2]
    positions = [(W - 48, 520), (48, H - 220)]
    for i, (label, color) in enumerate(chips):
        px, py = positions[i]
        bbox = d.textbbox((0, 0), label, font=font)
        tw, th = bbox[2] - bbox[0], bbox[3] - bbox[1]
        pad_x, pad_y = 18, 10
        rw, rh = tw + pad_x * 2, th + pad_y * 2
        x0 = px - rw if px > W // 2 else px
        y0 = py
        d.rounded_rectangle(
            [x0, y0, x0 + rw, y0 + rh],
            radius=rh // 2,
            fill=(12, 16, 24, 200),
            outline=color + (220,),
            width=2,
        )
        d.text(
            (x0 + pad_x - bbox[0], y0 + pad_y - bbox[1]),
            label,
            font=font,
            fill=WHITE,
        )


def make_one(cfg, lang: str = "zh", frame_idx: int = 0) -> Path:
    title, sub = cfg["zh"] if lang == "zh" else cfg["en"]
    out_dir = OUT_ZH if lang == "zh" else OUT_EN
    out_dir.mkdir(parents=True, exist_ok=True)

    shot = Image.open(SRC / cfg["src"]).convert("RGB")
    zs = cfg.get("zoom_sides", 0) or 0
    if zs:
        sw, sh = shot.size
        shot = shot.crop((int(sw * zs), 0, int(sw * (1 - zs)), sh))

    # 1) Gameplay wash
    canvas = gameplay_wash(shot)

    # 2) Brand wash
    canvas = Image.alpha_composite(
        canvas, brand_wash(cfg["bg"][0], cfg["bg"][1], alpha=110)
    )

    # 3a) Atmosphere behind
    canvas = Image.alpha_composite(
        canvas, atmosphere_behind(frame_idx, cfg["bg"][1])
    )

    # Header
    icon = Image.open(ICON).convert("RGBA").resize((96, 96), Image.Resampling.LANCZOS)
    icon.putalpha(rounded_mask((96, 96), 22))
    canvas.alpha_composite(icon, (48, 56))
    d = ImageDraw.Draw(canvas)
    d.text(
        (160, 72),
        "逼落車" if lang == "zh" else "Exit Rush",
        font=load_font(FONT_BOLD, 42),
        fill=WHITE,
    )
    d.text(
        (160, 118),
        "香城鐵路 · 非港鐵項目" if lang == "zh" else "HCR · fiction, not affiliated",
        font=load_font(FONT_REG, 28),
        fill=SOFT,
    )

    # 4) Phone (tilted, stronger shadow) — high enough for ribbon overlap
    tilt = TILTS[frame_idx % len(TILTS)]
    phone = build_phone(
        shot,
        scale=0.80,
        crop_top=cfg["crop"][0],
        crop_bottom=cfg["crop"][1],
        tilt=tilt,
    )
    # Place so VISIBLE phone top sits under ribbon (~y=255) for ~60–90px overlap
    ob = phone.getbbox() or (0, 0, phone.size[0], phone.size[1])
    visible_top_target = 205  # ribbon bottom ~353 → ~60–90px overlap
    phone_paste_y = visible_top_target - ob[1]
    px = (W - phone.size[0]) // 2
    canvas.alpha_composite(phone, (px, phone_paste_y))

    # 3b) Atmosphere in front (true overlap)
    canvas = Image.alpha_composite(canvas, atmosphere_front(frame_idx))

    # 5) Caption ribbon overlapping phone top
    d = ImageDraw.Draw(canvas)
    _y0, ribbon_bottom = ribbon(
        d, title, 290, load_font(FONT_BOLD, 92 if lang == "zh" else 78)
    )
    sub_font = load_font(FONT_REG, 40 if lang == "zh" else 36)
    bbox = d.textbbox((0, 0), sub, font=sub_font)
    sub_x = (W - (bbox[2] - bbox[0])) // 2 - bbox[0]
    sub_y = ribbon_bottom + 22
    d.text((sub_x + 2, sub_y + 2), sub, font=sub_font, fill=(0, 0, 0, 160))
    d.text((sub_x, sub_y), sub, font=sub_font, fill=SOFT)

    # 6) Accent chips
    accent_chips(canvas, frame_idx, lang)

    # 7) Footer
    tip = "真實玩法畫面 · 粵語／繁中" if lang == "zh" else "Real gameplay · EN + 繁中"
    foot = load_font(FONT_REG, 30)
    bbox = d.textbbox((0, 0), tip, font=foot)
    d.text(
        ((W - (bbox[2] - bbox[0])) // 2, H - 70),
        tip,
        font=foot,
        fill=(180, 190, 210, 200),
    )

    path = out_dir / f"{cfg['stem']}.jpg"
    canvas.convert("RGB").save(path, quality=92, optimize=True)
    print("wrote", path)
    return path


def main() -> None:
    for i, cfg in enumerate(FRAMES):
        make_one(cfg, "zh", frame_idx=i)
        make_one(cfg, "en", frame_idx=i)


if __name__ == "__main__":
    main()
