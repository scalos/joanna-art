# Joanna's print portfolio

A lightweight gallery site, hosted free on GitHub Pages. Joanna never touches GitHub.
Her prints and settings live in a shared Dropbox (or Google Drive) folder, and a
scheduled GitHub Action rebuilds the site from that folder every 2 hours.

```
 Joanna's shared folder  ──(every 2h)──▶  build.py  ──▶  GitHub Pages
  photos + settings.txt                   resize, caption,
                                          generate HTML
```

## How Joanna updates the site

See [`HOW-TO-ADD-PRINTS.txt`](HOW-TO-ADD-PRINTS.txt). In short:

- **Add a print:** drop a photo in the folder, named `Title - details.jpg`.
- **Group prints:** use sub-folders. Each one becomes a filter button.
- **Hide a print:** move it into a folder starting with `_` (e.g. `_drafts`).
- **Change name, bio, contact details or colours:** edit `settings.txt`.

## One-time setup

1. **Make this repository public.** Go to *Settings → General → Danger Zone →
   Change visibility*. Free GitHub accounts can only use Pages on public repositories.
2. **Turn on Pages.** Go to *Settings → Pages → Build and deployment → Source*
   and choose **GitHub Actions**.
3. **Create the shared folder.**
   - Make a Dropbox folder (e.g. `Website`) and share it with Joanna so she can
     edit it.
   - Copy `example-content/settings.txt` and `HOW-TO-ADD-PRINTS.txt` into it.
   - Create a view-only link: *Share → Copy link*, with "Anyone with the link can view".
   - Google Drive also works: share the folder as "Anyone with the link → Viewer".
     Drive can only fetch about 50 files per folder, so Dropbox is the better choice
     for a growing portfolio.
4. **Give the link to the site.** Go to *Settings → Secrets and variables →
   Actions → New repository secret*, name it `CONTENT_URL`, and paste the link.
   It's a secret so the folder link isn't visible in this public repository.
5. **Run it.** Go to *Actions → Build and publish site → Run workflow*. The site
   appears at `https://<username>.github.io/joanna-art/`.

Until `CONTENT_URL` is set, the site shows the placeholder prints in
`example-content/`.

### Update now instead of waiting

Go to *Actions → Build and publish site → Run workflow*. This also works from the
GitHub mobile app.

### Custom domain (later)

1. Buy the domain from any registrar.
2. In *Settings → Pages → Custom domain*, enter it and follow GitHub's DNS
   instructions.
3. Add a repository **variable** (not a secret) called `SITE_URL` set to
   `https://yourdomain.com`, so link previews use the right address.

## Working on the code

```sh
pip install -r requirements.txt
python build.py                                # builds from example-content/
python build.py --content ~/Dropbox/Website    # or from any local folder
python -m http.server -d _site                 # preview at http://localhost:8000
```

| File | What it does |
| --- | --- |
| `build.py` | Downloads the folder, resizes images (2000px full, 900px thumbnails), reads captions and settings, and writes `_site/` |
| `template.html` | Page layout |
| `assets/style.css` | Styling. Colours and font come from `settings.txt` |
| `assets/gallery.js` | Filter buttons and the full-screen viewer (keyboard and swipe) |
| `.github/workflows/site.yml` | Schedule, build and deploy |

Supported image types: JPG, PNG, WebP, HEIC (iPhone), TIFF and GIF. A file that
can't be read is skipped and doesn't break the build.
