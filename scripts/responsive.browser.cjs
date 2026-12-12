const { chromium } = require("playwright-core");
const fs = require("node:fs");
const path = require("node:path");
const { SignJWT } = require("jose");

const BASE = process.env.BASE_URL || "http://localhost:3001";
const OUT = "docs/screenshots/mobile";

(async () => {
  const env = Object.fromEntries(
    fs.readFileSync(".env.local", "utf8").split(/\r?\n/).filter((l) => l.includes("=") && !l.trim().startsWith("#"))
      .map((l) => [l.split("=")[0].trim(), l.slice(l.indexOf("=") + 1).trim().replace(/^"|"$/g, "")]),
  );
  const token = await new SignJWT({ role: "sso", name: "Responsive Test" })
    .setProtectedHeader({ alg: "HS256" }).setSubject("responsive-test").setIssuedAt().setExpirationTime("2h")
    .sign(new TextEncoder().encode(env.SESSION_SECRET));
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({ headless: true, channel: "chrome" });
  const sizes = [
    [320, 568], [360, 640], [390, 844], [412, 915], [430, 932],
    [768, 1024], [820, 1180], [1024, 768], [1280, 720], [1440, 900], [667, 375], [844, 390],
  ];
  let failures = 0;
  for (const [width, height] of sizes) {
    const ctx = await browser.newContext({
      viewport: { width, height },
      storageState: { cookies: [{ name: "rse_session", value: token, domain: "localhost", path: "/", httpOnly: true, sameSite: "Lax" }] },
    });
    const page = await ctx.newPage();
    await page.goto(`${BASE}/?panel=monitoring`, { waitUntil: "load", timeout: 60000 });
    await page.waitForTimeout(3500);
    const got = page.locator('button:has-text("Got it")').first();
    if (await got.count()) await got.click();
    else await page.keyboard.press("Escape");
    await page.waitForTimeout(500);
    const overflow = await page.evaluate(() => Math.max(document.documentElement.scrollWidth - window.innerWidth, document.body.scrollWidth - window.innerWidth));
    const docScroll = await page.evaluate(() => document.scrollingElement ? document.scrollingElement.scrollTop : 0);
    if (docScroll > 0) {
      console.log("DOCUMENT SCROLL", width, height, docScroll);
      failures++;
    }
    if (overflow > 1) {
      console.log("OVERFLOW", width, height, overflow);
      failures++;
    }
    if (width <= 430 || (height <= 390 && width > 600)) {
      await page.screenshot({ path: path.join(OUT, `monitoring-${width}x${height}.png`) });
    }
    await ctx.close();
  }
  const ctx = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    storageState: { cookies: [{ name: "rse_session", value: token, domain: "localhost", path: "/", httpOnly: true, sameSite: "Lax" }] },
  });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/monitoring`, { waitUntil: "load", timeout: 60000 });
  await page.waitForTimeout(1500);
  const url = page.url();
  if (!url.includes("panel=monitoring")) {
    console.log("REDIRECT FAILED", url);
    failures++;
  } else console.log("redirect ok", url);
  await page.screenshot({ path: path.join(OUT, "monitoring-desktop.png") });
  await ctx.close();
  await browser.close();
  console.log(failures ? `FAILED ${failures}` : "RESPONSIVE OK");
  process.exit(failures ? 1 : 0);
})().catch((error) => { console.error(error); process.exit(1); });
