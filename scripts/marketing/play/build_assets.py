"""Google Play store graphics for EverThere -> docs/play-store/.

- icon-512.png: the app icon, 512 x 512, from apps/mobile/public/everthere-icon.svg (rendered by sharp, see icon step).
- feature-graphic.png: 1024 x 500.
- screenshots/0N-*.png: 1080 x 1920 phone screenshots (Play allows at most 2:1; the raw phone shots are 2.17:1, so each
  sits on a brand card under a one-line caption).

Run from the repo root:  python scripts/marketing/play/build_assets.py
"""
import io
import subprocess
from pathlib import Path

from fontTools.ttLib import TTFont
from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = Path(__file__).resolve().parents[3]
OUT = ROOT / "docs" / "play-store"
SHOTS = OUT / "screenshots"
FONTS = ROOT / "apps" / "mobile" / "node_modules" / "@fontsource" / "fredoka" / "files"
PHONE = ROOT / "docs" / "notes" / "device-phone"
DEVICE = ROOT / "docs" / "notes" / "device"

INK = (43, 33, 64)
MUTED = (107, 97, 128)
SUN_SOFT = (255, 231, 154)
CREAM = (255, 248, 236)
CORAL = (255, 122, 89)


def fredoka(weight: int, size: int) -> ImageFont.FreeTypeFont:
    """Fredoka from the app's own @fontsource package (woff -> ttf in memory)."""
    f = TTFont(str(FONTS / f"fredoka-latin-{weight}-normal.woff"))
    f.flavor = None
    buf = io.BytesIO()
    f.save(buf)
    buf.seek(0)
    return ImageFont.truetype(buf, size)


def gradient(w: int, h: int, top=SUN_SOFT, bottom=CREAM, stop=0.6) -> Image.Image:
    img = Image.new("RGB", (w, h), bottom)
    d = ImageDraw.Draw(img)
    for y in range(h):
        t = min(1.0, y / (h * stop))
        d.line([(0, y), (w, y)], fill=tuple(round(a + (b - a) * t) for a, b in zip(top, bottom)))
    return img


def rounded(img: Image.Image, r: int) -> Image.Image:
    mask = Image.new("L", img.size, 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, img.width - 1, img.height - 1], r, fill=255)
    out = img.convert("RGBA")
    out.putalpha(mask)
    return out


def shadow(size, r, blur=28, alpha=70, offset=(0, 18)):
    w, h = size
    pad = blur * 3
    s = Image.new("RGBA", (w + 2 * pad, h + 2 * pad), (0, 0, 0, 0))
    ImageDraw.Draw(s).rounded_rectangle([pad, pad, pad + w, pad + h], r, fill=(43, 33, 64, alpha))
    return s.filter(ImageFilter.GaussianBlur(blur)), pad, offset


def centred(d: ImageDraw.ImageDraw, text: str, font, y: int, width: int, fill=INK, spacing=10):
    lines = text.split("\n")
    for line in lines:
        w = d.textlength(line, font=font)
        d.text(((width - w) / 2, y), line, font=font, fill=fill)
        y += font.size + spacing
    return y


SCREENS = [
    ("01-welcome", PHONE / "26c-d-welcome.png", "Be there,\neven when you can't"),
    ("02-live-call", PHONE / "26c-r2-3-live.png", "Your own avatar comforts\nyour child, live"),
    ("03-classroom", PHONE / "26c-a0-roster.png", "Teachers start a call\nin two taps"),
    ("04-reasons", PHONE / "11-reasons.png", "Tell the avatar what's\ngoing on"),
    ("05-session", PHONE / "08-session-detail.png", "Read every session.\nGet told about concerns."),
    ("06-avatar", PHONE / "02-parent-home-sarah.png", "You approve your avatar\nand what it says"),
]


def screenshot(name: str, src: Path, caption: str):
    W, H = 1080, 1920
    card = gradient(W, H)
    d = ImageDraw.Draw(card)
    y = centred(d, caption, fredoka(700, 76), 110, W, spacing=14)
    shot = Image.open(src).convert("RGB")
    sh = H - (y + 60) - 70  # phone height: below the caption, above a bottom margin
    sw = round(sh * shot.width / shot.height)
    shot = shot.resize((sw, sh), Image.LANCZOS)
    r = 54
    phone = rounded(shot, r)
    sdw, pad, (ox, oy) = shadow(phone.size, r)
    x, top = (W - sw) // 2, y + 60
    card.paste(sdw, (x - pad + ox, top - pad + oy), sdw)
    # A thin ink bezel around the screen.
    bez = 10
    frame = Image.new("RGBA", (sw + 2 * bez, sh + 2 * bez), (0, 0, 0, 0))
    ImageDraw.Draw(frame).rounded_rectangle([0, 0, sw + 2 * bez - 1, sh + 2 * bez - 1], r + bez, fill=INK)
    card.paste(frame, (x - bez, top - bez), frame)
    card.paste(phone, (x, top), phone)
    SHOTS.mkdir(parents=True, exist_ok=True)
    card.save(SHOTS / f"{name}.png", optimize=True)


def icon():
    """512 x 512 app icon (Play adds its own rounded mask, so this stays square and full-bleed)."""
    js = (
        "const sharp=require('sharp');"
        f"sharp({str(ROOT / 'apps/mobile/public/everthere-icon.svg')!r},{{density:600}}).resize(512,512)"
        f".flatten({{background:'#FFF8EC'}}).png().toFile({str(OUT / 'icon-512.png')!r}).then(()=>console.log('icon ok'))"
    )
    subprocess.run(["node", "-e", js], cwd=ROOT / "scripts", check=True)


def feature_graphic():
    W, H = 1024, 500
    img = gradient(W, H, stop=1.0)
    d = ImageDraw.Draw(img)
    ic = Image.open(OUT / "icon-512.png").convert("RGB").resize((96, 96), Image.LANCZOS)
    ic = rounded(ic, 24)
    img.paste(ic, (64, 92), ic)
    d.text((178, 104), "EverThere", font=fredoka(700, 64), fill=INK)
    d.text((64, 222), "Be there,\neven when you can't.", font=fredoka(700, 46), fill=INK, spacing=8)
    d.text((64, 350), "A parent's live AI avatar comforts\ntheir child at daycare or at home.", font=fredoka(600, 26), fill=MUTED, spacing=6)
    hero = Image.open(ROOT / "apps/mobile/src/assets/img/onboarding.hero.webp").convert("RGB")
    # The hero is wide: keep its centre (the hug), square, on the right half.
    side = min(hero.width, hero.height)
    left = (hero.width - side) // 2
    hero = hero.crop((left, (hero.height - side) // 2, left + side, (hero.height + side) // 2))
    hh = 420
    hero = rounded(hero.resize((hh, hh), Image.LANCZOS), 40)
    img.paste(hero, (W - hh - 40, (H - hh) // 2), hero)
    img.save(OUT / "feature-graphic.png", optimize=True)


if __name__ == "__main__":
    OUT.mkdir(parents=True, exist_ok=True)
    icon()
    feature_graphic()
    for name, src, caption in SCREENS:
        screenshot(name, src, caption)
    for p in sorted(OUT.rglob("*.png")):
        print(Image.open(p).size, p.relative_to(ROOT))
