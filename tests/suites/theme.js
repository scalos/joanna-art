// Admin dark mode, and the website's light/dark theme settings.
const { newPage, logIn, waitForStatus } = require("./helpers");

module.exports = async ({ browser, admin, mock, assert, shot }) => {
  const { page: p, errors } = await newPage(browser, admin, { colorScheme: "dark" });
  const bg = () => p.evaluate(() => getComputedStyle(document.body).backgroundColor);

  await p.waitForSelector("#login-form:not([hidden])");
  assert(await bg() === "rgb(22, 21, 20)", "the admin follows a dark device automatically");
  await shot(p, "dark-login");
  await logIn(p);
  assert((await p.textContent("#admin-theme")).includes("Auto"), "the theme button starts on Auto");
  await p.click("#admin-theme");
  assert((await p.textContent("#admin-theme")).includes("Light") && await bg() === "rgb(247, 244, 238)", "it can be switched to Light on a dark device");
  await p.reload();
  await p.waitForSelector("#app:not([hidden])");
  assert((await p.textContent("#admin-theme")).includes("Light"), "the choice is remembered");
  await p.click("#admin-theme");
  assert(await bg() === "rgb(22, 21, 20)", "and switched to Dark");
  await shot(p, "dark-prints");

  await p.click("nav.tabs button[data-tab=settings]");
  assert(await p.isChecked("input[name=theme][value=light]") && await p.isHidden("#dark-colours"), "a site without a theme setting starts on Light");
  assert(await p.isDisabled("#publish"), "filling in theme defaults doesn't count as a change");
  await p.check("input[name=theme][value=auto]");
  assert(await p.isVisible("#dark-colours") && await p.isVisible("#light-colours") && await p.isVisible("#preview-switch"),
    "'Match the visitor's device' shows both colour sets and a preview switch");
  const previewBg = () => p.evaluate(() => getComputedStyle(document.querySelector("#preview")).backgroundColor);
  assert(await previewBg() === "rgb(22, 21, 20)", "the preview shows the dark colours");
  await p.fill("[data-key=dark_background]", "#102030");
  assert(await previewBg() === "rgb(16, 32, 48)", "editing a dark colour updates the preview");
  await p.click("#preview-switch [data-preview=light]");
  assert(await previewBg() !== "rgb(16, 32, 48)", "the switch shows the light colours");
  await p.click("#suggest-dark");
  assert(await p.inputValue("[data-key=dark_background]") === "#161514", "suggested dark colours fill in");
  await shot(p, "dark-settings");
  await p.check("input[name=theme][value=dark]");
  assert(await p.isHidden("#light-colours") && await p.isHidden("#preview-switch"), "Dark hides the light colours");
  await p.check("input[name=theme][value=auto]");
  await p.click("#publish");
  await waitForStatus(p, "up to date");
  const s = mock.site().settings;
  assert(s.theme === "auto" && s.dark_background === "#161514" && s.dark_text && s.dark_accent, "theme settings are published");
  assert(errors.length === 0, `no errors on the page ${errors.join(" | ")}`);
  await p.context().close();
};
