#!/usr/bin/env python3
"""Makes the Android launcher icon and splash mark from the web app's icon.

Run it from the repository root after the icon changes:

    python3 scripts/android-icons.py

It needs Pillow. It reads public/icons/icon-maskable.svg and public/icons/icon-512.png
(which scripts/make-icons.mjs renders from the same SVG) and rewrites, under android/app/src/main/res:

    drawable/ic_launcher_foreground.xml   the mark as a vector, for the adaptive icon and the splash screen
    values/ic_launcher_background.xml     the background colour of the adaptive icon
    mipmap-*/ic_launcher.png              the icon for launchers that do not use adaptive icons
    mipmap-*/ic_launcher_round.png        the same, cut to a circle
"""

import sys
import xml.etree.ElementTree as ET
from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
SVG = ROOT / "public/icons/icon-maskable.svg"
PNG = ROOT / "public/icons/icon-512.png"
RES = ROOT / "android/app/src/main/res"

SVG_NS = "{http://www.w3.org/2000/svg}"

# An adaptive icon is 108dp wide and launchers may crop it to a circle 66dp wide. The mark reaches 188 of
# the 256 units from the centre of the SVG to its edge, so at this scale it ends 31dp from the centre.
MARK_SCALE = 0.78

# Pixels of a 48dp launcher icon at each screen density.
DENSITIES = {"mdpi": 48, "hdpi": 72, "xhdpi": 96, "xxhdpi": 144, "xxxhdpi": 192}

# Drawing the circle several times too large and scaling it down gives it a smooth edge.
SUPERSAMPLE = 4


def number(text):
    value = float(text)
    return str(int(value)) if value == int(value) else str(value)


def rect_path(node):
    """The path of a rectangle with rounded corners, which a vector drawable has no element for."""
    x, y = float(node.get("x", 0)), float(node.get("y", 0))
    w, h, r = float(node.get("width")), float(node.get("height")), float(node.get("rx", 0))
    n = number
    if r == 0:
        return f"M{n(x)} {n(y)}h{n(w)}v{n(h)}h{n(-w)}z"
    return (
        f"M{n(x + r)} {n(y)}h{n(w - 2 * r)}a{n(r)} {n(r)} 0 0 1 {n(r)} {n(r)}v{n(h - 2 * r)}"
        f"a{n(r)} {n(r)} 0 0 1 {n(-r)} {n(r)}h{n(2 * r - w)}a{n(r)} {n(r)} 0 0 1 {n(-r)} {n(-r)}"
        f"v{n(2 * r - h)}a{n(r)} {n(r)} 0 0 1 {n(r)} {n(-r)}z"
    )


def shapes(node, fill=None):
    """Every filled shape of the SVG in drawing order, as (path data, colour)."""
    for child in node:
        colour = child.get("fill", fill)
        if child.tag == SVG_NS + "g":
            yield from shapes(child, colour)
        elif child.tag == SVG_NS + "path":
            yield child.get("d"), colour
        elif child.tag == SVG_NS + "rect":
            yield rect_path(child), colour
        else:
            sys.exit(f"{SVG.name}: this script cannot draw <{child.tag.replace(SVG_NS, '')}>")


def write_vector():
    svg = ET.parse(SVG).getroot()
    left, top, width, height = (float(part) for part in svg.get("viewBox").split())
    if (left, top) != (0, 0) or width != height:
        sys.exit(f"{SVG.name}: expected a square viewBox that starts at 0 0")

    backdrop, *mark = list(svg)
    if backdrop.tag != SVG_NS + "rect" or float(backdrop.get("width")) != width or float(backdrop.get("height")) != height:
        sys.exit(f"{SVG.name}: expected the first shape to be the background, as large as the viewBox")
    background = backdrop.get("fill")

    centre = number(width / 2)
    lines = [
        '<?xml version="1.0" encoding="utf-8"?>',
        "<!-- Made by scripts/android-icons.py from public/icons/icon-maskable.svg. Change the SVG, not this file. -->",
        '<vector xmlns:android="http://schemas.android.com/apk/res/android"',
        '    android:width="108dp"',
        '    android:height="108dp"',
        f'    android:viewportWidth="{number(width)}"',
        f'    android:viewportHeight="{number(height)}">',
        "    <group",
        f'        android:pivotX="{centre}"',
        f'        android:pivotY="{centre}"',
        f'        android:scaleX="{MARK_SCALE}"',
        f'        android:scaleY="{MARK_SCALE}">',
    ]
    for data, colour in shapes(mark):
        lines += ["        <path", f'            android:fillColor="{colour}"', f'            android:pathData="{data}" />']
    lines += ["    </group>", "</vector>", ""]
    (RES / "drawable/ic_launcher_foreground.xml").write_text("\n".join(lines), encoding="utf-8")

    (RES / "values/ic_launcher_background.xml").write_text(
        '<?xml version="1.0" encoding="utf-8"?>\n'
        "<!-- Made by scripts/android-icons.py from public/icons/icon-maskable.svg. -->\n"
        "<resources>\n"
        f'    <color name="ic_launcher_background">{background}</color>\n'
        "</resources>\n",
        encoding="utf-8",
    )
    return background


def write_bitmaps(background):
    icon = Image.open(PNG).convert("RGBA")
    if icon.width != icon.height:
        sys.exit(f"{PNG.name}: expected a square image")

    # The PNG has rounded, see-through corners. The round icon is cut from the full square instead.
    square = Image.new("RGBA", icon.size, background)
    square.alpha_composite(icon)

    for density, size in DENSITIES.items():
        folder = RES / f"mipmap-{density}"
        folder.mkdir(exist_ok=True)
        icon.resize((size, size), Image.LANCZOS).save(folder / "ic_launcher.png", optimize=True)

        mask = Image.new("L", (size * SUPERSAMPLE, size * SUPERSAMPLE), 0)
        ImageDraw.Draw(mask).ellipse((0, 0, mask.width - 1, mask.height - 1), fill=255)
        round_icon = square.resize((size, size), Image.LANCZOS)
        round_icon.putalpha(mask.resize((size, size), Image.LANCZOS))
        round_icon.save(folder / "ic_launcher_round.png", optimize=True)


if __name__ == "__main__":
    write_bitmaps(write_vector())
