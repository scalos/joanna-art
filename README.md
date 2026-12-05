# Joanna's print portfolio

A lightweight gallery site, hosted free on GitHub Pages, with a password-protected
admin page where Joanna adds prints and edits the site. She never touches GitHub.

```
 Admin page (Cloudflare, free)                 GitHub                      GitHub Pages
 log in, upload, caption,   ── Publish ──▶  commit to content/  ──▶  build.py  ──▶  public site
 reorder, sections, settings                (images + site.json)    (about a minute)
```

- **Public site:** <https://scalos.github.io/joanna-art/>
- **Admin:** <https://joanna-art-admin.calos-sam.workers.dev>

## What Joanna can do in the admin

- **Add prints:** drag photos in, or tap to choose them from a phone. They're shrunk
  in the browser before uploading, so photos straight from a phone are fine.
- **Edit captions:** type a title and details (technique, size, year...).
- **Reorder:** drag a print, or use the arrows. The website shows prints in this order.
- **Hide or delete:** hidden prints stay in the admin but come off the website.
- **Sections:** create sections such as "Linocuts" and assign prints to them. Each
  section becomes a filter button on the site.
- **About & style:** name, tagline, bio, email, Instagram, colours and lettering,
  with a live preview.
- **Publish:** nothing changes on the website until she presses **Publish changes**.
  The admin then shows when the update is live (about a minute). Unpublished work is
  saved in her browser, so closing the tab doesn't lose it.

## One-time setup

Pages is already on. The rest takes about 15 minutes.

### 1. Create a GitHub token for the admin

This lets the admin save changes to this repository, and nothing else.

1. Go to GitHub → your photo → **Settings → Developer settings → Personal access
   tokens → Fine-grained tokens → Generate new token**.
2. Fill it in:
   - **Name:** `joanna-art admin`
   - **Expiration:** the longest offered (then set a calendar reminder to renew it)
   - **Repository access:** *Only select repositories* → `joanna-art`
   - **Permissions → Repository permissions:** **Contents: Read and write** and
     **Actions: Read-only**
3. Generate it and copy the token.

### 2. Set up Cloudflare

1. Sign up at <https://dash.cloudflare.com/sign-up> (the free plan).
2. Open **Workers & Pages** once. If it asks you to choose a `workers.dev`
   subdomain, pick one (e.g. `joanna`). It becomes part of the admin's address.
3. Copy your **Account ID**. It's in the right-hand column of the Workers & Pages
   overview (or under *Account home → ⋯ → Copy account ID*).
4. Create an API token: **My Profile → API Tokens → Create Token → "Edit Cloudflare
   Workers" template**. Choose your account under *Account Resources* and *All zones*
   under *Zone Resources*, then **Continue → Create Token**. Copy it.

### 3. Add four secrets to this repository

Go to **Settings → Secrets and variables → Actions → New repository secret** and add:

| Name | Value |
| --- | --- |
| `CLOUDFLARE_API_TOKEN` | the Cloudflare token from step 2 |
| `CLOUDFLARE_ACCOUNT_ID` | the Account ID from step 2 |
| `CONTENT_TOKEN` | the GitHub token from step 1 |
| `ADMIN_PASSWORD` | the starting password (at least 8 characters; a few random words is good, e.g. `heron ink copper spring`). She can change it later in the admin |

If you added `CONTENT_URL` or `GOOGLE_API_KEY` earlier, delete them because they're no
longer used. You can also delete the Google Cloud project.

### 4. Deploy the admin

Go to **Actions → Deploy admin → Run workflow**. When it finishes, open the run and look
for the `https://joanna-art-admin.….workers.dev` address in the log. That's the
admin. Bookmark it on Joanna's phone and computer.

## Day-to-day

- **Swap in a better photo of a print:** **Replace photo** on the print's picture.
  The title, details, section and place stay the same. **Undo** brings back the photo
  that's on the website, until she publishes; publishing removes the old photo.
- **Change the admin password:** use **Change password** at the top of the admin.
  Other devices are logged out and need the new password. Once it's been changed
  there, the `ADMIN_PASSWORD` secret is no longer used.
- **Forgotten password:** once email reset is switched on (see *Custom domain*),
  use **Forgot your password?** on the login page. A single-use link, valid for
  30 minutes, goes to both saved email addresses. Until then, or if email fails:
  in the Cloudflare dashboard, open *Storage & Databases → KV →
  joanna-art-admin-auth*, delete the `password` entry, and log in with the
  `ADMIN_PASSWORD` secret again. Then choose a new password in the admin.
- **Renew the GitHub token when it expires:** if publishing starts saying
  "GitHub refused the request", generate a new token (step 1), update `CONTENT_TOKEN`,
  and run *Deploy admin* again.
- **Rebuild the site by hand:** *Actions → Build and publish site → Run workflow*.
- **Restore an old version:** every publish is a commit, so any earlier state of the
  site can be brought back from the repository history.

### Custom domain (later)

- **Public site:** in *Settings → Pages → Custom domain*, enter the domain and follow
  GitHub's DNS instructions. Then add a repository **variable** (not a secret) called
  `SITE_URL` set to `https://yourdomain.com`, and change `SITE_URL` in
  `admin/wrangler.toml` to match.
- **Admin:** if the domain's DNS is on Cloudflare, add `admin.yourdomain.com` under
  *Workers & Pages → joanna-art-admin → Settings → Domains & Routes*.
- **Password reset by email:** needs the domain on Cloudflare. Turn on *Email
  Routing* for the domain, and add both people's addresses as destination addresses
  (each person confirms by email). Then uncomment the `send_email` block at the bottom
  of `admin/wrangler.toml` and fill in `RESET_EMAILS`, `RESET_FROM` and `ADMIN_URL`.
  "Forgot your password?" appears on the login page after the next deploy.

## Making changes safely

Code changes go through a pull request. Nothing reaches Joanna's site or admin
until the PR is merged into `main`.

1. **Work happens on a branch**, and a pull request is opened for it.
2. **Tests run automatically** on the PR (*Tests* check). They build the site and drive
   the real admin in a browser against a fake GitHub: logging in, uploading,
   captions, sections, reordering, hiding, deleting, publishing, two devices at
   once, light/dark themes, passwords and reset emails, plus security checks.
   A red ✗ means something broke. Screenshots are attached to the run under
   *Artifacts → screenshots*.
3. **A staging copy is deployed** (*Preview* check), and a comment on the PR links to:
   - **Staging site:** `https://joanna-art-staging.calos-sam.workers.dev`, built with
     the PR's code and Joanna's current prints.
   - **Staging admin:** `https://joanna-art-admin-staging.calos-sam.workers.dev`,
     running the PR's admin code. Log in with the `ADMIN_PASSWORD` secret. It saves
     to the `staging` branch, never `main`, and has its own password storage, so
     anything done there is safe to try. Publishing from it updates the staging site
     after about a minute.

   There is one staging setup, shared by all PRs: the most recently pushed PR is the
   one on staging. Every new push resets staging to Joanna's live prints.
4. **Merge the PR** when it looks right. That deploys it for real, as before.
5. **If something goes wrong after merging,** press *Revert* on the merged PR. Her
   prints and settings live in `content/`, separately from the code, so reverting
   a code change never undoes her content.

To require a PR and passing tests before anything lands on `main`, add a ruleset
(*Settings → Rules → Rulesets → New branch ruleset*): target `main`, turn on
*Require a pull request before merging* and *Require status checks to pass*
(choose **test**), and add **Repository admin** to the *Bypass list*. The bypass
is needed because the admin publishes Joanna's changes to `main` with your token.

## How it works

| Path | What it is |
| --- | --- |
| `content/site.json` | Settings, sections and prints (in display order). Written by the admin |
| `content/prints/` | Original images (up to 2400px, already shrunk by the admin) |
| `build.py` | Makes web-sized images (2000px and 900px thumbnails) and writes `_site/` |
| `template.html`, `assets/` | Public site layout, styles and the gallery viewer |
| `admin/src/worker.js` | Admin backend: login, image upload, publish (commits via the GitHub API) |
| `admin/public/index.html` | The admin page |
| `.github/workflows/site.yml` | Builds and deploys the public site on every content change |
| `.github/workflows/admin.yml` | Deploys the admin to Cloudflare when `admin/` changes |
| `.github/workflows/test.yml` | Runs `tests/` on every pull request |
| `.github/workflows/preview.yml` | Deploys the staging site and admin for a pull request |
| `.github/scripts/` | Small helper scripts used by the workflows |
| `tests/` | End-to-end tests (`run.js`), a fake GitHub, and test content |

**Security**
- The password check, the GitHub token and all writes happen in the worker. The
  browser only gets a signed, HttpOnly session cookie (90 days).
- Login, password-change and reset attempts are rate-limited to 5 a minute, and
  at most one reset email goes out every 2 minutes.
- A changed password is stored as a salted PBKDF2 hash in Workers KV, never in
  plain text. Reset links are single-use, expire after 30 minutes, and only go to
  the addresses in the config, never to an address typed on the page.
- The worker validates everything it writes, and only touches files under `content/`.

### Working on it locally

```sh
# Run the tests (first time: cd tests && npm install && npx playwright install chromium)
node tests/run.js              # everything
node tests/run.js publishing   # one suite: publishing, conflict, theme or passwords

pip install -r requirements.txt
python build.py && python -m http.server -d _site      # public site at :8000

cd admin
printf 'ADMIN_PASSWORD=localtest123\nCONTENT_TOKEN=<a token>\n' > .dev.vars
npx wrangler dev                                        # admin at :8787
```

Locally, the admin writes to the real repository unless `GITHUB_API` in `.dev.vars`
points somewhere else.
