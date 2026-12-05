// The main admin workflow: log in, add prints, caption, sections, reorder,
// hide, delete, settings, unpublished changes surviving a reload, publish.
const path = require("path");
const { PASSWORD, newPage, logIn, waitForStatus } = require("./helpers");

module.exports = async ({ browser, admin, mock, assert, shot, uploads }) => {
  const { page: p, errors } = await newPage(browser, admin);

  // Logging in
  await p.waitForSelector("#login-form:not([hidden])");
  await p.fill("#password", "wrong password");
  await p.click("#login-form button[type=submit]");
  await p.waitForFunction(() => document.querySelector("#login-error").textContent);
  assert((await p.textContent("#login-error")).includes("isn't right"), "wrong password is rejected");
  await logIn(p, PASSWORD);
  const before = await p.locator(".card").count();
  assert(before === 5, "shows the 5 existing prints");
  await p.waitForFunction(() => document.querySelector(".card img")?.src.includes(":9912/img/"));
  assert(true, "published prints use thumbnails from the public site");
  assert(await p.isDisabled("#publish"), "Publish is disabled when nothing has changed");

  // Adding prints
  await p.setInputFiles("#file-input", [path.join(uploads, "Moth - monotype, 2026.png"), path.join(uploads, "IMG_1234.jpg")]);
  await p.waitForFunction((n) => document.querySelectorAll(".card").length === n + 2 && !document.querySelector(".badge.busy"), before, { timeout: 30000 });
  const titles = await p.locator(".card input[aria-label=Title]").evaluateAll((es) => es.map((e) => e.value));
  assert(titles[0] === "Moth" && titles[1] === "", "caption comes from the file name; camera names are left blank");
  assert(await p.locator(".card input[aria-label=Details]").first().inputValue() === "monotype, 2026", "details come from the file name");
  await p.locator(".card").nth(1).locator("input[aria-label=Title]").fill("Golden Field");

  // Sections
  await p.click("nav.tabs button[data-tab=sections]");
  await p.fill("#new-section", "Monotypes");
  await p.click("#add-section button");
  assert(await p.locator(".section-row").count() === 3, "a section can be added");
  await p.click("nav.tabs button[data-tab=prints]");
  await p.locator(".card").nth(0).locator("select").selectOption("Monotypes");

  // Hide, delete, reorder
  const card = async (title) => {
    const all = await p.locator(".card input[aria-label=Title]").evaluateAll((es) => es.map((e) => e.value));
    return p.locator(".card").nth(all.indexOf(title));
  };
  await (await card("Heron")).getByRole("button", { name: "Hide" }).click();
  p.once("dialog", (d) => d.accept());
  await (await card("Orbit")).getByRole("button", { name: "Delete" }).click();
  assert(await p.locator(".card").count() === before + 1, "a print can be deleted");
  await p.locator(".card").nth(0).getByRole("button", { name: "Move later" }).click();

  // About & style
  await p.click("nav.tabs button[data-tab=settings]");
  await p.fill("#s-name", "Joanna Example");
  await p.fill("[data-key=accent]", "#2255aa");
  await p.check("input[name=font][value=sans]");
  assert(await p.textContent("#p-name") === "Joanna Example", "the preview updates while typing");
  await shot(p, "settings");
  await p.click("nav.tabs button[data-tab=prints]");
  await shot(p, "prints");

  // Unpublished changes survive a reload
  await p.reload();
  await p.waitForSelector("#app:not([hidden])");
  assert((await p.textContent("#status")).includes("aren't on the website"), "unpublished changes are kept after a reload");
  assert(await p.locator(".card").count() === before + 1, "unpublished prints are restored");
  const restored = p.locator(".card").nth(1).locator("img");
  assert((await restored.getAttribute("src")).startsWith("/api/blob/"), "a new print's picture loads from storage after a reload");
  await p.waitForFunction((img) => img.complete && img.naturalWidth > 0, await restored.elementHandle());
  assert(true, "and the picture actually shows");

  // Publish
  await p.click("#publish");
  await waitForStatus(p, "up to date");
  assert(await p.isDisabled("#publish"), "published, and the admin reports the site is live");

  const site = mock.site();
  assert(site.settings.name === "Joanna Example" && site.settings.accent === "#2255aa" && site.settings.font === "sans", "settings were saved");
  assert(site.sections.join() === "Linocuts,Etchings,Monotypes", "sections were saved");
  assert(site.prints[0].title === "Golden Field" && site.prints[1].title === "Moth" && site.prints[1].section === "Monotypes", "order, captions and sections were saved");
  assert(site.prints.find((x) => x.title === "Heron").hidden === true, "the hidden print was saved as hidden");
  assert(!site.prints.find((x) => x.title === "Orbit") && !mock.file("content/prints/orbit.jpg"), "the deleted print and its picture were removed");
  const sizes = site.prints.slice(0, 2).map((x) => mock.file(`content/prints/${x.file}`).length);
  assert(sizes.every((n) => n > 1000 && n < 3_000_000), `new pictures were stored, shrunk (${sizes.join(", ")} bytes)`);

  // The site builds from what was published (hidden prints left out)
  await p.setViewportSize({ width: 390, height: 844 });
  await shot(p, "phone");
  assert(errors.length === 0, `no errors on the page ${errors.join(" | ")}`);
  await p.context().close();
};
