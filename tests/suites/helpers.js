// Shared bits for the test suites. (Not a suite itself.)
const PASSWORD = "test password 123"; // matches admin/.dev.vars.test

async function newPage(browser, admin, options = {}) {
  const context = await browser.newContext({ viewport: { width: 1300, height: 900 }, ...options });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(admin);
  return { page, errors };
}

async function logIn(page, password = PASSWORD) {
  await page.waitForSelector("#login-form:not([hidden])");
  await page.fill("#password", password);
  await page.click("#login-form button[type=submit]");
  await page.waitForSelector("#app:not([hidden])");
}

function waitForStatus(page, text, timeout = 40000) {
  return page.waitForFunction((t) => document.querySelector("#status").textContent.includes(t), text, { timeout });
}

async function apiLogin(admin, password) {
  const res = await fetch(`${admin}/api/login`, {
    method: "POST",
    headers: { "X-Requested-With": "admin", "Content-Type": "application/json" },
    body: JSON.stringify({ password }),
  });
  return res.status;
}

module.exports = { PASSWORD, newPage, logIn, waitForStatus, apiLogin };
