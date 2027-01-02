from __future__ import annotations

import io
import math
import random
import re
import shutil
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient
from PIL import Image, ImageDraw, ImageFont

from app.config import Settings
from app.db import VinylStore
from app.main import create_app
from app.services.barcode import find_barcode
from app.services.media_art import (
    DETECTOR_VERSION,
    LLM_VERSION,
    MAX_PHOTOS,
    MediaArtFetchError,
    MediaArtService,
    find_disc,
    media_art_urls,
)
from app.services.showcase_exporter import ShowcaseExporter, build_showcase_payload


def _untagged(names: list[str]) -> list[str]:
    """File names without the source-key tag, which changes with the gallery."""
    return [re.sub(r"_[0-9a-f]{8}\.jpg$", ".jpg", n) for n in names]


def _jpeg(im: Image.Image) -> bytes:
    out = io.BytesIO()
    im.save(out, "JPEG", quality=92)
    return out.getvalue()


def _record(label: bool, size: int = 300) -> bytes:
    """A black record filling the photo; with a red label at its centre or as a label close-up."""
    im = Image.new("RGB", (size, size), "#d8d4cc")
    draw = ImageDraw.Draw(im)
    c = size / 2

    def disc(r: float, fill: str) -> None:
        draw.ellipse((c - size * r, c - size * r, c + size * r, c + size * r), fill)

    disc(0.48, "#111111")
    if label:
        disc(0.17, "#c0392b")
    else:
        disc(0.48, "#c0392b")
        draw.ellipse((c - 6, c - 6, c + 6, c + 6), "#d8d4cc")
    return _jpeg(im)


def _cover() -> bytes:
    im = Image.new("RGB", (300, 300), "#24476b")
    draw = ImageDraw.Draw(im)
    draw.rectangle((30, 40, 270, 120), "#f0e6d2")
    draw.text((50, 200), "BACK COVER", fill="#ffffff")
    return _jpeg(im)


def _busy_page() -> bytes:
    rng = random.Random(7)
    im = Image.new("RGB", (300, 300), "white")
    draw = ImageDraw.Draw(im)
    for _ in range(500):
        x, y = rng.randrange(300), rng.randrange(300)
        draw.rectangle((x, y, x + rng.randrange(4, 20), y + 3), "black")
    return _jpeg(im)


def test_find_disc_tells_records_labels_and_other_photos_apart():
    whole = find_disc(_record(label=True))
    assert whole is not None and whole.label is not None
    assert abs(whole.face[2] - 0.48) < 0.03
    assert abs(whole.label[2] - 0.17) < 0.03

    close_up = find_disc(_record(label=False))
    assert close_up is not None and close_up.label is None

    assert find_disc(_cover()) is None
    assert find_disc(_busy_page()) is None


def _tray_card(barcode: bool) -> bytes:
    """The back of a CD: a printed tracklist and, in the corner, an EAN-style barcode."""
    im = Image.new("RGB", (600, 470), "#f2efe8")
    draw = ImageDraw.Draw(im)
    for n in range(14):
        draw.text((40, 40 + n * 20), f"{n + 1}. Song Title Number {n + 1}    3:{n:02d}", "#222222")
    draw.text((40, 420), "(P) 2026 Demo Records. All rights reserved.", "#222222")
    if barcode:
        rng = random.Random(13)
        x = 400
        for n in range(59):
            width = 2 * rng.choice((1, 1, 2, 3, 4))
            if n % 2 == 0:
                draw.rectangle((x, 330, x + width - 1, 410), "#111111")
            x += width
        draw.text((400, 414), "0 12345 67890 5", "#111111")
    return _jpeg(im)


def _barcode_close_up() -> bytes:
    """A photo of just the tray card's barcode corner, the bars spanning half its width."""
    with Image.open(io.BytesIO(_tray_card(barcode=True))) as im:
        return _jpeg(im.crop((200, 250, 600, 470)).resize((600, 330)))


def _stripes() -> bytes:
    """Sleeve art made of a few broad vertical stripes."""
    im = Image.new("RGB", (600, 600), "#e9d8b4")
    draw = ImageDraw.Draw(im)
    for n in range(0, 600, 60):
        draw.rectangle((n, 150, n + 29, 450), "#8a2e1c")
    return _jpeg(im)


_BLOCK_LETTERS = {
    "D": ((0, 0, 6, 70), (16, 6, 22, 64), (0, 0, 16, 6), (0, 64, 16, 70)),
    "E": ((0, 0, 6, 70), (0, 0, 20, 6), (0, 32, 16, 38), (0, 64, 20, 70)),
    "I": ((0, 0, 6, 70),),
    "L": ((0, 0, 6, 70), (0, 64, 20, 70)),
    "N": ((0, 0, 6, 70), (16, 0, 22, 70)),
    "T": ((0, 0, 22, 6), (8, 0, 14, 70)),
    "U": ((0, 0, 6, 70), (16, 0, 22, 70), (0, 64, 22, 70)),
}


def _title_lettering() -> bytes:
    """A sleeve whose title is set in tall, condensed capitals, all upright strokes."""
    im = Image.new("RGB", (600, 600), "#f4f1ea")
    draw = ImageDraw.Draw(im)
    x = 60
    for letter in "UNDILUTED":
        for x0, y0, x1, y1 in _BLOCK_LETTERS[letter]:
            draw.rectangle((x + x0, 260 + y0, x + x1 - 1, 260 + y1 - 1), "#151515")
        x += (6 if letter == "I" else 22) + 8
    return _jpeg(im)


def test_find_barcode_spots_the_bars_on_a_back_cover():
    back = _tray_card(barcode=True)
    assert find_barcode(back)
    with Image.open(io.BytesIO(back)) as im:
        assert find_barcode(_jpeg(im.rotate(90, expand=True)))

    assert not find_barcode(_tray_card(barcode=False))
    assert not find_barcode(_barcode_close_up())
    assert not find_barcode(_stripes())
    assert not find_barcode(_title_lettering())
    assert not find_barcode(_cover())
    assert not find_barcode(_busy_page())
    assert not find_barcode(_record(label=True))


def _pinstriped_back(barcode: bool, x: int = 8, y: int = 562) -> bytes:
    """A square LP back of fine horizontal lines with a small barcode sticker in a corner."""
    im = Image.new("RGB", (600, 600), "#d9c7a0")
    draw = ImageDraw.Draw(im)
    for line in range(0, 600, 3):
        draw.line((0, line, 599, line), "#5a3d2b")
    if barcode:
        rng = random.Random(5)
        widths = [rng.choice((1, 1, 2, 3, 4)) for _ in range(31)]
        draw.rectangle((x, y, x + sum(widths) + 7, y + 31), "#f4f4f4")
        left = x + 4
        for n, width in enumerate(widths):
            if n % 2 == 0:
                draw.rectangle((left, y + 3, left + width - 1, y + 26), "#111111")
            left += width
        draw.text((x + 6, y + 20), "0 12345 67890", "#111111")
    return _jpeg(im)


def test_find_barcode_spots_a_small_barcode_among_busy_artwork():
    # The lines run right up to the sticker, so the box around its bars takes some of them in.
    for x, y in ((8, 562), (500, 560)):
        back = _pinstriped_back(barcode=True, x=x, y=y)
        assert find_barcode(back)
        with Image.open(io.BytesIO(back)) as im:
            assert find_barcode(_jpeg(im.rotate(90, expand=True)))
    assert not find_barcode(_pinstriped_back(barcode=False))


def _round_art_back() -> bytes:
    """An LP back printed with a big record, and the barcode in a corner."""
    im = Image.new("RGB", (600, 600), "#d8d4cc")
    draw = ImageDraw.Draw(im)
    draw.ellipse((70, 40, 530, 500), "#111111")
    draw.ellipse((220, 190, 380, 350), "#c0392b")
    with Image.open(io.BytesIO(_tray_card(barcode=True))) as tray:
        im.paste(tray.crop((392, 322, 560, 432)), (424, 486))
    return _jpeg(im)


_TRACKS = (
    "Paper Lanterns",
    "Midnight Harbor",
    "Glass Orchard",
    "Copper Weather",
    "Slow Satellite",
    "Northern Static",
)


def _tracklist_sleeve(width: int = 600, height: int = 600) -> bytes:
    """A sleeve printing the tracklist and no barcode."""
    im = Image.new("RGB", (width, height), "#f2efe8")
    draw = ImageDraw.Draw(im)
    font = ImageFont.load_default(size=26)
    for n, title in enumerate(_TRACKS):
        draw.text((60, 60 + n * 44), f"{n + 1}. {title}", fill="#222222", font=font)
    return _jpeg(im)


def _round_tray_card() -> bytes:
    """A CD tray card printed with a big disc, its tracklist written across it."""
    im = Image.new("RGB", (600, 540), "#ece6d8")
    draw = ImageDraw.Draw(im)
    draw.ellipse((50, 20, 550, 520), "#1b1b1b")
    draw.ellipse((230, 200, 370, 340), "#c0392b")
    font = ImageFont.load_default(size=26)
    for y, title in zip((80, 120, 160, 380, 420, 460), _TRACKS, strict=True):
        draw.text((300, y), title, fill="#f2f2f2", font=font, anchor="mm")
    return _jpeg(im)


def _side_label(side: str, titles: tuple[str, ...]) -> bytes:
    """A close-up of one side's label, printing the side and its tracks."""
    with Image.open(io.BytesIO(_record(label=False, size=600))) as record:
        im = record.convert("RGB")
    draw = ImageDraw.Draw(im)
    font = ImageFont.load_default(size=26)
    draw.text((300, 120), f"Side {side}", fill="#f4f1ea", font=font, anchor="mm")
    for n, title in enumerate(titles):
        draw.text((300, 380 + n * 40), title, fill="#f4f1ea", font=font, anchor="mm")
    return _jpeg(im)


def _shaded_table(size: int = 300) -> tuple[Image.Image, ImageDraw.ImageDraw]:
    im = Image.new("RGB", (size, size))
    draw = ImageDraw.Draw(im)
    for y in range(size):
        shade = 232 - y * 70 // size
        draw.line((0, y, size, y), (shade, shade - 4, shade - 12))
    return im, draw


def _dots(draw: ImageDraw.ImageDraw, c: float, r: float, ks: tuple[float, ...], fill: str) -> None:
    for k in ks:
        for n in range(40):
            a = 2 * math.pi * n / 40
            x, y = c + r * k * math.cos(a), c + r * k * math.sin(a)
            draw.ellipse((x - 5, y - 5, x + 5, y + 5), fill)


def test_find_disc_handles_picture_discs_and_faint_labels():
    size = 300
    c, r = size / 2, size * 0.48

    # A picture disc printed right up to its rim, on a table that isn't evenly lit.
    im, draw = _shaded_table()
    draw.ellipse((c - r, c - r, c + r, c + r), "#111111")
    _dots(draw, c, r, (0.78, 0.88), "#f1c40f")
    picture = find_disc(_jpeg(im))
    assert picture is not None and abs(picture.face[2] - 0.48) < 0.03

    # A dark label on dark vinyl, whose edge only shows around part of it.
    im, draw = _shaded_table()
    draw.ellipse((c - r, c - r, c + r, c + r), "#111111")
    lr = size * 0.17
    draw.ellipse((c - lr, c - lr, c + lr, c + lr), "#c0392b")
    draw.pieslice((c - lr, c - lr, c + lr, c + lr), 0, 100, "#1c1c1c")
    record = find_disc(_jpeg(im))
    assert record is not None and record.label is not None
    assert abs(record.label[2] - 0.17) < 0.03

    # A label close-up with a printed ring part way round and lettering around it.
    im, draw = _shaded_table()
    draw.ellipse((c - r, c - r, c + r, c + r), "#c0392b")
    pr = r * 0.36
    draw.arc((c - pr, c - pr, c + pr, c + pr), 0, 260, "#f5f0e6", 4)
    _dots(draw, c, r, (0.62, 0.74), "#f5f0e6")
    close_up = find_disc(_jpeg(im))
    assert close_up is not None and close_up.label is None


def _framed_closeup(radius: float = 0.38, gradient: int = 24, size: int = 300) -> bytes:
    """A tight centred black label surrounded by a shaded coloured-vinyl frame."""
    im = Image.new("RGB", (size, size))
    draw = ImageDraw.Draw(im)
    for y in range(size):
        r_ch = max(0, min(255, 195 - y * gradient // size))
        draw.line((0, y, size, y), (r_ch, 16, 20))
    c = size / 2
    lr = size * radius
    draw.ellipse((c - lr, c - lr, c + lr, c + lr), "#141416")
    draw.ellipse((c - 7, c - 7, c + 7, c + 7), "#b01014")
    return _jpeg(im)


def _inner_border_closeup(size: int = 300) -> bytes:
    """A label close-up with a shadowed rim arc (cov ~ 0.86) and a thin border at ~0.90*r."""
    im, draw = _shaded_table(size)
    c, r = size / 2, size * 0.48
    draw.ellipse((c - r, c - r, c + r, c + r), "#23252a")
    # Paint a matching dark surface behind the top rim so contrast drops on ~15% of the circle.
    draw.pieslice((c - r - 12, c - r - 12, c + r + 12, c + r + 12), 242, 298, "#2b2d32")
    draw.ellipse((c - r, c - r, c + r, c + r), "#23252a")
    # Partial thin pale border at 0.92*r: cov ~ 0.44 blocks v3's max() check, not v4's median().
    br = r * 0.92
    draw.arc((c - br, c - br, c + br, c + br), 20, 180, "#e6e1d8", width=2)
    draw.ellipse((c - 8, c - 8, c + 8, c + 8), "#d8d4cc")
    return _jpeg(im)


def _splatter_record(size: int = 300) -> bytes:
    """A whole splatter disc with a distinct filled centre paper label."""
    im = Image.new("RGB", (size, size), "#4a4845")
    draw = ImageDraw.Draw(im)
    c, r = size / 2, size * 0.48
    draw.ellipse((c - r, c - r, c + r, c + r), "#ede8df")
    lr = r * 0.35
    draw.ellipse((c - lr, c - lr, c + lr, c + lr), "#8f1d22")
    rng = random.Random(21)
    # Radial splatter streaks break label edge (lcov ~0.75); light speckles keep gdens ~0.08-0.18.
    for deg in (18, 86, 154, 222, 290):
        ang = math.radians(deg)
        x0, y0 = c + lr * 0.75 * math.cos(ang), c + lr * 0.75 * math.sin(ang)
        x1, y1 = c + lr * 1.24 * math.cos(ang), c + lr * 1.24 * math.sin(ang)
        draw.line((x0, y0, x1, y1), fill="#8f1d22", width=22)
    for _ in range(44):
        ang = rng.uniform(0, 2 * math.pi)
        dist = rng.uniform(r * 0.50, r * 0.94)
        x, y = c + dist * math.cos(ang), c + dist * math.sin(ang)
        rad = rng.uniform(3.0, 5.5)
        draw.ellipse((x - rad, y - rad, x + rad, y + rad), "#8f1d22")
    draw.ellipse((c - 6, c - 6, c + 6, c + 6), "#e6e3dc")
    return _jpeg(im)


def _white_on_white_lp(size: int = 300) -> bytes:
    """A white LP over a white sleeve: outer rim vanishes, only the dark centre label shows."""
    im = Image.new("RGB", (size, size), "#e9e6de")
    draw = ImageDraw.Draw(im)
    c = size / 2
    draw.ellipse((c - size * 0.48, c - size * 0.48, c + size * 0.48, c + size * 0.48), "#e5e2da")
    lr = size * 0.172
    draw.ellipse((c - lr, c - lr, c + lr, c + lr), "#8a2224")
    draw.ellipse((c - 6, c - 6, c + 6, c + 6), "#e5e2da")
    return _jpeg(im)


def _seven_inch_record(size: int = 300) -> bytes:
    """A 7-inch single whose centre label spans roughly half the disc radius."""
    im = Image.new("RGB", (size, size), "#dcd8d0")
    draw = ImageDraw.Draw(im)
    c, r = size / 2, size * 0.48
    draw.ellipse((c - r, c - r, c + r, c + r), "#141416")
    lr = r * 0.52
    draw.ellipse((c - lr, c - lr, c + lr, c + lr), "#c88d2c")
    draw.ellipse((c - 10, c - 10, c + 10, c + 10), "#dcd8d0")
    return _jpeg(im)


def _camera_lit_picture_disc(size: int = 300) -> bytes:
    """A picture disc photographed on a calm table with uneven lighting and artwork near the rim."""
    im = Image.new("RGB", (size, size), "#24211d")
    draw = ImageDraw.Draw(im)
    c, r = size / 2, size * 0.47
    draw.ellipse((c - r, c - r, c + r, c + r), "#b53330")
    _dots(draw, c, r, (0.76, 0.85), "#f0e2c8")
    # Darken two modest rim arcs so outer cov sits ~0.78 while every quadrant stays >= 8 hits.
    draw.pieslice((c - r, c - r, c + r, c + r), 205, 245, "#2b2723")
    draw.pieslice((c - r, c - r, c + r, c + r), 20, 58, "#2b2723")
    return _jpeg(im)


def _plain_bg_label_with_gradient(size: int = 300) -> bytes:
    """A faint pale label on a gently shaded background (corner spread ~24, ring cov < 0.60)."""
    im = Image.new("RGB", (size, size))
    draw = ImageDraw.Draw(im)
    for y in range(size):
        v = 198 - y * 24 // size
        draw.line((0, y, size, y), (v, v, v - 2))
    c, r = size / 2, size * 0.48
    draw.ellipse((c - r, c - r, c + r, c + r), "#d0cdc6")
    draw.ellipse((c - 6, c - 6, c + 6, c + 6), "#a8a59e")
    return _jpeg(im)


def _small_centered_illustration(radius: float = 0.33, size: int = 300) -> bytes:
    """A smaller round illustration centered on a pure white sleeve."""
    im = Image.new("RGB", (size, size), "#ffffff")
    draw = ImageDraw.Draw(im)
    c, r = size / 2, size * radius
    draw.ellipse((c - r, c - r, c + r, c + r), "#1a1a1c")
    _dots(draw, c, r, (0.55, 0.78), "#e8e8ea")
    return _jpeg(im)


def _busy_cover_with_sticker(size: int = 300) -> bytes:
    """A rectangular sleeve cover with busy corners and a round hype sticker."""
    rng = random.Random(42)
    im = Image.new("RGB", (size, size), "#283244")
    draw = ImageDraw.Draw(im)
    for _ in range(180):
        x, y = rng.randrange(size), rng.randrange(size)
        col = rng.choice(("#f0e6d2", "#c0392b", "#f39c12", "#111827"))
        draw.rectangle((x, y, x + rng.randrange(12, 36), y + rng.randrange(8, 28)), col)
    c, r = size * 0.5, size * 0.44
    draw.arc((c - r, c - r, c + r, c + r), 20, 260, "#f5f0e6", 5)
    # Round barcode/hype sticker in the corner
    draw.ellipse((195, 195, 275, 275), "#f5f0e6")
    for x in range(210, 260, 5):
        draw.line((x, 222, x, 250), "#111111", width=2)
    return _jpeg(im)


def _rectangular_barcode_sticker(size: int = 300) -> bytes:
    """A rectangular retail hype/barcode sticker filling a sleeve corner."""
    im = Image.new("RGB", (size, size), "#3b3a36")
    draw = ImageDraw.Draw(im)
    draw.rectangle((35, 70, 265, 230), "#f3efe6")
    for x in range(60, 240, 6):
        draw.rectangle((x, 145, x + 2, 210), "#141416")
    draw.rectangle((60, 92, 240, 128), "#a82d31")
    return _jpeg(im)


def _portrait_ring_record(closeup: bool, size: int = 600) -> bytes:
    """A printed ring around the spindle hole: on a label close-up, or on a whole LP's label."""
    im = Image.new("RGB", (size, size), "#111111" if closeup else "#d8d4cc")
    draw = ImageDraw.Draw(im)
    c = size / 2

    def disc(r: float, fill: str, outline: str | None = None, width: int = 0) -> None:
        draw.ellipse(
            (c - size * r, c - size * r, c + size * r, c + size * r), fill, outline, width
        )

    if closeup:
        disc(0.48, "#e8a33d")
        disc(0.165, "#f4f1ea", "#222222", 4)
        disc(0.48 * 0.07, "#3a3633")
    else:
        disc(0.48, "#111111")
        disc(0.165, "#c0392b")
        disc(0.035, "#f1c40f", "#222222", 3)
        disc(0.011, "#d8d4cc")
    return _jpeg(im)


def test_find_disc_v4_handles_real_gallery_patterns_and_rejects_decoys():
    assert DETECTOR_VERSION == "10"
    assert MAX_PHOTOS == 72

    # 1. Framed label close-up crops tightly to r ~ 0.38 instead of the vinyl frame at 0.50.
    framed = find_disc(_framed_closeup(radius=0.38, gradient=24))
    assert framed is not None and framed.face is not None and framed.label is None
    assert 0.35 <= framed.face[2] <= 0.41

    # 2. Label close-up with a thin concentric printed border inside the rim passes.
    bordered = find_disc(_inner_border_closeup())
    assert bordered is not None and bordered.face is not None and bordered.label is None
    assert abs(bordered.face[2] - 0.48) < 0.03

    # 3. Pale label on a gently shaded plain background (corner spread ~25) passes.
    plain_grad = find_disc(_plain_bg_label_with_gradient())
    assert plain_grad is not None and plain_grad.face is not None and plain_grad.label is None

    # 4. Splatter whole disc keeps its centre label instead of becoming a close-up.
    splatter = find_disc(_splatter_record())
    assert splatter is not None and splatter.face is not None and splatter.label is not None
    assert abs(splatter.label[2] - 0.17) < 0.03

    # 5. White-on-white LP returns a label-only fallback without fabricating an outer face.
    white_lp = find_disc(_white_on_white_lp())
    assert white_lp is not None and white_lp.face is None and white_lp.label is not None
    assert abs(white_lp.label[2] - 0.172) < 0.03

    # 6. 7-inch single detects its larger centre label ratio (~0.52 * r).
    seven = find_disc(_seven_inch_record())
    assert seven is not None and seven.face is not None and seven.label is not None
    assert abs(seven.label[2] - 0.48 * 0.52) < 0.04

    # 7. Camera-lit picture disc on a calm surface passes despite artwork near the rim.
    pic_cam = find_disc(_camera_lit_picture_disc())
    assert pic_cam is not None and pic_cam.face is not None

    # 8. A ring printed around a label-sized spindle hole isn't a label inside a whole LP...
    portrait = find_disc(_portrait_ring_record(closeup=True))
    assert portrait is not None and portrait.face is not None and portrait.label is None
    assert abs(portrait.face[2] - 0.48) < 0.03
    # ...but the same ring around an LP's small hole leaves the LP's own label in place.
    lp = find_disc(_portrait_ring_record(closeup=False))
    assert lp is not None and lp.label is not None and abs(lp.label[2] - 0.165) < 0.03

    # Negative guards: sleeve cover, busy page, barcode sticker, smaller r=0.33 illustration.
    assert find_disc(_cover()) is None
    assert find_disc(_busy_page()) is None
    assert find_disc(_busy_cover_with_sticker()) is None
    assert find_disc(_rectangular_barcode_sticker()) is None
    assert find_disc(_small_centered_illustration(radius=0.33)) is None


async def test_media_art_v4_label_only_fallback_and_pool_precedence(tmp_path: Path):
    store = _store_with(tmp_path, {1: "Vinyl", 2: "CD"})
    gallery = _Gallery(
        {
            1: [
                _photo("red-a"),
                _photo("red-b"),
                _photo("splatter-a"),
                _photo("splatter-b"),
                _photo("white-a"),
                _photo("white-b"),
                _photo("stray-close"),
            ],
            2: [_photo("white-cd")],
        }
    )
    files = {
        "red-a": _record(label=True),
        "red-b": _record(label=True),
        "splatter-a": _splatter_record(),
        "splatter-b": _splatter_record(),
        "white-a": _white_on_white_lp(),
        "white-b": _white_on_white_lp(),
        "stray-close": _record(label=False),
        "white-cd": _white_on_white_lp(),
    }

    async def no_sleep(_s: float) -> None:
        return None

    async with httpx.AsyncClient(transport=_transport(files, [])) as client:
        service = MediaArtService(
            store, gallery, media_dir=tmp_path / "media", http_client=client, sleep_fn=no_sleep
        )
        assert await service.backfill() == 1
        art = store.get_media_art(1)["art"]
        # Genuine record_labels (6) beat a stray close_up (1); white LPs save labels without faces.
        assert _untagged(art["labels"]) == [f"rel_1_label_{n}.jpg" for n in range(6)]
        # Whole records cover both sides, so the stray close-up isn't disc art either.
        assert _untagged(art["discs"]) == [
            "rel_1_face_0.jpg",
            "rel_1_face_1.jpg",
            "rel_1_face_2.jpg",
            "rel_1_face_3.jpg",
        ]
        # Optical discs ignore the vinyl-only inner-label fallback.
        assert store.get_media_art(2)["art"] == {"labels": [], "discs": [], "shells": []}


class _Gallery:
    is_configured = True

    def __init__(self, images: dict[int, list[dict]], details: dict | None = None) -> None:
        self.images = images
        self.details = details or {}
        self.calls: list[int] = []

    async def get_release(self, release_id: int) -> dict:
        self.calls.append(release_id)
        return {**self.details, "images": self.images[release_id]}


def _photo(name: str, w: int = 600, h: int = 600, kind: str = "secondary") -> dict:
    url = f"https://i.discogs.com/{name}.jpg"
    return {"type": kind, "uri": url, "uri150": url, "width": w, "height": h}


def _transport(files: dict[str, bytes], hits: list[str]) -> httpx.MockTransport:
    def handler(request: httpx.Request) -> httpx.Response:
        hits.append(str(request.url))
        name = str(request.url).rsplit("/", 1)[-1].removesuffix(".jpg")
        return httpx.Response(200, content=files[name])

    return httpx.MockTransport(handler)


async def test_angled_record_is_not_a_label_and_tilted_closeups_are_centred(tmp_path: Path):
    from app.services import media_art

    def angled(closeup: bool, paper: str) -> bytes:
        im = Image.new("RGB", (512, 420), "black")
        draw = ImageDraw.Draw(im)
        draw.ellipse((16, 13, 496, 407), paper if closeup else "#3264ad")
        if not closeup:
            draw.ellipse((172, 106, 340, 236), paper)
        r = 17 if closeup else 5
        draw.ellipse((256 - r, 168 - r, 256 + r, 168 + r), "#141416")
        return _jpeg(im)

    files = {
        "whole": angled(False, "#efd8aa"),
        "front": angled(True, "#efd8aa"),
        "reverse": angled(True, "#b58462"),
    }
    assert find_disc(files["whole"], vinyl=True) is None
    assert find_disc(files["front"]) is None  # No vinyl perspective correction on CDs.
    photos = media_art._release_photos({"images": [_photo(s, 512, 420) for s in files]})
    async with httpx.AsyncClient(transport=_transport(files, [])) as client:
        service = MediaArtService(
            VinylStore(tmp_path / "vinyl.db"), _Gallery({}), media_dir=tmp_path / "media",
            http_client=client, photo_pause_seconds=0,
        )
        art, _, sources = await service._detect_with_sources(1, "vinyl", photos, "abcd1234", 2)
        assert [sources[name]["url"] for name in art["labels"]] == [p.url for p in photos[1:]]
        for name in art["labels"]:
            assert media_art._has_label_spindle(service.media_dir / name)


async def test_complete_label_set_beats_a_stray_round_photo(tmp_path: Path, monkeypatch):
    from app.services import media_art

    def label(hole: int) -> bytes:
        im = Image.new("RGB", (400, 400), "black")
        draw = ImageDraw.Draw(im)
        draw.ellipse((10, 10, 390, 390), "orange")
        draw.ellipse((200 - hole, 200 - hole, 200 + hole, 200 + hole), "black")
        return _jpeg(im)

    # A whole record can pass the outer circle test but has a much smaller spindle hole.
    files = {"record": label(5), **{s: label(14) for s in "abcd"}}
    photos = media_art._release_photos({"images": [_photo(s) for s in files]})
    monkeypatch.setattr(media_art, "read_side", lambda data, sides: None)
    async with httpx.AsyncClient(transport=_transport(files, [])) as client:
        service = MediaArtService(
            VinylStore(tmp_path / "vinyl.db"),
            _Gallery({}),
            media_dir=tmp_path / "media",
            http_client=client,
            photo_pause_seconds=0,
        )
        art, _ = await service._detect(1, "vinyl", photos, "abcd1234", 4)
        assert art["labels"] == art["discs"][1:]
        assert len(art["labels"]) == 4

        # Neither too few nor too many clear holes justify discarding candidates.
        partial, _ = await service._detect(1, "vinyl", photos[:4], "abcd1234", 4)
        assert partial["labels"] == art["discs"][:4]
        ambiguous, _ = await service._detect(1, "vinyl", photos, "abcd1234", 2)
        assert ambiguous["labels"] == art["discs"]


async def test_picture_disc_sides_skip_close_ups_of_whole_records(tmp_path: Path, monkeypatch):
    from app.services import media_art

    # Each side shown zoomed in on its centre, then whole.
    files = {
        f"{shot}-{side}": _record(label=shot == "whole")
        for side in "abcd"
        for shot in ("close", "whole")
    }
    photos = media_art._release_photos({"images": [_photo(s) for s in files]})
    monkeypatch.setattr(media_art, "read_side", lambda data, sides: None)
    async with httpx.AsyncClient(transport=_transport(files, [])) as client:
        service = MediaArtService(
            VinylStore(tmp_path / "vinyl.db"),
            _Gallery({}),
            media_dir=tmp_path / "media",
            http_client=client,
            photo_pause_seconds=0,
        )
        art, _, sources = await service._detect_with_sources(1, "vinyl", photos, "abcd1234", 4)
        assert [sources[n]["url"] for n in art["discs"]] == [p.url for p in photos[1::2]]

        # Without a whole record for every side, a close-up may be a label-less picture disc.
        partial, _ = await service._detect(1, "vinyl", photos[:6], "abcd1234", 4)
        assert len(partial["discs"]) == 6


def _store_with(tmp_path: Path, releases: dict[int, str]) -> VinylStore:
    store = VinylStore(tmp_path / "vinyl.db")
    for n, (rid, fmt) in enumerate(releases.items(), 1):
        descriptions = ["LP"] if fmt == "Vinyl" else []
        store.upsert_release(
            {
                "instance_id": n,
                "release_id": rid,
                "folder_id": 1,
                "title": f"Release {rid}",
                "artists": ["Artist"],
                "genres": [],
                "styles": [],
                "labels": [],
                "formats": [{"name": fmt, "qty": "1", "descriptions": descriptions}],
                "synced_at": "2026-11-01T00:00:00Z",
            }
        )
    return store


async def test_media_art_service_caches_labels_discs_and_shells(tmp_path: Path):
    store = _store_with(tmp_path, {1: "Vinyl", 2: "CD", 3: "Cassette", 4: "Vinyl"})
    gallery = _Gallery(
        {
            1: [
                _photo("front", kind="primary"),
                _photo("back"),
                _photo("record-a"),
                _photo("side-a"),
                _photo("side-b"),
                _photo("insert", 900, 300),
            ],
            2: [_photo("cd-front", kind="primary"), _photo("broken"), _photo("cd-disc")],
            3: [_photo("tape-front", 380, 600, "primary"), _photo("tape-shell", 600, 380)],
            4: [_photo("sticker")],
        }
    )
    files = {
        "back": _cover(),
        "record-a": _record(label=True),
        "side-a": _record(label=False),
        "side-b": _record(label=False),
        "broken": b"not an image",
        "cd-disc": _record(label=False),
        "tape-shell": _jpeg(Image.new("RGB", (600, 380), "#333333")),
        "sticker": _record(label=False),
    }
    hits: list[str] = []
    changed: list[bool] = []

    async def no_sleep(_s: float) -> None:
        return None

    async with httpx.AsyncClient(transport=_transport(files, hits)) as client:
        service = MediaArtService(
            store,
            gallery,
            media_dir=tmp_path / "covers" / "media",
            http_client=client,
            on_art_changed=lambda: changed.append(True),
            sleep_fn=no_sleep,
        )
        assert await service.backfill() == 3
        media = tmp_path / "covers" / "media"
        art = store.get_media_art(1)["art"]
        # Label close-ups win over a label cut out of a whole-record photo.
        assert _untagged(art["labels"]) == ["rel_1_face_2.jpg", "rel_1_face_3.jpg"]
        assert _untagged(art["discs"]) == [
            "rel_1_face_1.jpg",
            "rel_1_face_2.jpg",
            "rel_1_face_3.jpg",
        ]
        assert not list(media.glob("rel_1_label_1_*.jpg"))
        assert {k: _untagged(v) for k, v in store.get_media_art(2)["art"].items()} == {
            "labels": [],
            "discs": ["rel_2_face_1.jpg"],
            "shells": [],
        }
        assert _untagged(store.get_media_art(3)["art"]["shells"]) == ["rel_3_shell_0.jpg"]
        # A lone round photo on a vinyl release is as likely a hype sticker as a label.
        assert store.get_media_art(4)["art"] == {"labels": [], "discs": [], "shells": []}
        assert not list(media.glob("rel_4_*"))
        assert not any("insert" in url or "front" in url for url in hits)
        assert changed == [True]
        side_b = art["labels"][1]
        with Image.open(media / side_b) as crop:
            assert abs(crop.width - crop.height) <= 1

        # Unchanged galleries are not downloaded again.
        hits.clear()
        assert await service.refresh(store.get_release_by_id(1)) is False
        assert hits == []
        assert service.file_path(1, side_b) is not None
        assert service.file_path(2, side_b) is None
        assert service.file_path(1, "../vinyl.db") is None


async def test_media_art_refresh_keeps_cached_art_when_photo_downloads_fail(tmp_path: Path):
    store = _store_with(tmp_path, {1: "Vinyl"})
    gallery = _Gallery({1: [_photo("side-a"), _photo("side-b")]})
    files = {"side-a": _record(label=False), "side-b": _record(label=False)}
    failing: set[str] = set()
    hits: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        name = str(request.url).rsplit("/", 1)[-1].removesuffix(".jpg")
        hits.append(name)
        if name in failing:
            return httpx.Response(503)
        return httpx.Response(200, content=files[name])

    async def no_sleep(_s: float) -> None:
        return None

    media = tmp_path / "covers" / "media"
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        service = MediaArtService(
            store, gallery, media_dir=media, http_client=client, sleep_fn=no_sleep
        )
        assert await service.backfill() == 1
        before = store.get_media_art(1)
        cached = sorted(p.name for p in media.iterdir())

        # The gallery grows, but Discogs' image server is having a bad moment.
        gallery.images[1] = [_photo("new-a"), _photo("new-b"), *gallery.images[1]]
        files.update({"new-a": _record(label=False), "new-b": _record(label=False)})
        failing.add("new-b")
        try:
            await service.refresh(store.get_release_by_id(1))
        except MediaArtFetchError:
            pass
        else:
            raise AssertionError("a 503 should abort the scan")
        assert store.get_media_art(1) == before
        assert sorted(p.name for p in media.iterdir()) == cached

        # The backfill pauses on it instead of caching an empty result, and the next run retries.
        with store.connect() as conn:
            conn.execute("UPDATE media_art SET updated_at = '2000-01-01T00:00:00+00:00'")
        assert await service.backfill() == 0
        assert store.get_media_art(1)["art"] == before["art"]

        failing.clear()
        assert await service.backfill() == 1
        art = store.get_media_art(1)["art"]
        assert _untagged(art["labels"]) == [f"rel_1_face_{n}.jpg" for n in range(4)]
        assert sorted(p.name for p in media.iterdir()) == sorted(art["discs"])

        # Switched off in Settings, nothing is scanned.
        store.update_settings({"media_art_enabled": False})
        with store.connect() as conn:
            conn.execute("UPDATE media_art SET updated_at = '2000-01-01T00:00:00+00:00'")
        hits.clear()
        assert await service.backfill() == 0
        assert hits == [] and gallery.calls.count(1) == 4
        assert service.start_backfill() is False


async def test_media_art_backfill_rescans_releases_found_by_an_older_detector(tmp_path: Path):
    store = _store_with(tmp_path, {1: "Vinyl", 2: "Vinyl"})
    gallery = _Gallery({1: [_photo("side-a"), _photo("side-b")], 2: [_photo("sticker")]})
    files = {"side-a": _record(label=False), "side-b": _record(label=False), "sticker": _cover()}

    async def no_sleep(_s: float) -> None:
        return None

    async with httpx.AsyncClient(transport=_transport(files, [])) as client:
        service = MediaArtService(
            store, gallery, media_dir=tmp_path / "media", http_client=client, sleep_fn=no_sleep
        )
        await service.backfill()
        assert sorted(gallery.calls) == [1, 2]
        art = store.get_media_art(1)["art"]

        # Yesterday's scans by the previous detector, one of them a Discogs 404.
        with store.connect() as conn:
            conn.execute(
                "UPDATE media_art SET source_key = '0123456789abcdef' WHERE release_id = 1"
            )
            conn.execute("UPDATE media_art SET source_key = '' WHERE release_id = 2")
        gallery.calls.clear()
        await service.backfill()
        assert gallery.calls == [1]
        assert store.get_media_art(1)["art"] == art

        gallery.calls.clear()
        await service.backfill()
        assert gallery.calls == []


async def test_media_art_remembers_the_photo_with_a_barcode_as_the_back_cover(tmp_path: Path):
    store = _store_with(tmp_path, {1: "CD", 2: "Vinyl"})
    gallery = _Gallery(
        {
            1: [
                _photo("cd-front", kind="primary"),
                _photo("booklet", 600, 470),
                _photo("spine", 600, 40),
                _photo("tray", 600, 470),
                _photo("cd-disc"),
                _photo("inlay", 600, 470),
            ],
            2: [_photo("lp-front", kind="primary"), _photo("lp-back")],
        }
    )
    files = {
        "booklet": _tray_card(barcode=False),
        "tray": _tray_card(barcode=True),
        "cd-disc": _record(label=False),
        "inlay": _tray_card(barcode=True),
        "lp-back": _cover(),
    }
    hits: list[str] = []

    async def no_sleep(_s: float) -> None:
        return None

    async with httpx.AsyncClient(transport=_transport(files, hits)) as client:
        service = MediaArtService(
            store, gallery, media_dir=tmp_path / "media", http_client=client, sleep_fn=no_sleep
        )
        assert await service.backfill() == 1
        row = store.get_media_art(1)
        assert row["back_cover"] == "https://i.discogs.com/tray.jpg"
        assert _untagged(row["art"]["discs"]) == ["rel_1_face_3.jpg"]
        # Spines aren't checked, and the search stops at the first barcode.
        assert not any("spine" in url or "inlay" in url or "front" in url for url in hits)
        assert store.get_media_art(2)["back_cover"] is None

        # An unchanged gallery keeps the back cover without downloading anything.
        hits.clear()
        assert await service.refresh(store.get_release_by_id(1)) is False
        assert hits == []
        assert store.get_media_art(1)["back_cover"] == "https://i.discogs.com/tray.jpg"


async def test_inner_sleeve_pairs_survive_ai_refresh_and_manual_reorder(tmp_path: Path):
    from app.services.media_art import _gallery_hash, _llm_source_key, _release_photos

    store = _store_with(tmp_path, {1: "Vinyl"})
    release = store.get_release_by_id(1)
    release["formats"][0]["qty"] = "2"
    names = ["back", "front1", "back1", "a", "b", "front2", "back2", "c", "d"]
    photos = [_photo("front", kind="primary"), *map(_photo, names)]
    gallery = _Gallery({1: photos})
    files = {name: _record(label=True) if len(name) == 1 else _cover() for name in names}
    hits: list[str] = []
    expected = [photos[i]["uri"] for i in (2, 3, 6, 7)]
    async with httpx.AsyncClient(transport=_transport(files, hits)) as client:
        service = MediaArtService(
            store, gallery, media_dir=tmp_path / "media", http_client=client, photo_pause_seconds=0
        )
        await service.rescan_release(release)
        row = store.get_media_art(1)
        assert row["inner_sleeves"] == expected
        assert len(row["art"]["labels"]) == 4

        # Simulate a pre-sleeve AI cache on its normal monthly refresh.
        key = _llm_source_key("demo", _gallery_hash("vinyl", _release_photos({"images": photos})))
        store.upsert_media_art(1, source_key=key, art=row["art"], sources=row["sources"])
        hits.clear()
        assert await service.refresh(release)
        assert not await service.refresh(release)
        assert not hits
        assert store.get_media_art(1)["source_key"] == key
        assert store.get_media_art(1)["inner_sleeves"] == expected
        service.reorder_media_art(release, category="labels", order=[1, 0, 2, 3])
        assert store.get_media_art(1)["inner_sleeves"] == expected
        assert not await service.refresh(release)
        assert store.get_media_art(1)["manual"]
        # A forced rescan of an incomplete gallery drops the stale automatic set.
        photos.pop()
        await service.rescan_release(release)
        assert store.get_media_art(1)["inner_sleeves"] == []


def test_inner_sleeves_require_complete_unambiguous_square_pairs():
    from app.services.media_art import _inner_sleeve_photos, _release_photos

    release = {"formats": [{"name": "Vinyl", "qty": "1"}]}
    images = [
        _photo("front", kind="primary"),
        _photo("back"),
        _photo("spread", 600, 300),
        _photo("a"),
        _photo("b"),
        _photo("lyrics"),
        _photo("credits"),
    ]
    details = {"images": images}
    sources = {"a": {"url": images[3]["uri"]}, "b": {"url": images[4]["uri"]}}
    art = {"labels": ["a", "b"], "discs": []}

    def match(back=images[1]["uri"]):
        return _inner_sleeve_photos(release, details, _release_photos(details), art, sources, back)

    pair = [images[5]["uri"], images[6]["uri"]]
    assert match() == pair
    assert not match(None)
    details["notes"] = "Includes a printed inner sleeve."
    assert match(None) == pair
    details["notes"] = "Includes a poster and generic paper inner sleeve."
    assert not match()
    details["notes"] = ""
    images.pop(2)
    assert match(None) == pair
    images.append(_photo("insert"))
    assert not match()
    images.pop()
    images[-1] = _photo("obi", 120, 600)
    assert not match()
    images[-1] = _photo("front")
    assert not match()
    images.pop()
    assert not match()


async def test_vinyl_back_cover_must_be_a_square_photo(tmp_path: Path):
    store = _store_with(tmp_path, {1: "Vinyl"})
    close_up, back = "https://i.discogs.com/close-up.jpg", "https://i.discogs.com/lp-back.jpg"
    gallery = _Gallery(
        {1: [_photo("lp-front", kind="primary"), _photo("close-up", 600, 458), _photo("lp-back")]}
    )
    files = {"close-up": _tray_card(barcode=True), "lp-back": _tray_card(barcode=True)}

    async def no_sleep(_s: float) -> None:
        return None

    async with httpx.AsyncClient(transport=_transport(files, [])) as client:
        service = MediaArtService(
            store, gallery, media_dir=tmp_path / "media", http_client=client, sleep_fn=no_sleep
        )
        await service.backfill()
        assert store.get_media_art(1)["back_cover"] == back

        # A rescan that finds no barcode doesn't hold on to an earlier non-square pick.
        files["lp-back"] = _cover()
        row = store.get_media_art(1)
        store.upsert_media_art(1, source_key=row["source_key"], art=row["art"], back_cover=close_up)
        await service.rescan_release(store.get_release_by_id(1))
        assert store.get_media_art(1)["back_cover"] is None


async def test_round_artwork_with_a_barcode_is_the_back_cover_not_a_label(tmp_path: Path):
    back = _round_art_back()
    assert find_disc(back) is not None
    store = _store_with(tmp_path, {1: "Vinyl"})
    gallery = _Gallery(
        {
            1: [
                _photo("lp-front", kind="primary"),
                _photo("lp-back"),
                _photo("side-a"),
                _photo("side-b"),
            ]
        }
    )
    files = {"lp-back": back, "side-a": _record(label=False), "side-b": _record(label=False)}

    async def no_sleep(_s: float) -> None:
        return None

    async with httpx.AsyncClient(transport=_transport(files, [])) as client:
        service = MediaArtService(
            store, gallery, media_dir=tmp_path / "media", http_client=client, sleep_fn=no_sleep
        )
        await service.backfill()
        row = store.get_media_art(1)
        assert row["back_cover"] == "https://i.discogs.com/lp-back.jpg"
        assert _untagged(row["art"]["labels"]) == ["rel_1_face_1.jpg", "rel_1_face_2.jpg"]


@pytest.mark.skipif(shutil.which("tesseract") is None, reason="tesseract isn't installed")
async def test_back_cover_without_a_barcode_is_found_by_its_tracklist(tmp_path: Path):
    store = _store_with(tmp_path, {1: "Vinyl", 2: "Vinyl", 3: "CD", 4: "CD"})
    front = _photo("front", kind="primary")
    gallery = _Gallery(
        {
            1: [front, _photo("lp-back")],
            # Further into the gallery a tracklist is as likely an insert or inner sleeve.
            2: [front, _photo("plain"), _photo("lp-back")],
            # A square CD photo is a booklet page, not the tray card.
            3: [front, _photo("booklet")],
            4: [front, _photo("tray", 600, 470)],
        },
        details={
            "title": "Demo Album",
            "tracklist": [{"position": str(n), "title": t} for n, t in enumerate(_TRACKS, 1)],
        },
    )
    files = {
        "lp-back": _tracklist_sleeve(),
        "plain": _cover(),
        "booklet": _tracklist_sleeve(),
        "tray": _tracklist_sleeve(600, 470),
    }

    async def no_sleep(_s: float) -> None:
        return None

    async with httpx.AsyncClient(transport=_transport(files, [])) as client:
        service = MediaArtService(
            store, gallery, media_dir=tmp_path / "media", http_client=client, sleep_fn=no_sleep
        )
        await service.backfill()
        backs = {rid: store.get_media_art(rid)["back_cover"] for rid in (1, 2, 3, 4)}
        assert backs == {
            1: "https://i.discogs.com/lp-back.jpg",
            2: None,
            3: None,
            4: "https://i.discogs.com/tray.jpg",
        }


@pytest.mark.skipif(shutil.which("tesseract") is None, reason="tesseract isn't installed")
async def test_back_cover_listing_the_tracks_is_not_cropped_as_a_disc(tmp_path: Path):
    tray = _round_tray_card()
    assert find_disc(tray) is not None and not find_barcode(tray)
    store = _store_with(tmp_path, {1: "CD"})
    gallery = _Gallery(
        {1: [_photo("front", kind="primary"), _photo("tray", 600, 540), _photo("cd")]},
        details={
            "title": "Demo Album",
            "tracklist": [{"position": str(n), "title": t} for n, t in enumerate(_TRACKS, 1)],
        },
    )
    files = {"tray": tray, "cd": _record(label=False)}

    async def no_sleep(_s: float) -> None:
        return None

    async with httpx.AsyncClient(transport=_transport(files, [])) as client:
        service = MediaArtService(
            store, gallery, media_dir=tmp_path / "media", http_client=client, sleep_fn=no_sleep
        )

        def assert_tray_is_the_back() -> None:
            row = store.get_media_art(1)
            assert row["back_cover"] == "https://i.discogs.com/tray.jpg"
            assert _untagged(row["art"]["discs"]) == ["rel_1_face_1.jpg"]

        await service.backfill()
        assert_tray_is_the_back()
        await service.rescan_release(store.get_release_by_id(1))
        assert_tray_is_the_back()


@pytest.mark.skipif(shutil.which("tesseract") is None, reason="tesseract isn't installed")
async def test_vinyl_labels_listing_their_tracks_stay_labels(tmp_path: Path):
    side_a = _side_label("A", _TRACKS[:3])
    assert find_disc(side_a) is not None
    store = _store_with(tmp_path, {1: "Vinyl"})
    gallery = _Gallery(
        {1: [_photo("front", kind="primary"), _photo("side-a"), _photo("side-b")]},
        details={
            "title": "Demo Album",
            "tracklist": [{"position": str(n), "title": t} for n, t in enumerate(_TRACKS, 1)],
        },
    )
    files = {"side-a": side_a, "side-b": _side_label("B", _TRACKS[3:])}

    async def no_sleep(_s: float) -> None:
        return None

    async with httpx.AsyncClient(transport=_transport(files, [])) as client:
        service = MediaArtService(
            store, gallery, media_dir=tmp_path / "media", http_client=client, sleep_fn=no_sleep
        )
        await service.backfill()
        row = store.get_media_art(1)
        assert row["back_cover"] is None
        assert _untagged(row["art"]["labels"]) == ["rel_1_face_0.jpg", "rel_1_face_1.jpg"]


async def test_the_owners_back_cover_is_not_cropped_as_a_disc(tmp_path: Path):
    store = _store_with(tmp_path, {1: "CD"})
    tray = "https://i.discogs.com/tray.jpg"
    gallery = _Gallery({1: [_photo("front", kind="primary"), _photo("tray"), _photo("cd")]})
    files = {"tray": _record(label=False), "cd": _record(label=False)}

    async def no_sleep(_s: float) -> None:
        return None

    async with httpx.AsyncClient(transport=_transport(files, [])) as client:
        service = MediaArtService(
            store, gallery, media_dir=tmp_path / "media", http_client=client, sleep_fn=no_sleep
        )
        await service.backfill()
        row = store.get_media_art(1)
        assert _untagged(row["art"]["discs"]) == ["rel_1_face_0.jpg", "rel_1_face_1.jpg"]

        # An earlier back cover that's now cropped as a disc isn't kept.
        store.upsert_media_art(1, source_key=row["source_key"], art=row["art"], back_cover=tray)
        await service.rescan_release(store.get_release_by_id(1))
        assert store.get_media_art(1)["back_cover"] is None

        store.set_back_cover(1, tray)
        await service.rescan_release(store.get_release_by_id(1))
        assert _untagged(store.get_media_art(1)["art"]["discs"]) == ["rel_1_face_1.jpg"]


async def test_backfill_looks_again_for_back_covers_once(tmp_path: Path):
    store = _store_with(tmp_path, {rid: "Vinyl" for rid in (1, 2, 3, 4, 5, 6)})
    backs = {4: "plain", 5: "round-back", 6: "round-back"}
    gallery = _Gallery(
        {
            rid: [_photo("lp-front", kind="primary"), _photo(backs.get(rid, "lp-back"))]
            for rid in (1, 2, 3, 4, 5, 6)
        }
    )
    files = {
        "lp-back": _pinstriped_back(barcode=True),
        "plain": _pinstriped_back(barcode=False),
        "round-back": _round_art_back(),
    }
    art = {
        "labels": ["rel_1_label_0_0000abcd.jpg", "rel_1_label_1_0000abcd.jpg"],
        "discs": [],
        "shells": [],
    }
    # Scanned by the current detector, which missed the small barcode and the round-art back;
    # 2 was scanned by the AI and 3's owner removed the back cover.
    sleeves = ["https://i.discogs.com/inner-front.jpg", "https://i.discogs.com/inner-back.jpg"]
    store.upsert_media_art(1, source_key=f"{DETECTOR_VERSION}:cv", art=art, inner_sleeves=sleeves)
    store.upsert_media_art(2, source_key=f"{LLM_VERSION}:llm:model:hash", art=art)
    store.upsert_media_art(3, source_key=f"{DETECTOR_VERSION}:cv", art=art)
    store.upsert_media_art(4, source_key=f"{DETECTOR_VERSION}:cv", art=art)
    store.upsert_media_art(5, source_key=f"{DETECTOR_VERSION}:cv", art=art)
    # 6's cached art is a label crop of its back, which the recheck keeps.
    store.upsert_media_art(
        6,
        source_key=f"{DETECTOR_VERSION}:cv",
        art=art,
        sources={
            "rel_1_label_0_0000abcd.jpg": {"url": "https://i.discogs.com/round-back.jpg"},
        },
    )
    store.set_back_cover(3, None)

    async def no_sleep(_s: float) -> None:
        return None

    async with httpx.AsyncClient(transport=_transport(files, [])) as client:
        service = MediaArtService(
            store, gallery, media_dir=tmp_path / "media", http_client=client, sleep_fn=no_sleep
        )
        assert await service.backfill() == 2
        assert sorted(gallery.calls) == [1, 4, 5, 6]
        row = store.get_media_art(1)
        assert row["back_cover"] == "https://i.discogs.com/lp-back.jpg"
        assert row["art"] == art and row["source_key"] == f"{DETECTOR_VERSION}:cv"
        assert row["inner_sleeves"] == sleeves
        assert store.get_media_art(5)["back_cover"] == "https://i.discogs.com/round-back.jpg"
        assert all(store.get_media_art(rid)["back_cover"] is None for rid in (2, 3, 4, 6))

        gallery.calls.clear()
        assert await service.backfill() == 0
        assert gallery.calls == []


def _app_for(tmp_path: Path, store: VinylStore) -> TestClient:
    settings = Settings(
        data_dir=tmp_path,
        db_path=tmp_path / "vinyl.db",
        static_dir=tmp_path / "nonexistent",
        discogs_token="",
        discogs_username="",
        discogs_env_file=None,
        legacy_vinyl_dir=None,
        enable_scheduler=False,
    )
    return TestClient(create_app(settings=settings, store=store))


def test_release_detail_and_showcase_export_media_art(tmp_path: Path):
    store = _store_with(tmp_path, {9001: "Vinyl"})
    media_dir = tmp_path / "covers" / "media"
    media_dir.mkdir(parents=True)
    (media_dir / "rel_9001_face_2_0123abcd.jpg").write_bytes(_record(label=False))
    store.upsert_media_art(
        9001,
        source_key="k",
        art={
            "labels": ["rel_9001_face_2_0123abcd.jpg", "rel_9001_face_9_0123abcd.jpg"],
            "discs": [],
            "shells": [],
        },
    )
    client = _app_for(tmp_path, store)
    labels = client.get("/api/collection/9001").json()["media_art"]["labels"]
    assert len(labels) == 1
    assert labels[0].startswith("/api/covers/9001/media-art/rel_9001_face_2_0123abcd.jpg?v=")
    image = client.get(labels[0])
    assert image.status_code == 200 and image.headers["content-type"] == "image/jpeg"
    assert client.get("/api/covers/9001/media-art/rel_9001_face_9_0123abcd.jpg").status_code == 404

    payload, _covers = build_showcase_payload(store, covers_dir=tmp_path / "covers")
    item = payload["items"][0]
    assert item["media_art"]["labels"][0].startswith(
        "./covers/media/rel_9001_face_2_0123abcd.jpg?v="
    )
    dist_dir = tmp_path / "dist"
    dist_dir.mkdir()
    (dist_dir / "index.html").write_text("<html></html>", "utf-8")
    export_dir = tmp_path / "export"
    ShowcaseExporter(
        store, covers_dir=tmp_path / "covers", dist_dir=dist_dir, export_dir=export_dir
    ).export_now()
    assert (export_dir / "covers" / "media" / "rel_9001_face_2_0123abcd.jpg").is_file()
    assert not list((export_dir / "covers" / "thumbs").glob("rel_9001_face*"))


def test_media_art_urls_stay_cached_until_a_rescan_replaces_the_files(tmp_path: Path):
    name = "rel_9001_label_1_0123abcd.jpg"
    (tmp_path / name).write_bytes(_record(label=True))
    row = {
        "art": {"labels": [name], "discs": [], "shells": []},
        "source_key": "3:aaaa0123abcd",
        "updated_at": "2026-01-01T00:00:00+00:00",
    }
    first = media_art_urls(9001, row, "/m/", media_dir=tmp_path)
    assert first is not None and first["labels"][0].startswith(f"/m/{name}?v=")
    # The monthly re-check touches the row but finds the same photos.
    rechecked = {**row, "updated_at": "2026-02-01T00:00:00+00:00"}
    assert media_art_urls(9001, rechecked, "/m/", media_dir=tmp_path) == first
    # A newer detector writes new crops under the same file name.
    rescanned = {**row, "source_key": "4:aaaa0123abcd"}
    assert media_art_urls(9001, rescanned, "/m/", media_dir=tmp_path) != first


def test_media_art_switches_off_per_release_and_in_settings(tmp_path: Path):
    store = _store_with(tmp_path, {9001: "Vinyl", 9002: "Cassette"})
    media_dir = tmp_path / "covers" / "media"
    media_dir.mkdir(parents=True)
    name = "rel_9001_face_2_0123abcd.jpg"
    (media_dir / name).write_bytes(_record(label=False))
    store.upsert_media_art(9001, source_key="k", art={"labels": [name], "discs": [], "shells": []})
    client = _app_for(tmp_path, store)
    dist_dir = tmp_path / "dist"
    dist_dir.mkdir()
    (dist_dir / "index.html").write_text("<html></html>", "utf-8")
    export_dir = tmp_path / "export"
    exporter = ShowcaseExporter(
        store, covers_dir=tmp_path / "covers", dist_dir=dist_dir, export_dir=export_dir
    )

    def showcase_art() -> dict | None:
        payload, _covers = build_showcase_payload(store, covers_dir=tmp_path / "covers")
        return next(i for i in payload["items"] if i["release_id"] == 9001)["media_art"]

    # Back to the drawn labels for one release, in the dashboard and the showcase.
    res = client.put("/api/covers/9001/media-art", json={"hidden": True}).json()
    assert res == {"release_id": 9001, "media_art": None, "media_art_hidden": True}
    detail = client.get("/api/collection/9001").json()
    assert detail["media_art"] is None and detail["media_art_hidden"] is True
    assert showcase_art() is None
    # A later rescan keeps the choice.
    store.upsert_media_art(9001, source_key="k2", art={"labels": [name], "discs": [], "shells": []})
    assert client.get("/api/collection/9001").json()["media_art"] is None

    res = client.put("/api/covers/9001/media-art", json={"hidden": False}).json()
    assert res["media_art_hidden"] is False and len(res["media_art"]["labels"]) == 1
    exporter.export_now()
    assert (export_dir / "covers" / "media" / name).is_file()

    # A release that hasn't been scanned yet keeps the choice and is still scanned next time.
    client.put("/api/covers/9002/media-art", json={"hidden": True})
    row = store.get_media_art(9002)
    assert row["hidden"] is True and row["source_key"] == ""
    assert client.put("/api/covers/404/media-art", json={"hidden": True}).status_code == 404

    # Settings switch it off everywhere.
    assert client.get("/api/settings").json()["media_art_enabled"] is True
    assert client.patch("/api/settings", json={"media_art_enabled": False}).status_code == 200
    detail = client.get("/api/collection/9001").json()
    assert detail["media_art"] is None and detail["media_art_hidden"] is False
    assert showcase_art() is None
    exporter.export_now()
    assert not (export_dir / "covers" / "media" / name).exists()

    client.patch("/api/settings", json={"media_art_enabled": True})
    assert len(client.get("/api/collection/9001").json()["media_art"]["labels"]) == 1


# ── PR 2: Opt-in Vision LLM Gallery Assist Tests ──────────────────────────────


class _FakeLLM:
    def __init__(
        self,
        responses: list[dict | Exception] | None = None,
        *,
        api_key: str | None = "test-key",
        default_model: str = "google/gemini-2.5-flash-lite",
    ) -> None:
        self.api_key = api_key
        self.default_model = default_model
        self._responses = list(responses or [])
        self.calls: list[dict] = []

    @property
    def is_configured(self) -> bool:
        return bool(self.api_key)

    async def chat_json(
        self,
        messages: list[dict],
        *,
        max_tokens: int = 1200,
        temperature: float = 0.0,
        model: str | None = None,
        json_schema: dict | None = None,
        plugins: list[dict] | None = None,
    ) -> tuple[dict, dict]:
        self.calls.append(
            {
                "messages": messages,
                "max_tokens": max_tokens,
                "temperature": temperature,
                "model": model or self.default_model,
            }
        )
        if not self._responses:
            raise AssertionError("Unexpected LLM call")
        item = self._responses.pop(0)
        if isinstance(item, Exception):
            raise item
        return item, {"model": model or self.default_model, "total_tokens": 100}


def test_media_art_llm_models_and_format_description():
    from app.services.media_art_llm import (
        MEDIA_ART_AI_BUDGET_MODEL,
        MEDIA_ART_AI_DEFAULT_MODEL,
        available_media_art_ai_models,
        describe_release_discs,
        resolve_media_art_ai_model,
        side_letter,
    )

    presets = available_media_art_ai_models(MEDIA_ART_AI_BUDGET_MODEL)
    assert [m["id"] for m in presets] == [MEDIA_ART_AI_DEFAULT_MODEL, MEDIA_ART_AI_BUDGET_MODEL]

    with_custom = available_media_art_ai_models("qwen2.5vl:7b")
    assert len(with_custom) == 3
    assert with_custom[2]["id"] == "qwen2.5vl:7b"
    assert with_custom[2]["tier"] == "custom"

    assert (
        resolve_media_art_ai_model(
            None, saved_model=None, server_default_model=MEDIA_ART_AI_BUDGET_MODEL
        )
        == MEDIA_ART_AI_BUDGET_MODEL
    )
    assert (
        resolve_media_art_ai_model(
            None,
            saved_model=None,
            saved_default_model="anthropic/claude-3.5-sonnet",
            server_default_model=MEDIA_ART_AI_BUDGET_MODEL,
        )
        == "anthropic/claude-3.5-sonnet"
    )
    assert (
        resolve_media_art_ai_model(
            MEDIA_ART_AI_BUDGET_MODEL,
            saved_model=MEDIA_ART_AI_DEFAULT_MODEL,
            server_default_model="qwen2.5vl:7b",
        )
        == MEDIA_ART_AI_BUDGET_MODEL
    )
    assert (
        resolve_media_art_ai_model(
            None, saved_model="qwen2.5vl:7b", server_default_model="qwen2.5vl:7b"
        )
        == "qwen2.5vl:7b"
    )
    assert (
        resolve_media_art_ai_model(
            "llama3.2-vision:11b",
            saved_model=None,
            server_default_model=MEDIA_ART_AI_BUDGET_MODEL,
        )
        == "llama3.2-vision:11b"
    )
    try:
        resolve_media_art_ai_model(
            "bad model with spaces",
            saved_model=None,
            server_default_model=MEDIA_ART_AI_BUDGET_MODEL,
        )
    except ValueError:
        pass
    else:
        raise AssertionError("invalid model with whitespace must raise ValueError")

    # Bijective base-26 side letters
    assert side_letter(0) == "A"
    assert side_letter(25) == "Z"
    assert side_letter(26) == "AA"
    assert side_letter(27) == "AB"

    # Compound vinyl 2LP + 7" + Picture Disc + 64-disc cap
    compound = describe_release_discs(
        [
            {"name": "Vinyl", "qty": "2", "text": "Black", "descriptions": ["LP", "Album"]},
            {"name": "Vinyl", "qty": "1", "text": "", "descriptions": ['7"', "Picture Disc"]},
        ],
        "vinyl",
    )
    assert len(compound) == 3
    assert compound[0]["sides"] == ["A", "B"] and compound[0]["is_picture_disc"] is False
    assert compound[2]["sides"] == ["E", "F"] and compound[2]["is_picture_disc"] is True

    mega = describe_release_discs(
        [{"name": "Vinyl", "qty": "80", "text": "", "descriptions": ["LP"]}], "vinyl"
    )
    assert len(mega) == 64

    optical = describe_release_discs(
        [{"name": "SACD", "qty": "2", "text": "", "descriptions": []}], "optical"
    )
    assert len(optical) == 2 and optical[0]["medium"] == "optical"

    cassettes = describe_release_discs(
        [{"name": "Cassette", "qty": "2", "text": "Chrome", "descriptions": []}], "cassette"
    )
    assert len(cassettes) == 2 and cassettes[1]["sides"] == ["C", "D"]


def test_build_contact_sheets_and_prompt_guardrails():
    from types import SimpleNamespace

    from app.services.media_art_llm import (
        BG_COLOR,
        CELL_IMG,
        GUTTER,
        HEADER_H,
        build_contact_sheets,
        build_media_art_prompt,
    )

    small_thumb = _jpeg(Image.new("RGB", (90, 90), "#aa2222"))
    large_thumb = _jpeg(Image.new("RGB", (240, 160), "#2255aa"))
    photos = [
        SimpleNamespace(
            url=f"https://i.discogs.com/h:600/w:600/p{i}.jpg",
            thumbnail=f"https://i.discogs.com/t{i}.jpg",
            aspect=None if i == 1 else (2.2 if i == 2 else (0.75 if i == 3 else 1.0)),
        )
        for i in range(1, 75)  # 74 provided -> capped at 72 -> 6 sheets
    ]
    thumbs = [small_thumb if i == 0 else large_thumb for i in range(74)]
    sheets, meta = build_contact_sheets(photos, thumbs)
    assert len(sheets) == 6
    assert len(meta) == 72
    assert meta[0]["aspect_source"] == "url" and "square" in meta[0]["aspect_desc"]
    assert meta[1]["aspect_source"] == "metadata" and "very wide" in meta[1]["aspect_desc"]
    assert meta[2]["aspect_source"] == "metadata" and "tall" in meta[2]["aspect_desc"]

    # Check canvas dimensions, #6b7280 background, white 22px header bar, and 1:1 native paste
    with Image.open(io.BytesIO(sheets[0])) as sheet:
        exp_w = GUTTER + 4 * (CELL_IMG + GUTTER)
        exp_h = GUTTER + 3 * (HEADER_H + CELL_IMG + GUTTER)
        assert sheet.size == (exp_w, exp_h)
        assert all(abs(a - b) <= 6 for a, b in zip(sheet.getpixel((2, 2)), BG_COLOR))
        # White top header bar pixel inside cell 1
        hp = sheet.getpixel((GUTTER + 5, GUTTER + 5))
        assert min(hp) > 235
        # Small 90x90 thumb is centered without upscaling: margin at GUTTER+5 should stay grey
        mp = sheet.getpixel((GUTTER + 5, GUTTER + HEADER_H + 5))
        assert all(abs(a - b) <= 10 for a, b in zip(mp, BG_COLOR))

    prompt = build_media_art_prompt(
        title="Nocturne Echoes",
        artists=["Synthetic Quartet"],
        discs=[{"label": "Disc 1: Vinyl (Sides A/B)"}],
        tiles_meta=meta[:3],
        num_sheets=1,
    )
    for cat in (
        "round_vinyl_disc",
        "round_label_closeup",
        "picture_disc",
        "optical_disc",
        "cassette_shell",
        "outer_back_cover",
        "gatefold_spread",
        "gatefold_panel",
        "inner_sleeve",
        "insert_or_booklet",
        "sticker_or_obi",
        "other",
    ):
        assert cat in prompt
    assert "inner_sleeve_or_insert" not in prompt
    assert "Do NOT assume tile #1 is the back cover" in prompt


def test_validate_llm_assignments_guards():
    from app.services.media_art_llm import validate_llm_assignments

    discs = [
        {"disc": 1, "medium": "vinyl", "sides": ["A", "B"], "is_picture_disc": False},
        {"disc": 2, "medium": "vinyl", "sides": ["C", "D"], "is_picture_disc": True},
    ]
    tiles_meta = [
        {"tile": 1, "aspect": 1.0},  # back cover
        {"tile": 2, "aspect": 1.0},  # sleeve trap
        {"tile": 3, "aspect": 1.0},  # real round vinyl
        {"tile": 4, "aspect": 1.0},  # real round vinyl on picture disc format
        {"tile": 5, "aspect": 1.9},  # wide aspect fail for round vinyl
        {"tile": 6, "aspect": 0.75},  # tall closeup ok (0.68..1.45)
        {"tile": 7, "aspect": 1.8},  # wide back cover fail
    ]
    parsed = {
        "tiles": [
            {"tile": 1, "category": "outer_back_cover"},
            {"tile": 2, "category": "insert_or_booklet"},
            {"tile": 3, "category": "round_vinyl_disc"},
            {"tile": 4, "category": "round_vinyl_disc"},
            {"tile": 5, "category": "round_vinyl_disc"},
            {"tile": 6, "category": "round_label_closeup"},
            {"tile": 7, "category": "outer_back_cover"},
        ],
        "assignments": {
            "discs": [
                {"disc": 1, "front": 3, "back": {"tile": None, "kind": None}},
                {"disc": 2, "front": 4, "back": 3},  # dup of d1.front
                {"disc": 3, "front": 6, "back": None},  # disc out of range
            ],
            "back_cover": 1,
        },
    }
    res = validate_llm_assignments(parsed, kind="vinyl", discs=discs, tiles_meta=tiles_meta)
    assert res["back_cover"] == 1
    assert res["discs"][0] == {
        "disc": 1,
        "front": {"tile": 3, "kind": "round_vinyl_disc"},
        "back": None,
    }
    assert res["discs"][1] == {
        "disc": 2,
        "front": {"tile": 4, "kind": "picture_disc"},
        "back": None,
    }
    assert any(d["reason"].startswith("duplicate_of_") for d in res["dropped"])
    assert any(d["reason"] == "disc_out_of_range" for d in res["dropped"])
    assert any(o["to"] == "picture_disc" for o in res["overridden"])

    # Reject sleeve trap & bad aspect gates & bad back_cover
    parsed2 = {
        "tiles": parsed["tiles"],
        "assignments": {
            "discs": [
                {"disc": 1, "front": 2, "back": 5},
                {"disc": 2, "front": 6, "back": None},
            ],
            "back_cover": 7,
        },
    }
    res2 = validate_llm_assignments(parsed2, kind="vinyl", discs=discs, tiles_meta=tiles_meta)
    assert res2["discs"][0]["front"] is None and res2["discs"][0]["back"] is None
    assert res2["discs"][1]["front"] == {"tile": 6, "kind": "round_label_closeup"}
    assert res2["back_cover"] is None

    # Optical normalizes round_vinyl_disc -> optical_disc; cassette enforces 1.20..1.95
    opt_res = validate_llm_assignments(
        {
            "tiles": [{"tile": 1, "category": "round_vinyl_disc"}],
            "assignments": {"discs": [{"disc": 1, "front": 1, "back": None}], "back_cover": None},
        },
        kind="optical",
        discs=[{"disc": 1, "medium": "optical", "sides": ["face"], "is_picture_disc": False}],
        tiles_meta=[{"tile": 1, "aspect": 1.0}],
    )
    assert opt_res["discs"][0]["front"] == {"tile": 1, "kind": "optical_disc"}

    cass_res = validate_llm_assignments(
        {
            "tiles": [
                {"tile": 1, "category": "cassette_shell"},
                {"tile": 2, "category": "cassette_shell"},
            ],
            "assignments": {
                "discs": [{"disc": 1, "front": 1, "back": 2}],
                "back_cover": None,
            },
        },
        kind="cassette",
        discs=[{"disc": 1, "medium": "cassette", "sides": ["A", "B"], "is_picture_disc": False}],
        tiles_meta=[{"tile": 1, "aspect": 1.56}, {"tile": 2, "aspect": 0.95}],
    )
    assert cass_res["discs"][0]["front"] == {"tile": 1, "kind": "cassette_shell"}
    assert cass_res["discs"][0]["back"] is None


def test_crop_llm_media_image_all_four_polishes():
    from app.services.media_art_llm import crop_llm_media_image_debug

    # Polish 1: concentric decorative inner ring + outer paper label -> picks outermost strong ring
    size = 400
    c = size // 2
    im = Image.new("RGB", (size, size), "#d8d5ce")
    d = ImageDraw.Draw(im)
    r_out = int(size * 0.47)
    d.ellipse((c - r_out, c - r_out, c + r_out, c + r_out), fill="#121316")
    r_lbl_outer = int(size * 0.19)  # ~0.40 * r_out
    r_lbl_inner = int(size * 0.145)  # decorative inner ring inside label
    d.ellipse((c - r_lbl_outer, c - r_lbl_outer, c + r_lbl_outer, c + r_lbl_outer), fill="#e8dcc4")
    d.ellipse((c - r_lbl_inner, c - r_lbl_inner, c + r_lbl_inner, c + r_lbl_inner), fill="#8c2323")
    _jpeg_bytes, box, method = crop_llm_media_image_debug(_jpeg(im), "round_vinyl_disc")
    assert "->ir(" in method
    cropped_half = (box[2] - box[0]) / 2.0
    assert cropped_half >= size * 0.175

    # Polish 2: off-center outer disc with flat interior -> fb175_outer centered on outer disc
    im2 = Image.new("RGB", (size, size), "#e6e3dc")
    d2 = ImageDraw.Draw(im2)
    ocx, ocy, r_off = int(size * 0.56), int(size * 0.47), int(size * 0.41)
    d2.ellipse((ocx - r_off, ocy - r_off, ocx + r_off, ocy + r_off), fill="#141518")
    _jpeg_bytes2, box2, method2 = crop_llm_media_image_debug(_jpeg(im2), "round_vinyl_disc")
    assert "fb175_outer(" in method2
    box2_cx = (box2[0] + box2[2]) / 2.0
    assert box2_cx > size * 0.53  # follows shifted outer disc center

    # Polish 3: gradient-only inner label stays within +/-2px det drift of outer center
    im3 = Image.new("RGB", (size, size), "#e6e3dc")
    d3 = ImageDraw.Draw(im3)
    d3.ellipse((c - r_out, c - r_out, c + r_out, c + r_out), fill="#141518")
    # Paint a 135-deg bright crescent so ring coverage stays < 0.55 while mean gradient >= 28
    r_hc = int(size * 0.17)
    d3.pieslice((c - r_hc, c - r_hc, c + r_hc, c + r_hc), 0, 135, fill="#f2d7b6")
    _jpeg_bytes3, box3, method3 = crop_llm_media_image_debug(_jpeg(im3), "round_vinyl_disc")
    assert "->hc(" in method3
    assert abs(((box3[0] + box3[2]) / 2.0) - c) <= size * 0.025

    # Polish 4: dark picture disc with weak small inner circle falls through to fb_r48
    im4 = Image.new("RGB", (size, size), "#16171b")
    d4 = ImageDraw.Draw(im4)
    # Draw subtle outer disc nearly matching background, plus a broken smaller ring at r=0.37*size
    ro4 = int(size * 0.48)
    d4.ellipse((c - ro4, c - ro4, c + ro4, c + ro4), fill="#191a1f")
    r_small = int(size * 0.37)
    d4.arc((c - r_small, c - r_small, c + r_small, c + r_small), 10, 205, fill="#b0b4be", width=6)
    _jpeg_bytes4, box4, method4 = crop_llm_media_image_debug(_jpeg(im4), "picture_disc")
    assert method4.startswith("fb_r48(")
    assert (box4[2] - box4[0]) >= int(size * 0.94)


def test_parse_source_key_and_sparse_slots_roundtrip(tmp_path: Path):
    from app.services.media_art import media_art_files, media_art_urls, parse_source_key

    h = "a" * 64
    assert parse_source_key(f"4:{h}") == ("4", None, h)
    assert parse_source_key(f"4:llm:google/gemini-3.5-flash-lite:{h}") == (
        "4",
        "google/gemini-3.5-flash-lite",
        h,
    )
    assert parse_source_key(f"4:llm:qwen2.5vl:7b:{h}") == ("4", "qwen2.5vl:7b", h)
    assert parse_source_key("0123456789abcdef") == (None, None, None)
    assert parse_source_key("") == (None, None, None)

    store = _store_with(tmp_path, {9001: "Vinyl"})
    media_dir = tmp_path / "covers" / "media"
    media_dir.mkdir(parents=True)
    l2 = "rel_9001_label_2_0123abcd.jpg"
    p0 = "rel_9001_face_0_0123abcd.jpg"
    (media_dir / l2).write_bytes(_record(label=False))
    (media_dir / p0).write_bytes(_record(label=False))
    store.upsert_media_art(
        9001,
        source_key=f"4:llm:google/gemini-3.5-flash-lite:{h}",
        art={"labels": ["", "", l2, ""], "discs": [p0, ""], "shells": ["", ""]},
    )
    row = store.get_media_art(9001)
    files = media_art_files(9001, row, media_dir=media_dir)
    assert files == {"labels": ["", "", l2, ""], "discs": [p0, ""], "shells": []}
    urls = media_art_urls(9001, row, "/api/covers/9001/media-art/", media_dir=media_dir)
    assert urls["labels"][0] == "" and urls["labels"][1] == "" and l2 in urls["labels"][2]
    assert p0 in urls["discs"][0] and urls["discs"][1] == ""
    assert urls["shells"] == []

    # Showcase exporter skips "" entries cleanly while preserving sparse URL list
    payload, covers = build_showcase_payload(store, covers_dir=tmp_path / "covers")
    assert f"media/{l2}" in covers and f"media/{p0}" in covers
    assert "media/" not in covers
    assert payload["items"][0]["media_art"]["labels"][0] == ""
    assert l2 in payload["items"][0]["media_art"]["labels"][2]


async def test_media_art_llm_cache_protection_and_auto_fallback(tmp_path: Path):
    from app.services.llm_client import LLMError
    from app.services.media_art import parse_source_key

    store = _store_with(tmp_path, {1: "Vinyl"})
    gallery = _Gallery({1: [_photo("back"), _photo("side-a")]})
    files = {"back": _cover(), "side-a": _record(label=True)}
    llm = _FakeLLM(
        [
            # First call fails when fallback is ON -> graceful CV result preserved
            LLMError("boom"),
            # Second call succeeds on explicit ai_scan_release
            {
                "tiles": [
                    {"tile": 1, "category": "outer_back_cover"},
                    {"tile": 2, "category": "round_vinyl_disc"},
                ],
                "assignments": {
                    "discs": [{"disc": 1, "front": 2, "back": None}],
                    "back_cover": 1,
                },
            },
        ]
    )

    async def no_sleep(_s: float) -> None:
        return None

    media = tmp_path / "media"
    async with httpx.AsyncClient(transport=_transport(files, [])) as client:
        service = MediaArtService(
            store, gallery, media_dir=media, llm_client=llm, http_client=client, sleep_fn=no_sleep
        )
        # Default fallback is OFF -> LLM is not called even though CV finds < 2 sides
        assert store.get_settings()["media_art_ai_fallback"] is False
        await service.refresh(store.get_release_by_id(1))
        assert len(llm.calls) == 0

        # Turn auto-fallback ON and force rescan -> LLMError is caught gracefully, CV key saved
        store.update_settings({"media_art_ai_fallback": True})
        with store.connect() as conn:
            conn.execute("UPDATE media_art SET source_key = '3:old' WHERE release_id = 1")
        await service.refresh(store.get_release_by_id(1))
        assert len(llm.calls) == 1
        assert store.get_media_art(1)["source_key"].startswith(f"{DETECTOR_VERSION}:")
        assert ":llm:" not in store.get_media_art(1)["source_key"]

        # Explicit AI scan succeeds and saves 4:llm:<model>:<hash>
        res = await service.ai_scan_release(
            store.get_release_by_id(1), model="google/gemini-3.5-flash-lite"
        )
        assert res["matched_sides"] == 1 and res["back_cover_found"] is True
        assert res["model_used"] == "google/gemini-3.5-flash-lite"
        assert res["media_art"]["labels"][0] != "" and res["media_art"]["labels"][1] == ""
        row = store.get_media_art(1)
        assert parse_source_key(row["source_key"])[1] == "google/gemini-3.5-flash-lite"

        # Routine CV refresh preserves LLM row for the same gallery hash
        calls_before = len(llm.calls)
        assert await service.refresh(store.get_release_by_id(1)) is False
        assert store.get_media_art(1)["source_key"] == row["source_key"]
        assert len(llm.calls) == calls_before


def test_media_art_ai_api_endpoints_and_settings_validation(tmp_path: Path):
    from app.services.llm_client import LLMError

    store = _store_with(tmp_path, {101: "Vinyl", 102: "File"})
    # Make release 102 digital-only
    with store.connect() as conn:
        conn.execute(
            "UPDATE releases SET formats_json = ? WHERE release_id = 102",
            ('[{"name":"File","qty":"1","descriptions":["MP3"]}]',),
        )
    gallery = _Gallery({101: [_photo("p1"), _photo("p2")]})
    files = {"p1": _cover(), "p2": _record(label=True)}
    llm = _FakeLLM(
        [
            {
                "tiles": [
                    {"tile": 1, "category": "outer_back_cover"},
                    {"tile": 2, "category": "round_vinyl_disc"},
                ],
                "assignments": {
                    "discs": [{"disc": 1, "front": 2, "back": None}],
                    "back_cover": 1,
                },
            },
            LLMError("upstream down"),
        ]
    )
    settings = Settings(
        data_dir=tmp_path,
        db_path=tmp_path / "vinyl.db",
        static_dir=tmp_path / "nonexistent",
        discogs_token="tok",
        discogs_username="demo",
        discogs_env_file=None,
        legacy_vinyl_dir=None,
        enable_scheduler=False,
    )
    app = create_app(settings=settings, store=store, discogs_client=gallery, llm_client=llm)
    app.state.media_art_service._http_client = httpx.AsyncClient(transport=_transport(files, []))

    async def no_sleep(_s: float) -> None:
        return None

    app.state.media_art_service._sleep = no_sleep
    client = TestClient(app)

    # Status + settings defaults & validation
    st = client.get("/api/covers/media-art/status").json()
    assert st["llm_configured"] is True
    assert st["ai_fallback_enabled"] is False
    assert st["ai_model"] == "google/gemini-2.5-flash-lite"
    assert st["effective_default_model"] == "google/gemini-2.5-flash-lite"
    assert st["media_art_model_override"] == ""
    assert st["missing_or_incomplete"] == 1
    assert client.get("/api/covers/media-art/status?model=bad%20model").status_code == 400

    assert (
        client.patch("/api/settings", json={"media_art_ai_model": "bad model"}).status_code == 422
    )
    r_reset = client.patch("/api/settings", json={"media_art_ai_model": ""})
    assert r_reset.status_code == 200
    assert r_reset.json()["media_art_ai_model"] == ""
    r_budget = client.patch(
        "/api/settings",
        json={"media_art_ai_model": "google/gemini-2.5-flash-lite", "media_art_ai_fallback": True},
    )
    assert r_budget.status_code == 200
    assert r_budget.json()["media_art_ai_fallback"] is True

    # CSRF check on mutating route
    csrf_resp = client.post(
        "/api/covers/101/media-art/ai-scan",
        json={"model": "google/gemini-3.5-flash-lite"},
        headers={"Origin": "https://evil.example"},
    )
    assert csrf_resp.status_code == 403

    # 404 / 400 validation
    assert client.post("/api/covers/99999/media-art/ai-scan", json={}).status_code == 404
    assert client.post("/api/covers/102/media-art/ai-scan", json={}).status_code == 400
    assert (
        client.post("/api/covers/101/media-art/ai-scan", json={"model": "bad model"}).status_code
        == 400
    )

    # Successful scan with model override
    ok = client.post(
        "/api/covers/101/media-art/ai-scan", json={"model": "google/gemini-3.5-flash-lite"}
    )
    assert ok.status_code == 200
    body = ok.json()
    assert body["model_used"] == "google/gemini-3.5-flash-lite"
    assert body["matched_sides"] == 1
    assert body["back_cover_found"] is True
    assert body["back_cover_automatic"] is True
    cached_row = store.get_media_art(101)
    cached_files = sorted(p.name for p in (tmp_path / "covers" / "media").iterdir())

    # LLM failure returns 502 and leaves existing cache untouched
    fail = client.post(
        "/api/covers/101/media-art/ai-scan", json={"model": "google/gemini-2.5-flash-lite"}
    )
    assert fail.status_code == 502
    assert store.get_media_art(101) == cached_row
    assert sorted(p.name for p in (tmp_path / "covers" / "media").iterdir()) == cached_files

    # Missing count is 0 for 3.5 Flash-Lite (already scanned by 3.5), 1 for 2.5 Flash-Lite
    st_35 = client.get(
        "/api/covers/media-art/status?model=google/gemini-3.5-flash-lite"
    ).json()
    st_25 = client.get(
        "/api/covers/media-art/status?model=google/gemini-2.5-flash-lite"
    ).json()
    assert st_35["missing_or_incomplete"] == 0
    assert st_25["missing_or_incomplete"] == 1

    # Batch ai-assist & ai-scan when LLM unconfigured return 503
    unconf_app = create_app(
        settings=settings, store=store, discogs_client=gallery, llm_client=_FakeLLM(api_key=None)
    )
    unconf_client = TestClient(unconf_app)
    assert (
        unconf_client.post("/api/covers/media-art/ai-assist", json={"scope": "missing"}).status_code
        == 503
    )
    assert unconf_client.post("/api/covers/101/media-art/ai-scan", json={}).status_code == 503

    # Batch ai-assist accepted (202) and cancel returns 200
    assist_res = client.post(
        "/api/covers/media-art/ai-assist",
        json={"scope": "missing", "model": "google/gemini-3.5-flash-lite"},
    )
    assert assist_res.status_code == 202
    assert assist_res.json()["ai_total"] == 0
    assert client.post("/api/covers/media-art/ai-assist/cancel").status_code == 200


def test_closeup_guard_and_prompt_guidance():
    from app.services.media_art_llm import (
        build_media_art_prompt,
        crop_llm_media_image_debug,
        format_media_art_model_short_label,
    )

    assert format_media_art_model_short_label("google/gemini-3.5-flash-lite") == "3.5 Flash-Lite"
    assert format_media_art_model_short_label("google/gemini-2.5-flash-lite") == "2.5 Flash-Lite"
    assert format_media_art_model_short_label("vendor/very-long-custom-vision-model-slug-v9") == (
        "very-long-custom-vision-"
    )

    prompt = build_media_art_prompt(
        title="Nocturne Echoes",
        artists=["Synthetic Quartet"],
        discs=[{"label": "Disc 1: Vinyl (Sides A/B)"}],
        tiles_meta=[{"tile": 1, "aspect_desc": "1.00 square"}],
        num_sheets=1,
    )
    assert "wide band of vinyl grooves" in prompt
    assert "embossed pressing ring" in prompt
    assert "illustrated textless label" in prompt
    assert "sibling sides shot at the same zoom" in prompt

    # Tight label close-up with embossed pressing ring (r=0.16) + graphics reaching r=0.48
    size = 480
    c = size // 2
    cu = Image.new("RGB", (size, size), "#16171a")
    d = ImageDraw.Draw(cu)
    r_outer = int(size * 0.48)
    d.ellipse((c - r_outer, c - r_outer, c + r_outer, c + r_outer), fill="#e8ddc4")
    r_press = int(size * 0.16)
    # Realistic embossed pressing ring shadow (~260 deg) so ring coverage stays < 0.85
    d.arc((c - r_press, c - r_press, c + r_press, c + r_press), 20, 280, fill="#2c241b", width=5)
    d.arc((c - r_press, c - r_press, c + r_press, c + r_press), 280, 20, fill="#d2c6b0", width=3)
    for k in (0.28, 0.34, 0.40, 0.44):
        for n in range(36):
            a = 2 * math.pi * n / 36
            x, y = c + size * k * math.cos(a), c + size * k * math.sin(a)
            d.ellipse((x - 5, y - 5, x + 5, y + 5), fill="#1f2328")
    d.ellipse((c - 18, c - 18, c + 18, c + 18), fill="#16171a")
    _jb, cu_box, cu_method = crop_llm_media_image_debug(_jpeg(cu), "round_vinyl_disc")
    assert cu_method.startswith("auto_cu_guard("), f"unexpected method: {cu_method}"
    assert (cu_box[2] - cu_box[0]) >= int(size * 0.85)

    # Whole LP (r=0.48 black vinyl, r=0.17 red label) still crops inner label
    _jb2, lp_box, lp_method = crop_llm_media_image_debug(
        _record(label=True, size=480), "round_vinyl_disc"
    )
    assert not lp_method.startswith("auto_cu_guard("), f"unexpected guard: {lp_method}"
    assert (lp_box[2] - lp_box[0]) <= int(480 * 0.45)

    # Margined whole LP (r=0.40 vinyl, r=0.14 label) still crops inner label
    ml = Image.new("RGB", (size, size), "#e6e3dc")
    dm = ImageDraw.Draw(ml)
    r_mv = int(size * 0.40)
    r_ml = int(size * 0.14)
    dm.ellipse((c - r_mv, c - r_mv, c + r_mv, c + r_mv), fill="#111111")
    dm.ellipse((c - r_ml, c - r_ml, c + r_ml, c + r_ml), fill="#c0392b")
    _jb3, ml_box, ml_method = crop_llm_media_image_debug(_jpeg(ml), "round_vinyl_disc")
    assert not ml_method.startswith("auto_cu_guard("), f"unexpected guard: {ml_method}"
    assert (ml_box[2] - ml_box[0]) <= int(size * 0.45)

    # r=0.43 high-density label close-up (outer_density >= 0.11, pressing ring r=0.16)
    cu43 = Image.new("RGB", (size, size), "#16171a")
    d43 = ImageDraw.Draw(cu43)
    r_outer43 = int(size * 0.43)
    d43.ellipse((c - r_outer43, c - r_outer43, c + r_outer43, c + r_outer43), fill="#e8ddc4")
    d43.arc((c - r_press, c - r_press, c + r_press, c + r_press), 20, 280, fill="#2c241b", width=5)
    d43.arc((c - r_press, c - r_press, c + r_press, c + r_press), 280, 20, fill="#d2c6b0", width=3)
    for k in (0.24, 0.30, 0.36):
        for n in range(36):
            a = 2 * math.pi * n / 36
            x, y = c + size * k * math.cos(a), c + size * k * math.sin(a)
            d43.ellipse((x - 5, y - 5, x + 5, y + 5), fill="#1f2328")
    d43.ellipse((c - 18, c - 18, c + 18, c + 18), fill="#16171a")
    _jb4, cu43_box, cu43_method = crop_llm_media_image_debug(_jpeg(cu43), "round_vinyl_disc")
    assert cu43_method.startswith("auto_cu_guard("), f"unexpected method: {cu43_method}"
    assert (cu43_box[2] - cu43_box[0]) >= int(size * 0.80)

    # r=0.43 bare whole LP (outer_density < 0.05) still crops inner label
    lp43 = Image.new("RGB", (size, size), "#e6e3dc")
    d_lp43 = ImageDraw.Draw(lp43)
    r_lp43_l = int(size * 0.15)
    d_lp43.ellipse((c - r_outer43, c - r_outer43, c + r_outer43, c + r_outer43), fill="#111111")
    d_lp43.ellipse((c - r_lp43_l, c - r_lp43_l, c + r_lp43_l, c + r_lp43_l), fill="#c0392b")
    _jb5, lp43_box, lp43_method = crop_llm_media_image_debug(_jpeg(lp43), "round_vinyl_disc")
    assert not lp43_method.startswith("auto_cu_guard("), f"unexpected guard: {lp43_method}"
    assert (lp43_box[2] - lp43_box[0]) <= int(size * 0.45)


def test_ai_review_endpoint_and_detail_ai_model_field(tmp_path: Path):
    store = _store_with(
        tmp_path,
        {
            201: "Vinyl",  # AI found art with duplicate shared filename (picture disc)
            202: "Vinyl",  # AI found art but hidden=True (must still be inspectable)
            203: "Vinyl",  # AI back cover only
            204: "CD",  # AI empty
            205: "Vinyl",  # CV only (ignored by ai-review, ai_model=None on detail)
        },
    )
    with store.connect() as conn:
        conn.execute(
            "UPDATE releases SET title = ?, formats_json = ? WHERE release_id = 201",
            (
                "Alpha Disc",
                '[{"name":"Vinyl","qty":"2","descriptions":["LP"]}]',
            ),
        )
        conn.execute("UPDATE releases SET title = ? WHERE release_id = 202", ("Beta Hidden",))
        conn.execute("UPDATE releases SET title = ? WHERE release_id = 203", ("Gamma Back",))
        conn.execute("UPDATE releases SET title = ? WHERE release_id = 204", ("Delta Empty",))

    media_dir = tmp_path / "covers" / "media"
    media_dir.mkdir(parents=True)
    shared = "rel_201_face_0_abcd1234.jpg"
    other = "rel_201_face_1_abcd1234.jpg"
    hid_lbl = "rel_202_label_0_abcd1234.jpg"
    cv_lbl = "rel_205_label_0_abcd1234.jpg"
    for name in (shared, other, hid_lbl, cv_lbl):
        (media_dir / name).write_bytes(_record(label=False))

    store.upsert_media_art(
        201,
        source_key="4:llm:google/gemini-3.5-flash-lite:" + "1" * 64,
        art={"labels": [shared, ""], "discs": [shared, other], "shells": []},
        back_cover="https://i.discogs.com/back-201.jpg",
    )
    store.upsert_media_art(
        202,
        source_key="4:llm:google/gemini-2.5-flash-lite:" + "2" * 64,
        art={"labels": [hid_lbl], "discs": [], "shells": []},
    )
    store.set_media_art_hidden(202, True)
    store.upsert_media_art(
        203,
        source_key="4:llm:vendor/custom-vision-v1:" + "3" * 64,
        art={"labels": [], "discs": [], "shells": []},
        back_cover="https://i.discogs.com/back-203.jpg",
    )
    store.upsert_media_art(
        204,
        source_key="4:llm:google/gemini-2.5-flash-lite:" + "4" * 64,
        art={"labels": [], "discs": [], "shells": []},
    )
    store.upsert_media_art(
        205,
        source_key="4:" + "5" * 64,
        art={"labels": [cv_lbl], "discs": [], "shells": []},
    )
    with store.connect() as conn:
        conn.execute(
            "UPDATE media_art SET updated_at = '2026-12-29T12:00:00+00:00' WHERE release_id = 201"
        )
        conn.execute(
            "UPDATE media_art SET updated_at = '2026-12-29T11:00:00+00:00' WHERE release_id = 202"
        )
        conn.execute(
            "UPDATE media_art SET updated_at = '2026-12-29T10:00:00+00:00' WHERE release_id = 203"
        )
        conn.execute(
            "UPDATE media_art SET updated_at = '2026-12-29T10:00:00+00:00' WHERE release_id = 204"
        )

    client = _app_for(tmp_path, store)
    res = client.get("/api/covers/media-art/ai-review")
    assert res.status_code == 200
    body = res.json()
    assert body["total_ai_scanned"] == 4
    assert body["found_art_count"] == 2
    assert body["back_cover_only_count"] == 1
    assert body["empty_count"] == 1
    assert body["hidden_count"] == 1

    # Sorted newest updated_at first, then title.casefold()
    assert [i["release_id"] for i in body["items"]] == [201, 202, 204, 203]

    by_id = {i["release_id"]: i for i in body["items"]}
    i201 = by_id[201]
    assert i201["matched_sides"] == 2  # shared picture-disc filename counted once
    assert i201["expected_sides"] == 4  # 2LP vinyl
    assert len(i201["preview_urls"]) == 2
    assert all("?v=" in u for u in i201["preview_urls"])
    assert i201["model_short_label"] == "3.5 Flash-Lite"
    assert i201["back_cover_found"] is True
    assert i201["category"] == "found_art"

    i202 = by_id[202]
    assert i202["hidden"] is True
    assert i202["matched_sides"] == 1
    assert len(i202["preview_urls"]) == 1
    assert i202["model_short_label"] == "2.5 Flash-Lite"

    i203 = by_id[203]
    assert i203["category"] == "back_cover_only"
    assert i203["model_short_label"] == "custom-vision-v1"

    i204 = by_id[204]
    assert i204["category"] == "empty"
    assert i204["expected_sides"] == 1  # single CD

    assert 205 not in by_id  # CV-only row ignored

    # Release detail media_art_ai_model field
    assert client.get("/api/collection/201").json()["media_art_ai_model"] == (
        "google/gemini-3.5-flash-lite"
    )
    assert client.get("/api/collection/205").json()["media_art_ai_model"] is None

    # Disabled media_art_enabled returns None
    assert client.patch("/api/settings", json={"media_art_enabled": False}).status_code == 200
    assert client.get("/api/collection/201").json()["media_art_ai_model"] is None


def test_release_photos_cap_and_gallery_hash_stability():
    import hashlib

    from app.services.media_art import _gallery_hash, _release_photos

    assert MAX_PHOTOS == 72
    images_34 = [_photo(f"p{i:02d}") for i in range(34)]
    photos_34 = _release_photos({"images": images_34})
    assert len(photos_34) == 34

    images_80 = [_photo(f"p{i:02d}") for i in range(80)]
    photos_80 = _release_photos({"images": images_80})
    assert len(photos_80) == MAX_PHOTOS == 72

    # Galleries with <= 24 secondary photos keep the exact same hash format (no rescan churn).
    images_24 = [_photo(f"s{i:02d}") for i in range(24)]
    photos_24 = _release_photos({"images": images_24})
    expected_raw = "\n".join(["vinyl", *(p.url for p in photos_24)])
    assert _gallery_hash("vinyl", photos_24) == hashlib.sha256(
        expected_raw.encode("utf-8")
    ).hexdigest()


def test_build_contact_sheets_packs_34_tiles_across_three_sheets():
    from app.services.media_art import _release_photos
    from app.services.media_art_llm import MAX_TILES, build_contact_sheets

    assert MAX_TILES == 72
    photos = _release_photos({"images": [_photo(f"t{i:02d}") for i in range(34)]})
    thumb = _jpeg(Image.new("RGB", (120, 120), "#446688"))
    sheets, tiles_meta = build_contact_sheets(photos, [thumb] * 34)
    assert len(sheets) == 3  # 12 + 12 + 10
    assert [t["tile"] for t in tiles_meta] == list(range(1, 35))
    # Sheet 1 and 2 have 3 full rows; sheet 3 has 3 rows (10 tiles in a 4x3 grid).
    with Image.open(io.BytesIO(sheets[0])) as s0, Image.open(io.BytesIO(sheets[1])) as s1:
        assert s0.size == s1.size
    with Image.open(io.BytesIO(sheets[2])) as s2:
        assert s2.width == s0.width


async def test_detect_with_llm_scales_max_tokens_for_large_boxset(tmp_path: Path):
    store = VinylStore(tmp_path / "vinyl.db")
    store.upsert_release(
        {
            "instance_id": 1,
            "release_id": 777,
            "folder_id": 1,
            "title": "Six LP Box",
            "artists": ["Demo Ensemble"],
            "genres": [],
            "styles": [],
            "labels": [],
            "formats": [{"name": "Vinyl", "qty": "6", "descriptions": ["LP", "Box Set"]}],
            "synced_at": "2026-12-01T00:00:00Z",
        }
    )
    rel = store.get_release_by_id(777)
    assert rel is not None

    photo_entries = [_photo(f"box{i:02d}") for i in range(34)]
    from app.services.media_art import _release_photos

    photos = _release_photos({"images": photo_entries})
    thumb = _jpeg(Image.new("RGB", (120, 120), "#335577"))
    files = {f"box{i:02d}": thumb for i in range(34)}

    llm = _FakeLLM(
        [
            {
                "tiles": [{"tile": i, "category": "other"} for i in range(1, 35)],
                "assignments": {"discs": [], "back_cover": None},
            }
        ]
    )
    service = MediaArtService(
        store,
        _Gallery({777: photo_entries}),
        media_dir=tmp_path / "media",
        llm_client=llm,
        http_client=httpx.AsyncClient(transport=_transport(files, [])),
        photo_pause_seconds=0,
        release_pause_seconds=0,
    )
    await service._detect_with_llm(
        rel,
        "vinyl",
        photos,
        gallery_hash="abc123",
        model="google/gemini-3.5-flash-lite",
        previous_back=None,
    )
    assert len(llm.calls) == 1
    assert llm.calls[0]["max_tokens"] == 34 * 75 + 6 * 80  # 3030 > 2048


def test_media_art_resized_variants_webp_jpeg_validation_and_cleanup(tmp_path: Path):
    store = _store_with(tmp_path, {9001: "Vinyl"})
    media_dir = tmp_path / "covers" / "media"
    media_dir.mkdir(parents=True)
    fname_large = "rel_9001_label_0_0123abcd.jpg"
    fname_small = "rel_9001_label_1_89abcdef.jpg"
    large_bytes = _jpeg(Image.new("RGB", (640, 640), "#a84432"))
    small_bytes = _jpeg(Image.new("RGB", (200, 200), "#3258a8"))
    (media_dir / fname_large).write_bytes(large_bytes)
    (media_dir / fname_small).write_bytes(small_bytes)
    store.upsert_media_art(
        9001,
        source_key="k",
        art={"labels": [fname_large, fname_small], "discs": [], "shells": []},
    )

    client = _app_for(tmp_path, store)
    base_large = f"/api/covers/9001/media-art/{fname_large}"
    base_small = f"/api/covers/9001/media-art/{fname_small}"

    # Unsupported width rejected with 400
    bad = client.get(f"{base_large}?w=999")
    assert bad.status_code == 400
    assert "256" in bad.json()["detail"] and "384" in bad.json()["detail"]

    # Full 640px preserved when ?w is omitted
    full = client.get(base_large)
    assert full.status_code == 200
    assert full.headers["content-type"] == "image/jpeg"
    assert "immutable" in full.headers["cache-control"]
    with Image.open(io.BytesIO(full.content)) as im_full:
        assert im_full.size == (640, 640)

    # ?w=256 JPEG variant
    r256_jpg = client.get(f"{base_large}?w=256", headers={"Accept": "image/jpeg"})
    assert r256_jpg.status_code == 200
    assert r256_jpg.headers["content-type"] == "image/jpeg"
    assert r256_jpg.headers.get("vary") == "Accept"
    assert "immutable" in r256_jpg.headers["cache-control"]
    with Image.open(io.BytesIO(r256_jpg.content)) as im256:
        assert im256.size == (256, 256)
    thumb_256_jpg = media_dir / "thumbs" / "rel_9001_label_0_0123abcd_w256.jpg"
    assert thumb_256_jpg.is_file()
    mtime_256 = thumb_256_jpg.stat().st_mtime_ns
    assert client.get(f"{base_large}?w=256", headers={"Accept": "image/jpeg"}).status_code == 200
    assert thumb_256_jpg.stat().st_mtime_ns == mtime_256

    # ?w=256 WebP variant
    r256_webp = client.get(f"{base_large}?w=256", headers={"Accept": "image/webp,*/*"})
    assert r256_webp.status_code == 200
    assert r256_webp.headers["content-type"] == "image/webp"
    assert r256_webp.headers.get("vary") == "Accept"
    with Image.open(io.BytesIO(r256_webp.content)) as im256_w:
        assert im256_w.size == (256, 256)
    assert (media_dir / "thumbs" / "rel_9001_label_0_0123abcd_w256.webp").is_file()

    # ?w=384 variant
    r384 = client.get(f"{base_large}?w=384", headers={"Accept": "image/webp"})
    assert r384.status_code == 200
    with Image.open(io.BytesIO(r384.content)) as im384:
        assert im384.size == (384, 384)

    # Small 200px source is never upscaled
    r_small = client.get(f"{base_small}?w=256", headers={"Accept": "image/webp"})
    assert r_small.status_code == 200
    assert r_small.content == small_bytes
    assert not list((media_dir / "thumbs").glob("rel_9001_label_1_*"))

    # Pruning removes orphaned thumbs while keeping retained ones
    service = MediaArtService(store, _Gallery({}), media_dir=media_dir)
    service._remove_files(9001, keep=frozenset({fname_small}))
    assert not (media_dir / fname_large).exists()
    assert not list((media_dir / "thumbs").glob("rel_9001_label_0_*"))
    assert (media_dir / fname_small).is_file()


def test_picture_disc_slot_category_override_is_authoritative_and_nondestructive(tmp_path: Path):
    store = _store_with(tmp_path, {9123: "Vinyl"})
    media_dir = tmp_path / "media"
    media_dir.mkdir()

    lbl_a = "rel_9123_label_0_0123abcd.jpg"
    lbl_b = "rel_9123_label_1_0123abcd.jpg"
    img_bytes = _jpeg(Image.new("RGB", (200, 200), (120, 60, 40)))
    (media_dir / lbl_a).write_bytes(img_bytes)
    (media_dir / lbl_b).write_bytes(img_bytes)
    store.upsert_media_art(
        9123,
        source_key="cv:9",
        art={"labels": [lbl_a, lbl_b], "discs": [], "shells": []},
    )
    service = MediaArtService(store, _Gallery({}), media_dir=media_dir)
    rel = store.get_release_by_id(9123)

    # Toggle untagged vinyl with existing labels -> picture disc: MUST map to category="discs"
    store.upsert_pressing_override(
        9123,
        "1lp",
        [{"label": "LP 1", "finish": "picture", "base": "#151619", "secondary": "#2a2d33"}],
    )
    pic_slots = service.get_media_art_slots(rel)["slots"]
    assert [(s["slot"], s["category"], s["filename"]) for s in pic_slots] == [
        (0, "discs", None),
        (1, "discs", None),
    ]

    # Toggle back off -> labels pool is intact and surfaces again
    store.upsert_pressing_override(
        9123,
        "1lp",
        [{"label": "LP 1", "finish": "standard", "base": "#151619", "secondary": "#2a2d33"}],
    )
    std_slots = service.get_media_art_slots(rel)["slots"]
    assert [(s["slot"], s["category"], s["filename"]) for s in std_slots] == [
        (0, "labels", lbl_a),
        (1, "labels", lbl_b),
    ]


def test_write_slot_clears_only_matching_legacy_pressing_side_url(tmp_path: Path):
    store = VinylStore(tmp_path / "vinyl.db")
    media_dir = tmp_path / "media"
    media_dir.mkdir()
    formats = [
        {"name": "Vinyl", "qty": "2", "text": "Black", "descriptions": ["LP", "Picture Disc"]}
    ]
    store.upsert_release(
        {
            "instance_id": 1,
            "release_id": 9124,
            "folder_id": 1,
            "title": "Release 9124",
            "artists": ["Artist"],
            "genres": [],
            "styles": [],
            "labels": [],
            "formats": formats,
            "synced_at": "2026-11-01T00:00:00Z",
        }
    )

    face_a = "rel_9124_face_0_0123abcd.jpg"
    face_b = "rel_9124_face_1_0123abcd.jpg"
    img_bytes = _jpeg(Image.new("RGB", (200, 200), (40, 80, 120)))
    (media_dir / face_a).write_bytes(img_bytes)
    (media_dir / face_b).write_bytes(img_bytes)
    store.upsert_media_art(
        9124,
        source_key="cv:9",
        art={"labels": [], "discs": [face_a, face_b], "shells": []},
    )
    store.upsert_pressing_override(
        9124,
        "2lp",
        [
            {
                "label": "LP 1",
                "finish": "picture",
                "front_image": "https://img.example/old-a.jpg",
                "back_image": "https://img.example/old-b.jpg",
            },
            {
                "label": "LP 2",
                "finish": "picture",
                "front_image": "https://img.example/old-c.jpg",
                "back_image": "https://img.example/old-d.jpg",
            },
        ],
    )
    service = MediaArtService(store, _Gallery({}), media_dir=media_dir)
    rel = store.get_release_by_id(9124)

    # Writing slot 1 (LP 1 back / Side B) clears only LP 1 back_image
    service._write_slot(rel, "discs", 1, face_b, preserve=True)
    ov = store.get_pressing_override(9124)
    assert ov["discs"][0]["front_image"] == "https://img.example/old-a.jpg"
    assert ov["discs"][0]["back_image"] is None
    assert ov["discs"][1]["front_image"] == "https://img.example/old-c.jpg"
    assert ov["discs"][1]["back_image"] == "https://img.example/old-d.jpg"
