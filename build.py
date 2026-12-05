#!/usr/bin/env python3
"""Build the portfolio site from content/ into _site/.

content/site.json holds the settings, the section list and the prints in
display order; content/prints/ holds the images. Both are written by the
admin app (admin/), but can also be edited by hand.
"""

import argparse
import hashlib
import html
import io
import json
import os
import re
import shutil
import string
import sys
from datetime import datetime
from pathlib import Path

from PIL import Image, ImageOps

try:
    from pillow_heif import register_heif_opener  # iPhone photos (.heic)
    register_heif_opener()
except ImportError:
    pass

ROOT = Path(__file__).resolve().parent
CONTENT = ROOT / "content"   # can be changed with --content (tests, previews)
OUT = ROOT / "_site"         # can be changed with --out
FULL_SIZE = 2000   # longest edge of the enlarged view, in pixels
THUMB_SIZE = 900   # longest edge of the gallery thumbnails

DEFAULT_SETTINGS = {
    "name": "Joanna",
    "tagline": "Printmaker",
    "email": "",
    "instagram": "",
    "background": "#f5f1e8",
    "text": "#1d1b19",
    "accent": "#b2412e",
    "font": "serif",
    "about": "",
    "theme": "light",            # light, dark, or auto (follow the visitor's device)
    "dark_background": "#161514",
    "dark_text": "#ebe5da",
    "dark_accent": "#e07a5f",
}


# --------------------------------------------------------------------------
# Images
# --------------------------------------------------------------------------

def save_resized(img: Image.Image, size: int, target: Path) -> tuple[int, int]:
    copy = img.copy()
    copy.thumbnail((size, size), Image.LANCZOS)
    copy.save(target, "JPEG", quality=85, optimize=True, progressive=True)
    return copy.size


def process_images(prints: list[dict]) -> list[dict]:
    img_dir = OUT / "img"
    img_dir.mkdir(parents=True, exist_ok=True)
    items = []
    for p in prints:
        if p.get("hidden"):
            continue
        src = CONTENT / "prints" / Path(str(p.get("file", ""))).name
        if not src.is_file():
            print(f"  missing image for {p.get('id')}: {src.name}", file=sys.stderr)
            continue
        data = src.read_bytes()
        base = f"{re.sub(r'[^a-z0-9-]', '', str(p.get('id', 'print')).lower()) or 'print'}-{hashlib.sha1(data).hexdigest()[:8]}"
        try:
            with Image.open(io.BytesIO(data)) as img:
                img = ImageOps.exif_transpose(img)
                if img.mode not in ("RGB", "L"):
                    bg = Image.new("RGB", img.size, "white")
                    rgba = img.convert("RGBA")
                    bg.paste(rgba, mask=rgba.split()[-1])
                    img = bg
                img = img.convert("RGB")
                full_w, full_h = save_resized(img, FULL_SIZE, img_dir / f"{base}.jpg")
                thumb_w, thumb_h = save_resized(img, THUMB_SIZE, img_dir / f"{base}-t.jpg")
        except Exception as exc:  # one bad file shouldn't take the site down
            print(f"  skipped {src.name}: {exc}", file=sys.stderr)
            continue
        items.append({
            "id": str(p.get("id", "")),
            "full": f"img/{base}.jpg",
            "thumb": f"img/{base}-t.jpg",
            "w": full_w, "h": full_h, "tw": thumb_w, "th": thumb_h,
            "title": str(p.get("title", "")).strip(),
            "details": str(p.get("details", "")).strip(),
            "section": str(p.get("section", "")).strip(),
        })
        print(f"  {src.name}")
    return items


# --------------------------------------------------------------------------
# HTML
# --------------------------------------------------------------------------

def esc(text: str) -> str:
    return html.escape(text or "", quote=True)


def paragraphs(text: str) -> str:
    blocks = [b.strip() for b in re.split(r"\n\s*\n", text or "") if b.strip()]
    return "\n".join(f"<p>{esc(b).replace(chr(10), '<br>')}</p>" for b in blocks)


def safe_colour(value: str, fallback: str) -> str:
    value = (value or "").strip()
    if re.fullmatch(r"#[0-9a-fA-F]{3,8}|[a-zA-Z]{3,20}", value):
        return value
    return fallback


def render(settings: dict, sections: list[str], items: list[dict], site_url: str) -> str:
    used = {it["section"] for it in items if it["section"]}
    ordered = [s for s in sections if s in used] + sorted(used - set(sections))

    figures = []
    for i, it in enumerate(items):
        alt = it["title"] or "Print by " + settings["name"]
        caption = ""
        if it["title"] or it["details"]:
            caption = (f'<figcaption><span class="t">{esc(it["title"])}</span>'
                       f'<span class="d">{esc(it["details"])}</span></figcaption>')
        figures.append(
            f'<figure class="print" data-section="{esc(it["section"])}" data-i="{i}" '
            f'style="--r:{it["tw"] / it["th"]:.4f}">'
            f'<a href="{it["full"]}" aria-label="View {esc(alt)} larger">'
            f'<img src="{it["thumb"]}" width="{it["tw"]}" height="{it["th"]}" alt="{esc(alt)}" '
            f'loading="{"eager" if i < 6 else "lazy"}" decoding="async"></a>{caption}</figure>'
        )

    filters = ""
    if len(ordered) > 1 or (ordered and any(not it["section"] for it in items)):
        buttons = ['<button class="on" data-filter="">All</button>']
        buttons += [f'<button data-filter="{esc(s)}">{esc(s)}</button>' for s in ordered]
        filters = f'<nav class="filters" aria-label="Filter prints">{"".join(buttons)}</nav>'

    contact = []
    if settings["email"]:
        contact.append(f'<a href="mailto:{esc(settings["email"])}">{esc(settings["email"])}</a>')
    if settings["instagram"]:
        handle = settings["instagram"].strip().lstrip("@").rstrip("/").split("/")[-1]
        contact.append(f'<a href="https://instagram.com/{esc(handle)}" rel="me">Instagram @{esc(handle)}</a>')

    about = ""
    if settings["about"] or contact:
        about = ('<section class="about" id="about"><h2>About</h2>'
                 f'{paragraphs(settings["about"])}'
                 f'<p class="contact">{" &middot; ".join(contact)}</p></section>')

    font_stack = ('"Helvetica Neue", Helvetica, Arial, system-ui, sans-serif' if "sans" in settings["font"].lower()
                  else 'Georgia, "Iowan Old Style", "Palatino Linotype", serif')

    og_image = ""
    if items and site_url:
        og_image = f'<meta property="og:image" content="{esc(site_url.rstrip("/") + "/" + items[0]["full"])}">'

    light = (safe_colour(settings["background"], DEFAULT_SETTINGS["background"]),
             safe_colour(settings["text"], DEFAULT_SETTINGS["text"]),
             safe_colour(settings["accent"], DEFAULT_SETTINGS["accent"]))
    dark = (safe_colour(settings["dark_background"], DEFAULT_SETTINGS["dark_background"]),
            safe_colour(settings["dark_text"], DEFAULT_SETTINGS["dark_text"]),
            safe_colour(settings["dark_accent"], DEFAULT_SETTINGS["dark_accent"]))
    palette = lambda c, scheme: (f"--paper: {c[0]}; --ink: {c[1]}; --accent: {c[2]}; "
                                 f"--font: {font_stack}; color-scheme: {scheme};")
    theme = settings["theme"].strip().lower()
    if theme == "dark":
        theme_css, color_scheme, theme_color = f":root {{ {palette(dark, 'dark')} }}", "dark", dark[0]
    elif theme == "auto":
        theme_css = (f":root {{ {palette(light, 'light')} }}\n"
                     f"@media (prefers-color-scheme: dark) {{ :root {{ {palette(dark, 'dark')} }} }}")
        color_scheme, theme_color = "light dark", light[0]
    else:
        theme_css, color_scheme, theme_color = f":root {{ {palette(light, 'light')} }}", "light", light[0]

    template = string.Template((ROOT / "template.html").read_text(encoding="utf-8"))
    return template.substitute(
        name=esc(settings["name"]),
        tagline=esc(settings["tagline"]),
        description=esc(settings["tagline"] or f"Prints by {settings['name']}"),
        theme_css=theme_css,
        color_scheme=color_scheme,
        theme_color=theme_color,
        og_image=og_image,
        filters=filters,
        gallery="\n".join(figures) or '<p class="empty">New prints coming soon.</p>',
        about=about,
        about_link='<a href="#about">About</a>' if about else "",
        year=datetime.now().year,
        # "</" can't appear inside a <script> block
        data=json.dumps([{"full": it["full"], "w": it["w"], "h": it["h"],
                          "title": it["title"], "details": it["details"]} for it in items]).replace("</", "<\\/"),
    )


# --------------------------------------------------------------------------

def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--site-url", default=os.environ.get("SITE_URL", ""), help="public address, for link previews")
    ap.add_argument("--content", type=Path, help="content folder to build from (default: content/)")
    ap.add_argument("--out", type=Path, help="folder to write the site to (default: _site/)")
    args = ap.parse_args()
    global CONTENT, OUT
    CONTENT = (args.content or CONTENT).resolve()
    OUT = (args.out or OUT).resolve()

    site = json.loads((CONTENT / "site.json").read_text(encoding="utf-8"))
    settings = dict(DEFAULT_SETTINGS)
    settings.update({k: str(v) for k, v in (site.get("settings") or {}).items() if k in DEFAULT_SETTINGS})
    sections = [str(s) for s in site.get("sections") or []]

    if OUT.exists():
        shutil.rmtree(OUT)
    OUT.mkdir()
    prints = site.get("prints") or []
    print(f"{len(prints)} prints listed")
    items = process_images(prints)

    (OUT / "index.html").write_text(render(settings, sections, items, args.site_url), encoding="utf-8")
    # Thumbnail list the admin page uses to show already-published prints quickly.
    (OUT / "prints.json").write_text(json.dumps({it["id"]: it["thumb"] for it in items}), encoding="utf-8")
    for asset in ("style.css", "gallery.js", "favicon.svg"):
        shutil.copy(ROOT / "assets" / asset, OUT / asset)
    (OUT / ".nojekyll").touch()
    print(f"Built {len(items)} prints into {OUT}")


if __name__ == "__main__":
    main()
