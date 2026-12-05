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
PHOTO_SIZE = 1400  # longest edge of the About page photo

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
    "about_photo": "",           # image file in content/prints/, shown on the About page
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


def open_image(data: bytes) -> Image.Image:
    """Open an image the right way up, flattened onto white, as RGB."""
    img = ImageOps.exif_transpose(Image.open(io.BytesIO(data)))
    if img.mode not in ("RGB", "L"):
        bg = Image.new("RGB", img.size, "white")
        rgba = img.convert("RGBA")
        bg.paste(rgba, mask=rgba.split()[-1])
        img = bg
    return img.convert("RGB")


def process_about_photo(file: str) -> dict | None:
    if not file:
        return None
    src = CONTENT / "prints" / Path(file).name
    if not src.is_file():
        print(f"  missing About photo: {src.name}", file=sys.stderr)
        return None
    data = src.read_bytes()
    name = f"img/about-{hashlib.sha1(data).hexdigest()[:8]}.jpg"
    try:
        w, h = save_resized(open_image(data), PHOTO_SIZE, OUT / name)
    except Exception as exc:
        print(f"  skipped About photo: {exc}", file=sys.stderr)
        return None
    return {"src": name, "w": w, "h": h}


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
            img = open_image(data)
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


def theme_style(settings: dict) -> tuple[str, str, str]:
    """CSS variables for the chosen colours and theme, plus <meta> values."""
    font_stack = ('"Helvetica Neue", Helvetica, Arial, system-ui, sans-serif' if "sans" in settings["font"].lower()
                  else 'Georgia, "Iowan Old Style", "Palatino Linotype", serif')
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
        return f":root {{ {palette(dark, 'dark')} }}", "dark", dark[0]
    if theme == "auto":
        css = (f":root {{ {palette(light, 'light')} }}\n"
               f"@media (prefers-color-scheme: dark) {{ :root {{ {palette(dark, 'dark')} }} }}")
        return css, "light dark", light[0]
    return f":root {{ {palette(light, 'light')} }}", "light", light[0]


def gallery_html(settings: dict, sections: list[str], items: list[dict]) -> str:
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
        filters = f'<nav class="filters" aria-label="Filter prints">{"".join(buttons)}</nav>\n'

    gallery = "\n".join(figures) or '<p class="empty">New prints coming soon.</p>'
    return f'{filters}<div class="gallery" id="gallery">\n{gallery}\n</div>'


LIGHTBOX = """
<dialog class="lightbox" id="lightbox" aria-label="Print viewer">
  <button class="close" aria-label="Close">&times;</button>
  <button class="prev" aria-label="Previous print">&lsaquo;</button>
  <figure><img alt=""><figcaption><span class="t"></span><span class="d"></span></figcaption></figure>
  <button class="next" aria-label="Next print">&rsaquo;</button>
</dialog>
<script>window.PRINTS = $data;</script>
<script src="gallery.js" defer></script>"""


def about_html(settings: dict, photo: dict | None) -> str:
    """The About page's content, or "" if there's nothing to put on it."""
    contact = []
    if settings["email"]:
        contact.append(f'<a href="mailto:{esc(settings["email"])}">{esc(settings["email"])}</a>')
    if settings["instagram"]:
        handle = settings["instagram"].strip().lstrip("@").rstrip("/").split("/")[-1]
        contact.append(f'<a href="https://instagram.com/{esc(handle)}" rel="me">Instagram @{esc(handle)}</a>')
    if not (settings["about"].strip() or contact or photo):
        return ""
    figure = ""
    if photo:
        figure = (f'<figure class="portrait"><img src="{photo["src"]}" width="{photo["w"]}" height="{photo["h"]}" '
                  f'alt="Photo of {esc(settings["name"])}"></figure>')
    contact_html = f'<p class="contact">{" &middot; ".join(contact)}</p>' if contact else ""
    return (f'<article class="about-page{" has-photo" if photo else ""}">{figure}'
            f'<div class="about-text"><h2>About</h2>{paragraphs(settings["about"])}{contact_html}</div></article>')


def render_pages(settings: dict, sections: list[str], items: list[dict], photo: dict | None,
                 site_url: str) -> dict[str, str]:
    """Return {file name: HTML} for every page of the site."""
    theme_css, color_scheme, theme_color = theme_style(settings)
    about = about_html(settings, photo)
    base_url = site_url.rstrip("/")
    name = esc(settings["name"])
    tagline = esc(settings["tagline"])
    template = string.Template((ROOT / "template.html").read_text(encoding="utf-8"))

    def nav(current: str) -> str:
        if not about:
            return ""
        links = [("index.html", "./", "Work"), ("about.html", "about.html", "About")]
        current_attr = ' aria-current="page"'
        return "".join(f'<a href="{href}"{current_attr if page == current else ""}>{label}</a>'
                       for page, href, label in links)

    def og(image: str) -> str:
        return f'<meta property="og:image" content="{esc(base_url + "/" + image)}">' if image and base_url else ""

    common = dict(name=name, tagline=tagline, theme_css=theme_css, color_scheme=color_scheme,
                  theme_color=theme_color, year=datetime.now().year)
    # "</" can't appear inside a <script> block
    data = json.dumps([{"full": it["full"], "w": it["w"], "h": it["h"], "title": it["title"],
                        "details": it["details"]} for it in items]).replace("</", "<\\/")
    pages = {"index.html": template.substitute(
        common,
        title=f"{name} &mdash; {tagline}" if tagline else name,
        og_title=name,
        description=esc(settings["tagline"] or f"Prints by {settings['name']}"),
        og_image=og(items[0]["full"] if items else ""),
        nav=nav("index.html"),
        main=gallery_html(settings, sections, items),
        after=string.Template(LIGHTBOX).substitute(data=data),
    )}
    if about:
        first_line = re.split(r"\n\s*\n", settings["about"].strip())[0][:200] if settings["about"].strip() else ""
        pages["about.html"] = template.substitute(
            common,
            title=f"About &mdash; {name}",
            og_title=f"About {name}",
            description=esc(first_line or settings["tagline"] or f"About {settings['name']}"),
            og_image=og(photo["src"] if photo else (items[0]["full"] if items else "")),
            nav=nav("about.html"),
            main=about,
            after="",
        )
    return pages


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
    photo = process_about_photo(settings["about_photo"])

    for page, html_text in render_pages(settings, sections, items, photo, args.site_url).items():
        (OUT / page).write_text(html_text, encoding="utf-8")
    # Thumbnail list the admin page uses to show already-published prints quickly.
    (OUT / "prints.json").write_text(json.dumps({it["id"]: it["thumb"] for it in items}), encoding="utf-8")
    for asset in ("style.css", "gallery.js", "favicon.svg"):
        shutil.copy(ROOT / "assets" / asset, OUT / asset)
    (OUT / ".nojekyll").touch()
    print(f"Built {len(items)} prints into {OUT}")


if __name__ == "__main__":
    main()
