// Two devices editing at once: the second is told, keeps its changes, and can
// publish after reloading.
const { newPage, logIn, waitForStatus } = require("./helpers");

module.exports = async ({ browser, admin, assert }) => {
  const { page: a } = await newPage(browser, admin);
  const { page: b } = await newPage(browser, admin);
  await logIn(a);
  await logIn(b);

  await b.locator(".card input[aria-label=Title]").first().fill("Edited on B");
  await a.click("nav.tabs button[data-tab=settings]");
  await a.fill("#s-tagline", "From A");
  await a.click("#publish");
  await waitForStatus(a, "up to date");

  await b.click("#publish");
  await waitForStatus(b, "changed somewhere else");
  assert(true, "the second device is told the site changed elsewhere");
  await b.reload();
  await b.waitForSelector("#app:not([hidden])");
  assert(await b.locator(".card input[aria-label=Title]").first().inputValue() === "Edited on B", "it keeps its own edit after reloading");
  assert((await b.textContent("#status")).includes("another device"), "and is warned about the other change");
  await b.click("#publish");
  await waitForStatus(b, "up to date");
  assert(true, "it can then publish");
  await a.context().close();
  await b.context().close();
};
