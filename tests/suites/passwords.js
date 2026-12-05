// Show/hide, forgotten-password email, reset link, change password, and the
// server's security checks. Runs last because it changes the password.
const fs = require("fs");
const { PASSWORD, newPage, logIn, apiLogin } = require("./helpers");

module.exports = async ({ browser, admin, assert, emails, shot }) => {
  const { page: p, errors } = await newPage(browser, admin);

  // Security checks on the server
  const post = (path, body, headers = {}) => fetch(`${admin}/api/${path}`, {
    method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body),
  });
  assert((await post("login", { password: PASSWORD })).status === 403, "requests without the page's header are refused");
  assert((await fetch(`${admin}/api/state`)).status === 401, "content can't be read without logging in");
  assert((await fetch(`${admin}/api/state`, { headers: { Cookie: "admin_session=9999999999.forged" } })).status === 401, "a forged login cookie is refused");
  const login = await post("login", { password: PASSWORD }, { "X-Requested-With": "admin" });
  const cookie = login.headers.get("set-cookie").split(";")[0];
  assert(/HttpOnly/.test(login.headers.get("set-cookie")) && /SameSite=Strict/.test(login.headers.get("set-cookie")), "the login cookie is HttpOnly and SameSite=Strict");
  const authed = { "X-Requested-With": "admin", Cookie: cookie };
  const state = await (await fetch(`${admin}/api/state`, { headers: { Cookie: cookie } })).json();
  const bad = await post("publish", { base: state.head, site: { prints: [{ id: "x", file: "../../build.py" }] } }, authed);
  assert(bad.status === 400, "file names outside the prints folder are refused");
  const stale = await post("publish", { base: "b".repeat(40), site: state.site }, authed);
  assert(stale.status === 409, "publishing over someone else's newer changes is refused");

  // Show / hide
  await p.waitForSelector("#login-form:not([hidden])");
  await p.fill("#password", "secret words");
  await p.click("#login-form .pw-toggle");
  assert(await p.getAttribute("#password", "type") === "text" && await p.textContent("#login-form .pw-toggle") === "Hide", "Show reveals the password");
  await p.click("#login-form .pw-toggle");
  assert(await p.getAttribute("#password", "type") === "password", "Hide masks it again");

  // A second device, to check it gets logged out by a reset
  const { page: other } = await newPage(browser, admin);
  await logIn(other);

  // Forgotten password
  await p.waitForSelector("#forgot-row button");
  await p.click("#forgot-row button");
  const before = emails().length;
  await p.click("#forgot-form button[type=submit]");
  await p.waitForFunction(() => document.querySelector("#forgot-note").textContent);
  await p.waitForTimeout(500);
  const sent = emails();
  assert(sent.length === before + 2, "the reset email goes to both saved addresses");
  await p.click("#forgot-form button[type=submit]");
  await p.waitForTimeout(800);
  assert(emails().length === sent.length, "asking again straight away sends no more emails");

  const link = fs.readFileSync(sent[sent.length - 1], "utf8").match(/http:\S+#reset=[\w-]+/)[0];
  await p.goto(link);
  await p.waitForSelector("#reset-form:not([hidden])");
  assert(true, "the emailed link opens the new-password form");
  await p.fill("#reset-new", "new password one");
  await p.fill("#reset-confirm", "new password two");
  await p.click("#reset-form button[type=submit]");
  assert((await p.textContent("#reset-error")).includes("don't match"), "mismatched passwords are caught");
  await p.fill("#reset-confirm", "new password one");
  await shot(p, "reset");
  await p.click("#reset-form button[type=submit]");
  await p.waitForSelector("#app:not([hidden])");
  assert(!p.url().includes("reset="), "she's logged straight in, and the link is cleared from the address bar");
  assert(await apiLogin(admin, PASSWORD) === 401, "the old password no longer works");
  assert(await apiLogin(admin, "new password one") === 200, "the new password works");

  const again = await p.context().newPage();
  await again.goto(link);
  await again.waitForSelector("#reset-form:not([hidden])");
  await again.fill("#reset-new", "another password");
  await again.fill("#reset-confirm", "another password");
  await again.click("#reset-form button[type=submit]");
  await again.waitForFunction(() => document.querySelector("#reset-error").textContent);
  assert((await again.textContent("#reset-error")).includes("expired or was already used"), "a reset link only works once");
  await again.close();

  await other.reload();
  await other.waitForSelector("#login-form:not([hidden])");
  assert(true, "other devices are logged out after a reset");

  // Change password from inside the admin
  await p.click("#change-pw");
  await p.fill("#pw-current", "wrong one");
  await p.fill("#pw-new", "brand new words");
  await p.fill("#pw-confirm", "brand new words");
  await p.click("#pw-form button[type=submit]");
  await p.waitForFunction(() => document.querySelector("#pw-error").textContent);
  assert((await p.textContent("#pw-error")).includes("current password isn't right") && await p.isVisible("#app"),
    "a wrong current password shows an error without logging her out");
  await p.fill("#pw-current", "new password one");
  await p.fill("#pw-new", "short");
  await p.fill("#pw-confirm", "short");
  await p.click("#pw-form button[type=submit]");
  assert(await p.isVisible("#pw-dialog"), "a too-short password is refused");
  await p.fill("#pw-new", "brand new words");
  await p.fill("#pw-confirm", "brand new words");
  await shot(p, "change-password");
  await p.click("#pw-form button[type=submit]");
  await p.waitForFunction(() => document.querySelector("#status").textContent.includes("Password changed"));
  await p.reload();
  await p.waitForSelector("#app:not([hidden])");
  assert(true, "this device stays logged in after changing the password");
  assert(await apiLogin(admin, "brand new words") === 200, "the changed password works");
  assert(errors.length === 0, `no errors on the page ${errors.join(" | ")}`);
  await p.context().close();
  await other.context().close();
};
