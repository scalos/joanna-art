// Swapping in a different photo for a print that's already on the website:
// the title, details, section and place stay; the old picture is removed on
// publish; Undo brings the old one back before publishing.
const fs = require("fs");
const path = require("path");
const { newPage, logIn, waitForStatus } = require("./helpers");

module.exports = async ({ browser, admin, mock, assert, shot, uploads, buildFromMock }) => {
  const { page: p, errors } = await newPage(browser, admin);
  await logIn(p);
  const before = mock.site();
  const target = before.prints[1];
  const card = p.locator(".card").nth(1);
  const img = () => card.locator(".pic img").getAttribute("src");
  await p.waitForFunction(() => document.querySelectorAll(".card img")[1]?.src.includes(":9912/img/"));
  const oldSrc = await img();
  const replaceWith = async (file) => {
    const was = await img();
    await card.getByRole("button", { name: "Replace photo" }).click();
    await p.locator("#replace-input").setInputFiles(path.join(uploads, file));
    await p.waitForFunction((was) => {
      const src = document.querySelectorAll(".card")[1].querySelector(".pic img").getAttribute("src");
      return src !== was && !document.querySelector(".badge.busy");
    }, was, { timeout: 30000 });
  };

  // Undo before publishing
  await replaceWith("IMG_1234.jpg");
  assert((await card.locator(".badge").textContent()) === "New photo", "the card is marked as having a new photo");
  assert((await img()) !== oldSrc && await p.locator(".card").count() === before.prints.length, "the new picture shows in place, no print is added");
  assert(await p.isEnabled("#publish"), "it counts as a change to publish");
  await shot(p, "replaced");
  await card.getByRole("button", { name: "Undo" }).click();
  assert((await img()) === oldSrc && await p.isDisabled("#publish"), "Undo goes back to the published photo, with nothing left to publish");
  assert(await card.getByRole("button", { name: "Undo" }).count() === 0, "and the Undo button goes away");

  // Replace twice (only the last one counts), survive a reload, then publish
  await replaceWith("Moth - monotype, 2026.png");
  await replaceWith("IMG_1234.jpg");
  const title = await card.locator("input[aria-label=Title]").inputValue();
  assert(title === target.title, "the title isn't changed by the new file's name");
  await p.reload();
  await p.waitForSelector("#app:not([hidden])");
  assert((await p.locator(".card").nth(1).locator(".badge").textContent()) === "New photo", "the replacement is kept after a reload");
  await p.click("#publish");
  await waitForStatus(p, "up to date");

  const after = mock.site();
  const print = after.prints[1];
  assert(print.id === target.id && print.title === target.title && print.details === target.details && print.section === target.section,
    "same print: id, title, details and section unchanged");
  assert(print.file !== target.file && mock.file(`content/prints/${print.file}`), `the new photo is stored (${print.file})`);
  assert(!mock.file(`content/prints/${target.file}`), "the old photo is removed");
  assert(JSON.stringify(after.prints.map((x) => x.id)) === JSON.stringify(before.prints.map((x) => x.id)), "the order is unchanged");

  const site = buildFromMock(mock);
  const prints = JSON.parse(fs.readFileSync(path.join(site, "prints.json"), "utf8"));
  assert(prints[target.id] && fs.existsSync(path.join(site, prints[target.id])), "the website shows the new photo for that print");
  assert(errors.length === 0, `no errors on the page ${errors.join(" | ")}`);
  await p.context().close();
};
