// A small in-memory stand-in for the parts of the GitHub API the admin worker
// uses, so tests can publish without touching the real repository.
const http = require("http");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const sha1 = (buf) => crypto.createHash("sha1").update(buf).digest("hex");

function start({ port, fixtureDir, token = "test-token", repo = "scalos/joanna-art" }) {
  let files, blobs, head, trees, commits, log;

  function reset() {
    files = {};
    const content = path.join(fixtureDir, "content");
    files["content/site.json"] = fs.readFileSync(path.join(content, "site.json"));
    for (const name of fs.readdirSync(path.join(content, "prints"))) {
      files[`content/prints/${name}`] = fs.readFileSync(path.join(content, "prints", name));
    }
    blobs = {};
    for (const b of Object.values(files)) blobs[sha1(b)] = b;
    head = "a".repeat(40);
    trees = {};
    commits = {};
    log = [];
  }
  reset();

  const server = http.createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const url = new URL(req.url, "http://x");
    const p = url.pathname.replace(`/repos/${repo}`, "");
    log.push(`${req.method} ${p}`);
    const send = (code, obj, raw) => {
      res.writeHead(code, { "Content-Type": raw ? "application/octet-stream" : "application/json" });
      res.end(raw || JSON.stringify(obj));
    };
    if (req.headers.authorization !== `Bearer ${token}`) return send(401, { message: "Bad credentials" });

    let m;
    if (p === "/git/ref/heads/main") return send(200, { object: { sha: head } });
    if (p === "/contents/content/site.json") return send(200, null, files["content/site.json"]);
    if (p === "/contents/content/prints") {
      return send(200, Object.keys(files).filter((f) => f.startsWith("content/prints/"))
        .map((f) => ({ type: "file", name: f.split("/").pop(), sha: sha1(files[f]) })));
    }
    if (p === "/git/blobs" && req.method === "POST") {
      const b = Buffer.from(JSON.parse(body).content, "base64");
      blobs[sha1(b)] = b;
      return send(201, { sha: sha1(b) });
    }
    if ((m = p.match(/^\/git\/blobs\/(\w+)$/))) return blobs[m[1]] ? send(200, null, blobs[m[1]]) : send(404, {});
    if ((m = p.match(/^\/git\/commits\/(\w+)$/))) return send(200, { tree: { sha: `tree-${m[1]}` } });
    if (p === "/git/trees" && req.method === "POST") {
      const id = crypto.randomBytes(20).toString("hex");
      trees[id] = JSON.parse(body);
      return send(201, { sha: id });
    }
    if (p === "/git/commits" && req.method === "POST") {
      const id = crypto.randomBytes(20).toString("hex");
      commits[id] = JSON.parse(body);
      return send(201, { sha: id });
    }
    if (p === "/git/refs/heads/main" && req.method === "PATCH") {
      const { sha } = JSON.parse(body);
      const commit = commits[sha];
      if (!commit || commit.parents[0] !== head) return send(422, { message: "Update is not a fast forward" });
      for (const e of trees[commit.tree].tree) {
        if (e.sha === null) delete files[e.path];
        else if (e.content !== undefined) files[e.path] = Buffer.from(e.content);
        else files[e.path] = blobs[e.sha];
      }
      head = sha;
      return send(200, {});
    }
    if (p === "/actions/runs") {
      return send(200, { workflow_runs: [{ path: ".github/workflows/site.yml", status: "completed", conclusion: "success", html_url: "#" }] });
    }
    send(404, { message: `mock: no handler for ${req.method} ${p}` });
  });

  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve({
    reset,
    head: () => head,
    file: (name) => files[name],
    files: () => Object.keys(files),
    site: () => JSON.parse(files["content/site.json"].toString()),
    log: () => log,
    close: () => new Promise((r) => server.close(r)),
  })));
}

module.exports = { start };
