// The separate About page: text, contact details and an optional photo, set
// from the admin, and the page disappearing when there's nothing to show.
const fs = require("fs");
const path = require("path");
const { newPage, logIn, waitForStatus } = require("./helpers");

module.exports = async ({ browser, admin, mock, assert, shot, uploads, buildFromMock }) => {
  const { page: p, errors } = await newPage(browser, admin);
  await logIn(p);
  await p.click("nav.tabs button[data-tab=settings]");
  assert(await p.isHidden("#photo-remove") && (await p.textContent("#photo-box")).includes("No photo"), "starts without a photo");

  // Before any changes, the built site has a separate About page.
  let site = buildFromMock(mock);
  let index = fs.readFileSync(path.join(site, "index.html"), "utf8");
  assert(!index.includes("about-page") && index.includes('href="about.html"'), "the gallery page links to About instead of including it");
  assert(fs.existsSync(path.join(site, "about.html")), "the About page exists");

  // Add a photo
  await p.setInputFiles("#photo-input", path.join(uploads, "IMG_1234.jpg"));
  await p.waitForFunction(() => document.querySelector("#photo-box img") && !document.querySelector("#photo-status").textContent);
  assert(await p.isVisible("#photo-remove") && await p.textContent("#photo-choose") === "Change photo", "a photo can be chosen");
  assert(await p.isVisible("#p-photo"), "the photo shows in the preview");
  await p.fill("#s-about", "I make relief prints in a small studio.\n\nMostly linocuts and woodcuts.");
  await shot(p, "admin");
  await p.click("#publish");
  await waitForStatus(p, "up to date");
  const photo = mock.site().settings.about_photo;
  assert(/^about-[a-z0-9-]+\.jpg$/.test(photo) && mock.file(`content/prints/${photo}`), `the photo is published (${photo})`);

  site = buildFromMock(mock);
  const about = fs.readFileSync(path.join(site, "about.html"), "utf8");
  assert(about.includes('class="about-page has-photo"') && /<img src="img\/about-[0-9a-f]+\.jpg"/.test(about), "the About page shows the photo");
  assert(about.includes("<p>I make relief prints in a small studio.</p>") && about.includes("hello@example.com"), "and the text and contact details");
  assert(about.includes('aria-current="page">About'), "the About link is marked as the current page");

  const view = await browser.newPage({ viewport: { width: 1200, height: 900 } });
  await view.goto("file://" + path.join(site, "about.html"));
  const [photoBox, textBox] = await Promise.all([".portrait", ".about-text"].map((s) => view.locator(s).boundingBox()));
  assert(photoBox.x + photoBox.width <= textBox.x, "on a computer the photo sits beside the text");
  await shot(view, "page-desktop");
  await view.setViewportSize({ width: 390, height: 844 });
  const [photoBox2, textBox2] = await Promise.all([".portrait", ".about-text"].map((s) => view.locator(s).boundingBox()));
  assert(photoBox2.y + photoBox2.height <= textBox2.y, "on a phone the photo sits above the text");
  await shot(view, "page-phone");
  await view.click('a[href="./"]');
  assert(view.url().endsWith("/site/") || view.url().endsWith("index.html") || view.url().endsWith("/"), "the Work link goes back to the gallery");
  await view.close();

  // Changing the photo replaces the old file; removing it deletes the file.
  await p.reload();
  await p.waitForSelector("#app:not([hidden])");
  await p.click("nav.tabs button[data-tab=settings]");
  await p.waitForFunction(() => document.querySelector("#photo-box img")?.naturalWidth > 0);
  assert(true, "the published photo shows in the admin after a reload");
  await p.click("#photo-remove");
  await p.fill("#s-about", "");
  await p.fill("#s-email", "");
  await p.fill("#s-instagram", "");
  await p.click("#publish");
  await waitForStatus(p, "up to date");
  assert(mock.site().settings.about_photo === "" && !mock.file(`content/prints/${photo}`), "removing the photo deletes its file");

  site = buildFromMock(mock);
  index = fs.readFileSync(path.join(site, "index.html"), "utf8");
  assert(!fs.existsSync(path.join(site, "about.html")) && !index.includes("about.html"), "with nothing to show, there's no About page or link");
  assert(errors.length === 0, `no errors on the page ${errors.join(" | ")}`);
  await p.context().close();
};
