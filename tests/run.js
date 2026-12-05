#!/usr/bin/env node
// End-to-end tests for the website and admin.
//
// Starts a fake GitHub (mock-github.js), builds the site from tests/fixture,
// runs the real admin worker locally with `wrangler dev --env test`, and drives
// it in a real browser. Nothing here touches the real repository or Cloudflare.
//
//   cd tests && npm install && npx playwright install chromium   (first time)
//   node tests/run.js                 run everything
//   node tests/run.js passwords       run one suite (file name in suites/)
//
// Screenshots of every suite are saved in tests/.out/screenshots.

const { spawn, execFileSync } = require("child_process");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const { chromium } = require("playwright");
const mockGithub = require("./mock-github");

const ROOT = path.resolve(__dirname, "..");
const OUT = path.join(__dirname, ".out");
const SITE = path.join(OUT, "site");
const SHOTS = path.join(OUT, "screenshots");
const ADMIN = "http://127.0.0.1:8787";
const EMAIL_DIR = path.join(ROOT, "admin", ".wrangler", "tmp", "email");
const SUITES = ["publishing", "conflict", "theme", "about", "replace", "passwords"]; // passwords last: it changes the password

const children = [];

async function main() {
  const only = process.argv[2];
  const suites = only ? SUITES.filter((s) => s === only) : SUITES;
  if (!suites.length) throw new Error(`No suite called "${only}". Choose from: ${SUITES.join(", ")}`);

  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(SHOTS, { recursive: true });

  step("Building the test site");
  execFileSync(process.env.PYTHON || "python3", [
    path.join(ROOT, "build.py"), "--content", path.join(__dirname, "fixture", "content"), "--out", SITE,
  ], { stdio: "inherit" });

  step("Starting fake GitHub, site server and admin");
  const mock = await mockGithub.start({ port: 9911, fixtureDir: path.join(__dirname, "fixture") });
  const staticServer = await serveStatic(SITE, 9912);
  await startAdmin();

  const browser = await chromium.launch();
  const results = [];
  try {
    for (const name of suites) {
      step(`Suite: ${name}`);
      mock.reset();
      const ctx = {
        browser, admin: ADMIN, mock, assert, emails, buildFromMock,
        shot: (page, file) => page.screenshot({ path: path.join(SHOTS, `${name}-${file}.png`), fullPage: true }),
        uploads: path.join(__dirname, "fixture", "uploads"),
      };
      try {
        await require(`./suites/${name}`)(ctx);
        results.push([name, true]);
      } catch (err) {
        console.error(`  ✗ ${err.message}`);
        results.push([name, false]);
      }
    }
  } finally {
    await browser.close();
    await mock.close();
    staticServer.close();
  }

  step("Results");
  for (const [name, ok] of results) console.log(`  ${ok ? "✓" : "✗"} ${name}`);
  return results.every(([, ok]) => ok);
}

function step(text) { console.log(`\n== ${text}`); }

function assert(condition, message) {
  if (!condition) throw new Error(`FAILED: ${message}`);
  console.log(`  ✓ ${message}`);
}

// Password-reset emails that the local worker "sent" (wrangler writes them to files).
function emails() {
  if (!fs.existsSync(EMAIL_DIR)) return [];
  return fs.readdirSync(EMAIL_DIR).flatMap((d) => {
    const dir = path.join(EMAIL_DIR, d, "email");
    return fs.existsSync(dir) ? fs.readdirSync(dir).map((f) => path.join(dir, f)) : [];
  }).sort((a, b) => fs.statSync(a).mtimeMs - fs.statSync(b).mtimeMs);
}

// Build the public site from whatever the admin has published to the fake
// GitHub, the same way the real "Build and publish site" workflow would.
let builds = 0;
function buildFromMock(mock) {
  const dir = path.join(OUT, `build-${++builds}`);
  for (const name of mock.files()) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), mock.file(name));
  }
  execFileSync(process.env.PYTHON || "python3", [path.join(ROOT, "build.py"), "--content", path.join(dir, "content"),
    "--out", path.join(dir, "site")], { stdio: "ignore" });
  return path.join(dir, "site");
}

function serveStatic(dir, port) {
  const types = { ".html": "text/html", ".json": "application/json", ".jpg": "image/jpeg", ".css": "text/css", ".js": "text/javascript", ".svg": "image/svg+xml" };
  const server = http.createServer((req, res) => {
    const file = path.join(dir, decodeURIComponent(new URL(req.url, "http://x").pathname));
    if (!file.startsWith(dir) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { "Content-Type": types[path.extname(file)] || "application/octet-stream", "Access-Control-Allow-Origin": "*" });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve(server)));
}

async function startAdmin() {
  fs.rmSync(path.join(ROOT, "admin", ".wrangler"), { recursive: true, force: true });
  const persist = fs.mkdtempSync(path.join(os.tmpdir(), "admin-test-"));
  const proc = spawn("npx", ["--yes", "wrangler@4", "dev", "--env", "test", "--port", "8787", "--ip", "127.0.0.1",
    "--persist-to", persist, "--show-interactive-dev-session=false"], {
    cwd: path.join(ROOT, "admin"),
    env: { ...process.env, WRANGLER_SEND_METRICS: "false", CI: "true" },
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.push(proc);
  let output = "";
  proc.stdout.on("data", (d) => { output += d; });
  proc.stderr.on("data", (d) => { output += d; });
  for (let i = 0; i < 120; i++) {
    try {
      const res = await fetch(`${ADMIN}/api/config`);
      if (res.ok) return;
    } catch { /* not up yet */ }
    if (proc.exitCode !== null) break;
    await new Promise((r) => setTimeout(r, 1000));
  }
  console.error(output.slice(-3000));
  throw new Error("The admin (wrangler dev) didn't start.");
}

function cleanup() {
  for (const proc of children) {
    try { process.kill(-proc.pid, "SIGTERM"); } catch { /* already gone */ }
  }
}

process.on("SIGINT", () => { cleanup(); process.exit(130); });
main()
  .then((ok) => { cleanup(); process.exit(ok ? 0 : 1); })
  .catch((err) => { console.error(err); cleanup(); process.exit(1); });
