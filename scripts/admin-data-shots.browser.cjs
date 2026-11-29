/**
 * Admin-data screenshots: landing counts, tehsil dropdown states (Dausa has
 * both pending and historic tehsils), and the map boundary layers + legend.
 *   SESSION_SECRET=<.env.local value> node scripts/admin-data-shots.browser.cjs
 */
const { chromium } = require("playwright-core");
const fs = require("node:fs");
const path = require("node:path");
const { SignJWT } = require("jose");

const BASE = process.env.BASE_URL || "http://localhost:3000";
const OUT = process.env.SHOT_OUT || path.join("artifacts", "admin-data");
const SECRET = process.env.SESSION_SECRET;

(async () => {
  if (!SECRET) {
    console.error("SESSION_SECRET is required.");
    process.exit(2);
  }
  fs.mkdirSync(OUT, { recursive: true });
  const token = await new SignJWT({ role: "sso", sub: "admin-shots", name: "Shots" })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("1h")
    .sign(new TextEncoder().encode(SECRET));
  const browser = await chromium.launch({ headless: true, channel: "chrome" });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.addCookies([{ name: "rse_session", value: token, url: BASE }]);
  const page = await context.newPage();

  // 1) Landing page — computed facts (41 districts, 313/424 tehsils).
  await page.goto(`${BASE}/login`, { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.waitForTimeout(2500);
  await page.screenshot({ path: path.join(OUT, "landing.png") });
  console.log("shot landing.png");

  // 2) Filters panel with Dausa (pending + historic tehsils).
  await page.goto(BASE, { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.waitForSelector("canvas", { timeout: 30000 });
  await page.waitForTimeout(2500);
  await page.selectOption("#filter-district", { label: "Dausa" });
  await page.waitForTimeout(1200);
  const tehsilInfo = await page.evaluate(() => {
    const select = document.querySelector("#filter-tehsil");
    if (!select) return null;
    const options = [...select.querySelectorAll("option")].map((o) => ({
      value: o.value,
      text: o.textContent,
      disabled: o.disabled,
    }));
    return { options, title: select.getAttribute("title") };
  });
  console.log("tehsil options:", JSON.stringify(tehsilInfo).slice(0, 600));
  // Pick a historic tehsil so its badge shows.
  const historic = tehsilInfo?.options.find((o) => !o.disabled && o.value && /Census 2011/.test(o.text));
  if (historic) {
    await page.selectOption("#filter-tehsil", historic.value);
    await page.waitForTimeout(800);
  }
  await page.screenshot({ path: path.join(OUT, "tehsil-dropdown.png") });
  console.log("shot tehsil-dropdown.png", historic ? `(selected ${historic.text})` : "(no historic)");

  // 3) Map with district + tehsil boundary layers and the legend.
  const layers = await page.$$('button[aria-label*="Layers"], button:has-text("Layers")');
  for (const button of layers) {
    try {
      await button.click({ timeout: 1500 });
      break;
    } catch {
      /* try next */
    }
  }
  await page.waitForTimeout(800);
  // Toggle the tehsil boundary layer on.
  const tehsilToggle = await page.$('input[type="checkbox"][name*="tehsil" i], button[aria-label*="Tehsil" i], button[aria-label*="tehsil" i]');
  if (tehsilToggle) {
    await tehsilToggle.click().catch(() => null);
    await page.waitForTimeout(1200);
  }
  await page.screenshot({ path: path.join(OUT, "map-layers.png") });
  console.log("shot map-layers.png");

  await browser.close();
})().catch((error) => {
  console.error("SHOTS CRASH:", error.message);
  process.exit(2);
});
