#!/usr/bin/env python3
"""Build the portfolio site.

Content comes from a shared folder: a Google Drive link in CONTENT_URL
(plus GOOGLE_API_KEY), or a Dropbox link, or from a local folder given with
--content. The finished site is written to _site/.

Folder layout (all optional except the images):

    settings (Google Doc) or settings.txt   name, tagline, colours, about...
    Morning Light - linocut.jpg       loose images go in the main gallery
    Linocuts/                         sub-folders become filter tabs
        Heron - reduction linocut, 2026.jpg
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
import tempfile
import zipfile
from datetime import datetime
from pathlib import Path

from PIL import Image, ImageOps

try:
    from pillow_heif import register_heif_opener  # iPhone photos (.heic)
    register_heif_opener()
except ImportError:
    pass

ROOT = Path(__file__).resolve().parent
OUT = ROOT / "_site"
IMAGE_EXT = {".jpg", ".jpeg", ".png", ".webp", ".heic", ".heif", ".tif", ".tiff", ".gif"}
FULL_SIZE = 2000   # longest edge of the enlarged view, in pixels
THUMB_SIZE = 900   # longest edge of the gallery thumbnails

DEFAULT_SETTINGS = {
    "name": "Joanna",
    "tagline": "Printmaker",
    "email": "",
    "instagram": "",
    "background colour": "#f5f1e8",
    "text colour": "#1d1b19",
    "accent colour": "#b2412e",
    "font": "serif",
    "about": "",
}


# --------------------------------------------------------------------------
# Fetching content
# --------------------------------------------------------------------------

def fetch_content(url: str, dest: Path) -> Path:
    if "drive.google.com" in url:
        key = os.environ.get("GOOGLE_API_KEY", "").strip()
        if not key:
            sys.exit("GOOGLE_API_KEY is not set (see README: 'Google API key').")
        return fetch_google_drive(url, key, dest)
    if "dropbox.com" in url:
        return fetch_dropbox(url, dest)
    sys.exit(f"CONTENT_URL must be a Google Drive or Dropbox folder link, got: {url[:40]}...")


DRIVE_API = "https://www.googleapis.com/drive/v3/files"
FOLDER_MIME = "application/vnd.google-apps.folder"
DOC_MIME = "application/vnd.google-apps.document"


def drive_folder_id(url: str) -> str:
    m = re.search(r"/folders/([\w-]+)", url) or re.search(r"[?&]id=([\w-]+)", url)
    if not m:
        sys.exit("CONTENT_URL doesn't look like a Google Drive folder link "
                 "(expected https://drive.google.com/drive/folders/...).")
    return m.group(1)


def fetch_google_drive(url: str, key: str, dest: Path) -> Path:
    """Download a folder shared as 'Anyone with the link', using the Drive API."""
    import requests

    session = requests.Session()

    def get(endpoint: str, **params):
        resp = session.get(endpoint, params={"key": key, "supportsAllDrives": "true", **params}, timeout=120)
        if resp.status_code == 404:
            sys.exit("Google Drive says the folder doesn't exist or isn't shared. Set its "
                     "sharing to 'Anyone with the link' (Viewer).")
        if resp.status_code in (400, 403):
            sys.exit(f"Google Drive refused the request ({resp.status_code}): {resp.text[:300]}")
        resp.raise_for_status()
        return resp

    def walk(folder_id: str, target: Path, depth: int = 0) -> None:
        target.mkdir(parents=True, exist_ok=True)
        page_token = None
        while True:
            params = {
                "q": f"'{folder_id}' in parents and trashed = false",
                "fields": "nextPageToken, files(id, name, mimeType, createdTime)",
                "pageSize": "1000",
                "includeItemsFromAllDrives": "true",
            }
            if page_token:
                params["pageToken"] = page_token
            listing = get(DRIVE_API, **params).json()
            for f in listing.get("files", []):
                name = f["name"].replace("/", "-").strip()
                if not name or name in (".", ".."):
                    continue
                if f["mimeType"] == FOLDER_MIME:
                    if depth < 3:
                        walk(f["id"], target / name, depth + 1)
                    continue
                if f["mimeType"] == DOC_MIME:
                    # A Google Doc called "settings" works just like settings.txt.
                    if Path(name).stem.lower() != "settings" or depth:
                        continue
                    out = target / "settings.txt"
                    out.write_bytes(get(f"{DRIVE_API}/{f['id']}/export", mimeType="text/plain").content)
                elif Path(name).suffix.lower() in IMAGE_EXT or name.lower() == "settings.txt":
                    out = target / name
                    out.write_bytes(get(f"{DRIVE_API}/{f['id']}", alt="media").content)
                else:
                    continue
                # Order prints by when they were added to Drive (newest first).
                ts = datetime.fromisoformat(f["createdTime"].replace("Z", "+00:00")).timestamp()
                os.utime(out, (ts, ts))
            page_token = listing.get("nextPageToken")
            if not page_token:
                return

    walk(drive_folder_id(url), dest)
    return dest


def fetch_dropbox(url: str, dest: Path) -> Path:
    import requests

    # A shared-folder link with dl=1 downloads the whole folder as a zip.
    url = re.sub(r"([?&])dl=0", r"\1dl=1", url)
    if "dl=1" not in url:
        url += ("&" if "?" in url else "?") + "dl=1"
    resp = requests.get(url, timeout=300)
    resp.raise_for_status()
    with zipfile.ZipFile(io.BytesIO(resp.content)) as zf:
        for info in zf.infolist():
            name = info.filename.lstrip("/")
            if not name or ".." in Path(name).parts:
                continue
            target = dest / name
            if info.is_dir():
                target.mkdir(parents=True, exist_ok=True)
                continue
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(zf.read(info))
            # Keep Dropbox's modified time so "newest first" ordering works.
            ts = datetime(*info.date_time).timestamp()
            os.utime(target, (ts, ts))
    return dest


def content_root(path: Path) -> Path:
    """Step into a lone wrapper folder (zip downloads sometimes add one)."""
    while True:
        entries = [p for p in path.iterdir() if not p.name.startswith(".")]
        if len(entries) == 1 and entries[0].is_dir() and not (path / "settings.txt").exists():
            path = entries[0]
        else:
            return path


# --------------------------------------------------------------------------
# Reading settings and captions
# --------------------------------------------------------------------------

def read_settings(folder: Path) -> dict:
    settings = dict(DEFAULT_SETTINGS)
    files = [p for p in folder.iterdir() if p.name.lower() in ("settings.txt", "settings.txt.txt")]
    if not files:
        return settings
    text = files[0].read_text(encoding="utf-8-sig", errors="replace")
    lines = text.splitlines()
    for i, line in enumerate(lines):
        if ":" not in line:
            continue
        key, value = line.split(":", 1)
        key = key.strip().lower().replace("color", "colour")
        if key == "about":
            # Everything from "About:" to the end of the file is the about text.
            rest = [value.strip()] + lines[i + 1:]
            settings["about"] = "\n".join(rest).strip()
            break
        if key in settings:
            settings[key] = value.strip()
    return settings


def caption_from_filename(stem: str) -> tuple[str, str]:
    """'2026-03 Heron - reduction linocut_ 2026' -> ('Heron', 'reduction linocut, 2026')."""
    text = stem.replace("_", " ").strip()
    text = re.sub(r"^\s*(\d{4}[-.]\d{1,2}([-.]\d{1,2})?|\d{1,3})[\s.)_-]+", "", text)
    text = re.sub(r"\s+", " ", text)
    if re.fullmatch(r"(IMG|DSC|PXL|Photo|Screenshot)\b.*", text, re.I):
        return "", ""  # camera file name: no caption rather than a silly one
    title, sep, details = text.partition(" - ")
    return title.strip(), details.strip()


def collect_prints(folder: Path) -> list[dict]:
    prints = []
    for path in folder.rglob("*"):
        if not path.is_file() or path.suffix.lower() not in IMAGE_EXT:
            continue
        rel = path.relative_to(folder)
        if any(part.startswith(".") or part.startswith("_") for part in rel.parts):
            continue  # hidden, or e.g. "_drafts" folders she wants kept off the site
        section = rel.parts[0] if len(rel.parts) > 1 else ""
        title, details = caption_from_filename(path.stem)
        prints.append({
            "path": path,
            "section": section,
            "title": title,
            "details": details,
            "mtime": path.stat().st_mtime,
            "sort_name": path.name.lower(),
        })
    # Newest first; ties broken by name so the order is stable.
    prints.sort(key=lambda p: (-p["mtime"], p["sort_name"]))
    return prints


# --------------------------------------------------------------------------
# Images
# --------------------------------------------------------------------------

def save_resized(img: Image.Image, size: int, target: Path) -> tuple[int, int]:
    copy = img.copy()
    copy.thumbnail((size, size), Image.LANCZOS)
    copy.save(target, "JPEG", quality=85, optimize=True, progressive=True)
    return copy.size


def slugify(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")[:50] or "print"


def process_images(prints: list[dict]) -> list[dict]:
    img_dir = OUT / "img"
    img_dir.mkdir(parents=True, exist_ok=True)
    items = []
    for p in prints:
        data = p["path"].read_bytes()
        digest = hashlib.sha1(data).hexdigest()[:10]
        base = f"{slugify(p['title'] or p['path'].stem)}-{digest}"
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
            print(f"  skipped {p['path'].name}: {exc}", file=sys.stderr)
            continue
        items.append({
            "full": f"img/{base}.jpg",
            "thumb": f"img/{base}-t.jpg",
            "w": full_w, "h": full_h, "tw": thumb_w, "th": thumb_h,
            "title": p["title"], "details": p["details"], "section": p["section"],
        })
        print(f"  {p['path'].name}")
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


def render(settings: dict, items: list[dict], site_url: str) -> str:
    sections = []
    for it in items:
        if it["section"] and it["section"] not in sections:
            sections.append(it["section"])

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
    if len(sections) > 1 or (sections and any(not it["section"] for it in items)):
        buttons = ['<button class="on" data-filter="">All</button>']
        buttons += [f'<button data-filter="{esc(s)}">{esc(s)}</button>' for s in sections]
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

    font = settings["font"].lower()
    font_stack = ('"Helvetica Neue", Helvetica, Arial, system-ui, sans-serif' if "sans" in font
                  else 'Georgia, "Iowan Old Style", "Palatino Linotype", serif')

    og_image = ""
    if items:
        og_image = f'<meta property="og:image" content="{esc(site_url.rstrip("/") + "/" + items[0]["full"])}">'

    template = string.Template((ROOT / "template.html").read_text(encoding="utf-8"))
    return template.substitute(
        name=esc(settings["name"]),
        tagline=esc(settings["tagline"]),
        description=esc(settings["tagline"] or f"Prints by {settings['name']}"),
        bg=safe_colour(settings["background colour"], DEFAULT_SETTINGS["background colour"]),
        ink=safe_colour(settings["text colour"], DEFAULT_SETTINGS["text colour"]),
        accent=safe_colour(settings["accent colour"], DEFAULT_SETTINGS["accent colour"]),
        font=font_stack,
        og_image=og_image,
        filters=filters,
        gallery="\n".join(figures) or '<p class="empty">New prints coming soon.</p>',
        about=about,
        about_link='<a href="#about">About</a>' if about else "",
        year=datetime.now().year,
        data=json.dumps([{"full": it["full"], "w": it["w"], "h": it["h"],
                          "title": it["title"], "details": it["details"]} for it in items]),
    )


# --------------------------------------------------------------------------

def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--content", type=Path, help="local content folder (instead of CONTENT_URL)")
    ap.add_argument("--site-url", default=os.environ.get("SITE_URL", ""), help="public address, for link previews")
    args = ap.parse_args()

    with tempfile.TemporaryDirectory() as tmp:
        if args.content:
            folder = args.content
        elif os.environ.get("CONTENT_URL"):
            print("Downloading shared folder...")
            folder = fetch_content(os.environ["CONTENT_URL"].strip(), Path(tmp))
        else:
            folder = ROOT / "example-content"
            print("No CONTENT_URL set; building from example-content/")
        folder = content_root(folder)

        if OUT.exists():
            shutil.rmtree(OUT)
        OUT.mkdir()
        settings = read_settings(folder)
        prints = collect_prints(folder)
        print(f"Found {len(prints)} images")
        items = process_images(prints)

        (OUT / "index.html").write_text(render(settings, items, args.site_url), encoding="utf-8")
        for asset in ("style.css", "gallery.js", "favicon.svg"):
            shutil.copy(ROOT / "assets" / asset, OUT / asset)
        (OUT / ".nojekyll").touch()
    print(f"Built {len(items)} prints into {OUT}")


if __name__ == "__main__":
    main()
