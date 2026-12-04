# Joanna's print portfolio

A lightweight gallery site, hosted free on GitHub Pages. Joanna never touches GitHub.
Her prints and settings live in a shared Google Drive folder, and a scheduled
GitHub Action rebuilds the site from that folder every 2 hours.

```
 Shared Google Drive     ──(every 2h)──▶  build.py  ──▶  GitHub Pages
  photos + settings doc                   resize, caption,
                                          generate HTML
```

## How Joanna updates the site

See [`HOW-TO-ADD-PRINTS.txt`](HOW-TO-ADD-PRINTS.txt). In short:

- **Add a print:** drop a photo in the folder, named `Title - details.jpg`.
- **Group prints:** use sub-folders. Each one becomes a filter button.
- **Hide a print:** move it into a folder starting with `_` (e.g. `_drafts`).
- **Change name, bio, contact details or colours:** edit the `settings` Google Doc.

## One-time setup

1. **Make this repository public** and set *Settings → Pages → Source* to
   **GitHub Actions**. (Done.)
2. **Create the shared Google Drive folder.**
   - Make a folder (e.g. `Website`) and share it with Joanna as an **Editor**.
   - Set *General access* to **Anyone with the link → Viewer**, then copy the link.
   - Create a Google Doc in the folder named **`settings`** and paste in the
     contents of [`example-content/settings.txt`](example-content/settings.txt).
   - Upload [`HOW-TO-ADD-PRINTS.txt`](HOW-TO-ADD-PRINTS.txt) for Joanna's reference.
3. **Create a Google API key.** It's free and you only do this once. It lets the
   site read the folder.
   1. Go to <https://console.cloud.google.com/>, sign in, and create a project
      (e.g. "joanna-art").
   2. Go to *APIs & Services → Library*, search for **Google Drive API**, and click
      **Enable**.
   3. Go to *APIs & Services → Credentials → Create credentials → API key*.
   4. Edit the key. Under *API restrictions* choose **Restrict key → Google Drive
      API**, then save. The key can only read files that are already public-by-link.
4. **Give both to the site.** Go to *Settings → Secrets and variables → Actions →
   New repository secret* and add two secrets:
   - `CONTENT_URL`: the folder link
   - `GOOGLE_API_KEY`: the key

   Secrets keep the folder link and key hidden even though this repository is public.
5. **Run it.** Go to *Actions → Build and publish site → Run workflow*. The site
   appears at `https://scalos.github.io/joanna-art/`.

Until `CONTENT_URL` is set, the site shows the placeholder prints in
`example-content/`. A shared Dropbox folder link also works as `CONTENT_URL`,
and it needs no API key.

### If a build fails

Open the failed run under *Actions*. The "Build site" step says what's wrong in
plain words. Usually the folder isn't shared as "Anyone with the link", or the
Drive API isn't enabled for the key.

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
python build.py --content ~/Pictures/Website    # or from any local folder
python -m http.server -d _site                 # preview at http://localhost:8000
```

| File | What it does |
| --- | --- |
| `build.py` | Downloads the Drive folder, resizes images (2000px full, 900px thumbnails), reads captions and settings, and writes `_site/` |
| `template.html` | Page layout |
| `assets/style.css` | Styling. Colours and font come from the settings doc |
| `assets/gallery.js` | Filter buttons and the full-screen viewer (keyboard and swipe) |
| `.github/workflows/site.yml` | Schedule, build and deploy |

Supported image types: JPG, PNG, WebP, HEIC (iPhone), TIFF and GIF. A file that
can't be read is skipped and doesn't break the build.
