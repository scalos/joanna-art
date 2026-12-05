// Admin backend for the portfolio site, running as a Cloudflare Worker.
//
// The admin page (public/index.html) talks to these endpoints. The worker holds
// the GitHub token, so the browser never sees it, and it saves every change as
// a commit to content/ in the site's repository. That commit triggers the
// "Build and publish site" workflow, which updates the public site.
//
// Configuration (see wrangler.toml and the README):
//   ADMIN_PASSWORD  secret  the password Joanna logs in with
//   CONTENT_TOKEN   secret  fine-grained GitHub token: Contents read/write,
//                           Actions read, on this repository only
//   GITHUB_REPO, GITHUB_BRANCH, SITE_URL   plain variables

const SESSION_COOKIE = "admin_session";
const SESSION_DAYS = 90;
const MAX_UPLOAD = 25 * 1024 * 1024;
const IMAGE_FILE = /^[a-z0-9][a-z0-9-]{0,80}\.(jpe?g|png|webp|gif|heic|heif|tiff?)$/;
const ID = /^[a-z0-9][a-z0-9-]{0,80}$/;
const SHA = /^[0-9a-f]{40}$/;
const SETTINGS_LIMITS = {
  name: 120, tagline: 200, email: 200, instagram: 200,
  background: 30, text: 30, accent: 30, font: 10, about: 8000,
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
  if (!env.ADMIN_PASSWORD || env.ADMIN_PASSWORD.length < 8 || !env.CONTENT_TOKEN || !env.GITHUB_REPO) {
    throw new HttpError(503, "The admin isn't set up yet (missing password or GitHub token).");
  }
  const route = `${request.method} ${url.pathname}`;

  // Requests that change something must come from our own page's script:
  // browsers won't send this header cross-site without permission (CSRF guard).
  if (request.method !== "GET" && request.headers.get("X-Requested-With") !== "admin") {
    throw new HttpError(403, "Forbidden");
  }

  if (route === "POST /api/login") return login(request, env);
  if (route === "POST /api/logout") return json({ ok: true }, 200, { "Set-Cookie": cookie("", 0) });

  if (!(await hasSession(request, env))) throw new HttpError(401, "Please log in.");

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
// Login sessions: a signed, expiring cookie. Changing ADMIN_PASSWORD logs
// everyone out, because the signing key is derived from it.
// ---------------------------------------------------------------------------

async function login(request, env) {
  if (env.LOGIN_LIMITER) {
    const ip = request.headers.get("CF-Connecting-IP") || "unknown";
    const { success } = await env.LOGIN_LIMITER.limit({ key: ip });
    if (!success) throw new HttpError(429, "Too many attempts. Wait a minute and try again.");
  }
  const body = await request.json().catch(() => ({}));
  const given = typeof body.password === "string" ? body.password : "";
  if (!(await safeEqual(given, env.ADMIN_PASSWORD))) {
    await new Promise((r) => setTimeout(r, 600));
    throw new HttpError(401, "That password isn't right.");
  }
  const expires = Math.floor(Date.now() / 1000) + SESSION_DAYS * 86400;
  const token = `${expires}.${await sign(String(expires), env)}`;
  return json({ ok: true }, 200, { "Set-Cookie": cookie(token, SESSION_DAYS * 86400) });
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
  const seed = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("session-v1:" + env.ADMIN_PASSWORD));
  return crypto.subtle.importKey("raw", seed, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
}

async function sign(text, env) {
  const mac = await crypto.subtle.sign("HMAC", await hmacKey(env), new TextEncoder().encode(text));
  return base64url(new Uint8Array(mac));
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
