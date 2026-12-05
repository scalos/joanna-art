// Admin backend for the portfolio site, running as a Cloudflare Worker.
//
// The admin page (public/index.html) talks to these endpoints. The worker holds
// the GitHub token, so the browser never sees it, and it saves every change as
// a commit to content/ in the site's repository. That commit triggers the
// "Build and publish site" workflow, which updates the public site.
//
// Configuration (see wrangler.toml and the README):
//   ADMIN_PASSWORD  secret  the starting password. Once a new password is set in
//                           the admin (or by email reset), the one stored in KV is
//                           used instead.
//   CONTENT_TOKEN   secret  fine-grained GitHub token: Contents read/write,
//                           Actions read, on this repository only
//   AUTH            KV      stores the changed password and reset links
//   EMAIL           send_email binding, plus RESET_EMAILS and RESET_FROM
//                           variables: optional, turns on "Forgot password?"
//   GITHUB_REPO, GITHUB_BRANCH, SITE_URL   plain variables

const SESSION_COOKIE = "admin_session";
const SESSION_DAYS = 90;
const RESET_MINUTES = 30;
const MIN_PASSWORD = 8;
const PBKDF2_ITERATIONS = 10000; // kept low: the free Workers plan allows ~10ms of CPU per request
const MAX_UPLOAD = 25 * 1024 * 1024;
const IMAGE_FILE = /^[a-z0-9][a-z0-9-]{0,80}\.(jpe?g|png|webp|gif|heic|heif|tiff?)$/;
const ID = /^[a-z0-9][a-z0-9-]{0,80}$/;
const SHA = /^[0-9a-f]{40}$/;
const SETTINGS_LIMITS = {
  name: 120, tagline: 200, email: 200, instagram: 200,
  background: 30, text: 30, accent: 30, font: 10, about: 8000,
  theme: 10, dark_background: 30, dark_text: 30, dark_accent: 30, about_photo: 90,
};

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/api/")) {
      // Everything else is the admin page itself (served from public/).
      return env.ASSETS ? env.ASSETS.fetch(request) : new Response("Not found", { status: 404 });
    }
    try {
      return await handleApi(request, env, url);
    } catch (err) {
      if (err instanceof HttpError) return json({ error: err.message }, err.status);
      console.error(err);
      return json({ error: "Something went wrong on the server. Please try again." }, 500);
    }
  },
};

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

async function handleApi(request, env, url) {
  if (!env.ADMIN_PASSWORD || env.ADMIN_PASSWORD.length < MIN_PASSWORD || !env.CONTENT_TOKEN || !env.GITHUB_REPO) {
    throw new HttpError(503, "The admin isn't set up yet (missing password or GitHub token).");
  }
  const route = `${request.method} ${url.pathname}`;

  // Requests that change something must come from our own page's script:
  // browsers won't send this header cross-site without permission (CSRF guard).
  if (request.method !== "GET" && request.headers.get("X-Requested-With") !== "admin") {
    throw new HttpError(403, "Forbidden");
  }

  if (route === "GET /api/config") return json({ resetAvailable: resetAvailable(env) });
  if (route === "POST /api/login") return login(request, env);
  if (route === "POST /api/logout") return json({ ok: true }, 200, { "Set-Cookie": cookie("", 0) });
  if (route === "POST /api/reset-request") return resetRequest(request, env, url);
  if (route === "POST /api/reset") return resetPassword(request, env);

  if (!(await hasSession(request, env))) throw new HttpError(401, "Please log in.");

  if (route === "POST /api/password") return changePassword(request, env);
  const gh = github(env);
  if (route === "GET /api/state") return state(env, gh);
  if (route === "POST /api/upload") return upload(request, gh);
  if (route === "POST /api/publish") return publish(request, env, gh);
  if (route === "GET /api/deploy-status") return deployStatus(url, gh);
  const blob = url.pathname.match(/^\/api\/blob\/([0-9a-f]{40})$/);
  if (request.method === "GET" && blob) return getBlob(blob[1], gh);
  throw new HttpError(404, "Not found");
}

// ---------------------------------------------------------------------------
// Passwords. The password starts as the ADMIN_PASSWORD secret. Changing it in
// the admin (or by email reset) stores a salted hash in KV, which then wins.
// ---------------------------------------------------------------------------

async function storedPassword(env) {
  if (!env.AUTH) return null;
  const raw = await env.AUTH.get("password");
  return raw ? JSON.parse(raw) : null;
}

async function pbkdf2(password, salt, iterations) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, key, 256);
  return base64url(new Uint8Array(bits));
}

async function checkPassword(given, env) {
  const stored = await storedPassword(env);
  if (!stored) return safeEqual(given, env.ADMIN_PASSWORD);
  const hash = await pbkdf2(given, fromBase64url(stored.salt), stored.iterations);
  return safeEqual(hash, stored.hash);
}

async function setPassword(password, env) {
  if (!env.AUTH) throw new HttpError(503, "Changing the password isn't set up (missing AUTH storage).");
  if (typeof password !== "string" || password.length < MIN_PASSWORD) {
    throw new HttpError(400, `The new password needs at least ${MIN_PASSWORD} characters.`);
  }
  if (password.length > 200) throw new HttpError(400, "That password is too long.");
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const record = {
    salt: base64url(salt),
    hash: await pbkdf2(password, salt, PBKDF2_ITERATIONS),
    iterations: PBKDF2_ITERATIONS,
    changed: new Date().toISOString(),
  };
  await env.AUTH.put("password", JSON.stringify(record));
}

async function limit(request, env, prefix) {
  if (!env.LOGIN_LIMITER) return;
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  const { success } = await env.LOGIN_LIMITER.limit({ key: `${prefix}:${ip}` });
  if (!success) throw new HttpError(429, "Too many attempts. Wait a minute and try again.");
}

async function login(request, env) {
  await limit(request, env, "login");
  const body = await request.json().catch(() => ({}));
  const given = typeof body.password === "string" ? body.password : "";
  if (!(await checkPassword(given, env))) {
    await new Promise((r) => setTimeout(r, 600));
    throw new HttpError(401, "That password isn't right.");
  }
  return withSession(env, { ok: true });
}

async function changePassword(request, env) {
  await limit(request, env, "login");
  const body = await request.json().catch(() => ({}));
  if (!(await checkPassword(typeof body.current === "string" ? body.current : "", env))) {
    throw new HttpError(400, "Your current password isn't right.");
  }
  await setPassword(body.password, env);
  // Other devices are logged out (the session key changed); keep this one in.
  return withSession(env, { ok: true });
}

// ---------------------------------------------------------------------------
// "Forgot password?": emails a single-use link, valid for 30 minutes, to the
// addresses in RESET_EMAILS. The address is never taken from the request, so
// the form can't be used to send email to anyone else.
// ---------------------------------------------------------------------------

function resetEmails(env) {
  return String(env.RESET_EMAILS || "").split(",").map((s) => s.trim()).filter((s) => /^[^\s@<>]+@[^\s@<>]+$/.test(s));
}

function resetAvailable(env) {
  return Boolean(env.AUTH && env.EMAIL && env.RESET_FROM && resetEmails(env).length);
}

async function resetRequest(request, env, url) {
  if (!resetAvailable(env)) throw new HttpError(503, "Password reset by email isn't set up yet.");
  await limit(request, env, "reset");
  const reply = { ok: true, message: "A reset link is on its way. Check your email (and the spam folder). The link works for 30 minutes." };
  // At most one email every couple of minutes, whoever asks.
  if (await env.AUTH.get("reset-cooldown")) return json(reply);
  await env.AUTH.put("reset-cooldown", "1", { expirationTtl: 120 });

  const token = base64url(crypto.getRandomValues(new Uint8Array(32)));
  await env.AUTH.put(`reset:${await sha256(token)}`, "1", { expirationTtl: RESET_MINUTES * 60 });
  const link = `${(env.ADMIN_URL || url.origin).replace(/\/$/, "")}/#reset=${token}`;
  const text = [
    "Someone (hopefully you) asked to reset the password for the website admin.",
    "",
    "Choose a new password here:",
    link,
    "",
    `This link works once, for the next ${RESET_MINUTES} minutes.`,
    "If you didn't ask for this, you can ignore this email. Nothing has changed.",
  ].join("\r\n");
  const { EmailMessage } = await import("cloudflare:email");
  const domain = env.RESET_FROM.split("@")[1];
  for (const to of resetEmails(env)) {
    const raw = [
      `From: Website admin <${env.RESET_FROM}>`,
      `To: <${to}>`,
      "Subject: Reset your website password",
      `Date: ${new Date().toUTCString()}`,
      `Message-ID: <${crypto.randomUUID()}@${domain}>`,
      "MIME-Version: 1.0",
      "Content-Type: text/plain; charset=utf-8",
      "Content-Transfer-Encoding: 8bit",
      "",
      text,
    ].join("\r\n");
    await env.EMAIL.send(new EmailMessage(env.RESET_FROM, to, raw));
  }
  return json(reply);
}

async function resetPassword(request, env) {
  if (!env.AUTH) throw new HttpError(503, "Password reset isn't set up.");
  await limit(request, env, "reset");
  const body = await request.json().catch(() => ({}));
  const token = typeof body.token === "string" ? body.token : "";
  const key = `reset:${await sha256(token)}`;
  if (!token || !(await env.AUTH.get(key))) {
    throw new HttpError(400, "This reset link has expired or was already used. Ask for a new one from the login page.");
  }
  await setPassword(body.password, env);
  await env.AUTH.delete(key);
  return withSession(env, { ok: true });
}

// ---------------------------------------------------------------------------
// Login sessions: a signed, expiring cookie. The signing key is derived from
// the current password, so changing the password logs everyone else out.
// ---------------------------------------------------------------------------

async function withSession(env, data) {
  const expires = Math.floor(Date.now() / 1000) + SESSION_DAYS * 86400;
  const token = `${expires}.${await sign(String(expires), env)}`;
  return json(data, 200, { "Set-Cookie": cookie(token, SESSION_DAYS * 86400) });
}

function cookie(value, maxAge) {
  return `${SESSION_COOKIE}=${value}; Path=/api; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Strict`;
}

async function hasSession(request, env) {
  const raw = (request.headers.get("Cookie") || "")
    .split(/;\s*/).find((c) => c.startsWith(SESSION_COOKIE + "="));
  if (!raw) return false;
  const [expires, sig] = raw.slice(SESSION_COOKIE.length + 1).split(".");
  if (!expires || !sig || Number(expires) < Date.now() / 1000) return false;
  return safeEqual(sig, await sign(expires, env));
}

async function hmacKey(env) {
  const stored = await storedPassword(env);
  const secret = stored ? "kv:" + stored.hash : env.ADMIN_PASSWORD;
  const seed = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("session-v1:" + secret));
  return crypto.subtle.importKey("raw", seed, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
}

async function sign(text, env) {
  const mac = await crypto.subtle.sign("HMAC", await hmacKey(env), new TextEncoder().encode(text));
  return base64url(new Uint8Array(mac));
}

async function sha256(text) {
  return base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))));
}

// Compare two strings in constant time by comparing their HMACs.
async function safeEqual(a, b) {
  const key = await crypto.subtle.importKey("raw", crypto.getRandomValues(new Uint8Array(32)),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const [x, y] = await Promise.all([a, b].map((s) => crypto.subtle.sign("HMAC", key, new TextEncoder().encode(s))));
  const u = new Uint8Array(x), v = new Uint8Array(y);
  let diff = 0;
  for (let i = 0; i < u.length; i++) diff |= u[i] ^ v[i];
  return diff === 0;
}

// ---------------------------------------------------------------------------
// GitHub
// ---------------------------------------------------------------------------

function github(env) {
  const api = (env.GITHUB_API || "https://api.github.com").replace(/\/$/, "");
  const repo = env.GITHUB_REPO;
  const branch = env.GITHUB_BRANCH || "main";
  async function call(method, path, body, accept = "application/vnd.github+json") {
    const res = await fetch(`${api}/repos/${repo}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${env.CONTENT_TOKEN}`,
        Accept: accept,
        "User-Agent": "portfolio-admin",
        "X-GitHub-Api-Version": "2022-11-28",
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) {
      const text = await res.text();
      console.error(`GitHub ${method} ${path} -> ${res.status}: ${text.slice(0, 300)}`);
      if (res.status === 401 || res.status === 403) {
        throw new HttpError(502, "GitHub refused the request. The GitHub token may have expired or lack permission.");
      }
      const err = new HttpError(502, `GitHub returned an error (${res.status}).`);
      err.githubStatus = res.status;
      throw err;
    }
    return res;
  }
  return { call, branch, repo };
}

async function state(env, gh) {
  const head = await (await gh.call("GET", `/git/ref/heads/${gh.branch}`)).json();
  const sha = head.object.sha;
  const site = await (await gh.call("GET", `/contents/content/site.json?ref=${sha}`, null,
    "application/vnd.github.raw+json")).json();
  const files = await listPrintFiles(gh, sha);
  return json({ head: sha, site, files, siteUrl: env.SITE_URL || "" });
}

async function listPrintFiles(gh, ref) {
  try {
    const listing = await (await gh.call("GET", `/contents/content/prints?ref=${ref}`)).json();
    const files = {};
    for (const f of listing) if (f.type === "file") files[f.name] = f.sha;
    return files;
  } catch (err) {
    if (err.githubStatus === 404) return {}; // folder doesn't exist yet
    throw err;
  }
}

async function upload(request, gh) {
  const size = Number(request.headers.get("Content-Length") || 0);
  if (size > MAX_UPLOAD) throw new HttpError(413, "That image is too large (over 25 MB).");
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (!bytes.length) throw new HttpError(400, "The upload was empty.");
  if (bytes.length > MAX_UPLOAD) throw new HttpError(413, "That image is too large (over 25 MB).");
  // Store the image in the repository right away. It isn't part of the site
  // until a publish commit references it.
  const blob = await (await gh.call("POST", "/git/blobs", { content: base64(bytes), encoding: "base64" })).json();
  return json({ sha: blob.sha });
}

async function getBlob(sha, gh) {
  const res = await gh.call("GET", `/git/blobs/${sha}`, null, "application/vnd.github.raw");
  return new Response(res.body, {
    // Browsers detect the real image format themselves; this just marks it as an image.
    headers: { "Content-Type": "image/jpeg", "Cache-Control": "private, max-age=86400" },
  });
}

async function publish(request, env, gh) {
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") throw new HttpError(400, "Bad request.");
  const { base, uploads = {} } = body;
  if (!SHA.test(String(base))) throw new HttpError(400, "Bad request.");
  const site = cleanSite(body.site);

  const head = (await (await gh.call("GET", `/git/ref/heads/${gh.branch}`)).json()).object.sha;
  if (head !== base) {
    throw new HttpError(409, "The website was changed somewhere else since you opened this page. Reload the page (your changes are kept), then publish again.");
  }

  // Work out which images to add and which old ones are no longer used.
  const existing = await listPrintFiles(gh, head);
  const referenced = new Set(site.prints.map((p) => p.file));
  if (site.settings.about_photo) referenced.add(site.settings.about_photo);
  const tree = [];
  for (const file of referenced) {
    if (file in existing) continue;
    const sha = uploads[file];
    if (!SHA.test(String(sha))) throw new HttpError(400, `The image for one print (${file}) didn't finish uploading. Remove it and add it again.`);
    tree.push({ path: `content/prints/${file}`, mode: "100644", type: "blob", sha });
  }
  for (const file of Object.keys(existing)) {
    if (!referenced.has(file)) tree.push({ path: `content/prints/${file}`, mode: "100644", type: "blob", sha: null });
  }
  tree.push({ path: "content/site.json", mode: "100644", type: "blob", content: JSON.stringify(site, null, 2) + "\n" });

  const commit = await (await gh.call("GET", `/git/commits/${head}`)).json();
  const newTree = await (await gh.call("POST", "/git/trees", { base_tree: commit.tree.sha, tree })).json();
  const added = tree.filter((t) => t.sha && t.path.startsWith("content/prints/")).length;
  const removed = tree.filter((t) => t.sha === null).length;
  const parts = [];
  if (added) parts.push(`add ${added} print${added > 1 ? "s" : ""}`);
  if (removed) parts.push(`remove ${removed} print${removed > 1 ? "s" : ""}`);
  const message = `Update site from admin${parts.length ? ": " + parts.join(", ") : ""}`;
  const newCommit = await (await gh.call("POST", "/git/commits", {
    message, tree: newTree.sha, parents: [head],
  })).json();
  try {
    await gh.call("PATCH", `/git/refs/heads/${gh.branch}`, { sha: newCommit.sha, force: false });
  } catch (err) {
    if (err.githubStatus === 422) throw new HttpError(409, "The website was changed somewhere else at the same moment. Reload and publish again.");
    throw err;
  }
  return json({ head: newCommit.sha });
}

async function deployStatus(url, gh) {
  const sha = url.searchParams.get("sha") || "";
  if (!SHA.test(sha)) throw new HttpError(400, "Bad request.");
  const runs = await (await gh.call("GET", `/actions/runs?head_sha=${sha}&per_page=5`)).json();
  const run = (runs.workflow_runs || []).find((r) => r.path?.endsWith("site.yml")) || runs.workflow_runs?.[0];
  if (!run) return json({ status: "waiting" });
  if (run.status !== "completed") return json({ status: "building" });
  return json({ status: run.conclusion === "success" ? "live" : "failed", url: run.html_url });
}

// Only keep fields we know, with sensible lengths, so a bad request can't
// write anything strange into the repository.
function cleanSite(site) {
  if (!site || typeof site !== "object") throw new HttpError(400, "Bad request.");
  const str = (v, max) => (typeof v === "string" ? v : "").slice(0, max);
  const settings = {};
  for (const [k, max] of Object.entries(SETTINGS_LIMITS)) settings[k] = str(site.settings?.[k], max).trim();
  // The About photo lives with the prints' pictures, so it must be a safe file name too.
  if (settings.about_photo && !IMAGE_FILE.test(settings.about_photo)) throw new HttpError(400, "Bad photo data.");

  const sections = [];
  for (const s of Array.isArray(site.sections) ? site.sections.slice(0, 50) : []) {
    const name = str(s, 60).trim();
    if (name && !sections.includes(name)) sections.push(name);
  }

  const prints = [];
  const ids = new Set();
  for (const p of Array.isArray(site.prints) ? site.prints.slice(0, 2000) : []) {
    const id = str(p?.id, 81), file = str(p?.file, 90);
    if (!ID.test(id) || !IMAGE_FILE.test(file) || ids.has(id)) throw new HttpError(400, "Bad print data.");
    ids.add(id);
    const section = str(p.section, 60).trim();
    prints.push({
      id, file,
      title: str(p.title, 200).trim(),
      details: str(p.details, 400).trim(),
      section: sections.includes(section) ? section : "",
      hidden: p.hidden === true,
    });
  }
  return { settings, sections, prints };
}

// ---------------------------------------------------------------------------

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...headers },
  });
}

function base64(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function base64url(bytes) {
  return base64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64url(text) {
  const bin = atob(text.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}
