"""Build the offline reader, download guide, README and social artwork."""

import argparse
import importlib.util
import io
from pathlib import Path
import re
import sys
import xml.etree.ElementTree as ET

from PIL import Image
import resvg_py

ASSETS = Path(__file__).resolve().parents[1] / "docs" / "assets"
FLIGHT = """<style>
@media (prefers-reduced-motion:no-preference) {
  .birds { animation: glide 2560ms cubic-bezier(.16,1,.3,1) backwards }
  @keyframes glide { from { transform: translate(24px,6px) } }
}
</style>"""


def load(path):
    spec = importlib.util.spec_from_file_location(path.stem, path)
    module = importlib.util.module_from_spec(spec)
    sys.modules[path.stem] = module
    spec.loader.exec_module(module)
    return module


def landscape(dawn, theme):
    # Fit the complete flight above the journal in the reader's narrow crop.
    def place(match):
        flock = match.group(0)
        if flock.count("<path ") != 5:
            raise ValueError("Check the bird paths in the Afterglow source")
        return f'<g transform="translate(164 122) scale(.68)">{flock}</g>'

    scene, count = re.subn(r'<g class="birds"[^>]*>.*?</g>', place,
                           dawn.fragment(theme), flags=re.S)
    if count != 1:
        raise ValueError("Expected a single flock")
    return scene


def compose(fonts, scene, journal, light, social=False):
    width, height = (1280, 640) if social else (1200, 560)
    background = "#F5F7F9" if light else "#050507"
    text = "#0D1016" if light else "#F4F5F8"
    ink = "#164669" if light else "#92C9F3"
    accent = "#AD3D0A" if light else "#F06E2B"
    x, y = (78 if social else 66), height / 2
    label = y - 174
    size = 85 if social else 81
    title = "BACKUP OPENER"
    while fonts.advance("display", title, size, 2.5) > width * .475:
        size -= 1

    def line(face, words, baseline, scale, fill, spacing, left=x):
        inset = fonts.ink_box(face, words, scale, spacing)[0]
        return fonts.text_el(face, words, left - inset, baseline, scale, fill, ls=spacing)

    sub = 39 if social else 36
    bx, by, book = width * .665, height * .51, height * .714
    slashes = "".join(f'<path fill="{accent}" d="M{x + i * 12 + 7} {label - 15}h8l-7 16h-8Z"/>'
                      for i in range(3))
    return f"""<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" viewBox="0 0 {width} {height}" role="img" aria-labelledby="title desc">
<title id="title">PrivacyNotes Backup Opener</title>
<desc id="desc">A steel-bound journal with a keyhole and an orange bookmark above a mountain lake. Read notes and save files offline.</desc>
<defs>
  <linearGradient id="fade">
    <stop stop-color="{background}"/><stop offset=".33" stop-color="{background}"/>
    <stop offset=".48" stop-color="{background}" stop-opacity=".94"/>
    <stop offset=".66" stop-color="{background}" stop-opacity=".05"/>
    <stop offset=".75" stop-color="{background}" stop-opacity="0"/>
  </linearGradient>
  <radialGradient id="shade">
    <stop stop-color="#000b1b" stop-opacity=".8"/><stop offset="1" stop-color="#000b1b" stop-opacity="0"/>
  </radialGradient>
</defs>
<rect width="{width}" height="{height}" fill="{background}"/>
<g transform="translate({width * .828 - 870 * height / 800:.3f} 0) scale({height / 800:.3f})">{scene}</g>
<rect width="{width}" height="{height}" fill="url(#fade)"/>
{slashes}
{line("mono-semibold", "REAL-FRUIT-SNACKS", label + 1, 23 if social else 21, ink, 1.4, x + 51)}
{line("display", "PRIVACYNOTES", y - 65, size, text, 2.5)}
{line("display", title, y + 32, size, text, 2.5)}
{line("sans-semibold", "Open your backup offline", y + 110, sub, text, -.25)}
{line("sans-semibold", "with your recovery phrase.", y + 110 + sub * 1.27, sub, text, -.25)}
<ellipse cx="{bx + 6}" cy="{by + book * .435}" rx="{book * .62}" ry="{book * .11}" fill="url(#shade)"/>
<g transform="translate({bx - book * .50} {by - book * .54}) scale({book / 620:.5f})">{journal}</g>
</svg>"""


def animate(svg):
    ET.fromstring(svg)
    return (svg.replace("<defs>", FLIGHT + "\n<defs>", 1).strip() + "\n").encode()


def artwork(brand):
    dawn = load(brand / "tools" / "make-afterglow.py")
    fonts = load(brand / "tools" / "make-cover.py")
    journal = (ASSETS / "journal.svg").read_text(encoding="utf8").strip().split(">", 1)[1].removesuffix("</svg>")
    for theme in ("dark", "light"):
        light = theme == "light"
        scene = landscape(dawn, theme)
        full = dawn.landscape(light).replace(dawn.fragment(theme), scene)
        yield f"afterglow-{theme}.svg", animate(full)
        # The download site shows a still. Drawing the 2,400 shapes of the SVG takes a phone several seconds.
        still = io.BytesIO()
        with Image.open(io.BytesIO(bytes(resvg_py.svg_to_bytes(svg_string=full, width=1600)))) as picture:
            picture.convert("RGB").save(still, "WEBP", quality=90, method=6, use_sharp_yuv=True)
        yield f"afterglow-{theme}-static.webp", still.getvalue()
        cover = compose(fonts, scene, journal, light)
        yield f"cover-{theme}.svg", animate(cover)
        yield f"cover-{theme}.png", resvg_py.svg_to_bytes(svg_string=cover, width=1200)
        if not light:
            social = compose(fonts, scene, journal, light, social=True)
            yield "social-dark.png", resvg_py.svg_to_bytes(svg_string=social, width=1280)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("brand", type=Path, help="Checkout of rfs-brand v3.3.2")
    parser.add_argument("--check", action="store_true", help="Compare existing artwork without writing")
    args = parser.parse_args()
    for name, data in artwork(args.brand):
        path = ASSETS / name
        if args.check:
            if not path.is_file() or path.read_bytes() != data:
                sys.exit(f"[x] {name} is out of date")
        else:
            path.write_bytes(data)
        print(f"[ok] {name}")
