// The README screenshots, from the built panel on the fake Deco. vp run screenshots
// (after vp build && vp run build:server; CHROME_PATH overrides the Chromium that
// playwright-core expects). Writes docs/images/*.png.
//
// These go in a public README: the API replies are rewritten on the way to the browser
// so the fixtures' placeholder names read like a home's, and so nothing that depends on
// the computer running this shows.
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Browser, type BrowserContextOptions, type Page } from "playwright-core";
import { ROOT, sleep, startPanel } from "./perf/lib.ts";

const OUT = join(ROOT, "docs", "images");
const executablePath =
  process.env.CHROME_PATH ??
  [chromium.executablePath(), "/usr/bin/google-chrome"].find((p) => existsSync(p));

// Invented names, fitted to each fixture client's type. The fixtures stay as they are.
const NAMES: Record<string, string> = {
  "Device-2": "Old Phone",
  "Device-3": "Guest Phone",
  "Device-4": "Pixel Phone", // online
  "Device-5": "Kitchen Speaker", // online, smart device
  "Device-6": "Family Phone", // online
  "Device-7": "Travel Phone",
  "Device-8": "Work Laptop",
  "Device-9": "Work Phone", // online
  "Device-10": "Hallway Plug",
  "Device-11": "Spare Phone",
  "Device-12": "Living Room TV",
  "Device-13": "Kids Phone",
  "Device-14": "Study PC",
  "Device-15": "Backup Phone",
  "Device-16": "Visitor Phone",
  "Device-17": "Kitchen Phone",
  "Device-18": "Unknown Phone",
  "Deco-Main": "Home",
  "Deco-Guest": "Home Guest",
  "Deco-IoT": "Home IoT",
};
// Whole names only: Device-1 is not matched inside Device-12.
const NAME = /(?<![\w-])(?:Device-\d+|Deco-(?:Main|Guest|IoT))(?![\w-])/g;

// Refusals that come from where this script runs (is this computer on the fake LAN's
// subnet?), which would make the client detail differ from machine to machine.
const HOST_REASON = /this panel|Deco Panel|this browser/;

function rewrite(body: string): string {
  const text = body.replace(NAME, (name) => NAMES[name] ?? name);
  return JSON.stringify(
    JSON.parse(text, (key, value) => {
      if (key === "blockRefusal") return null;
      if (value?.ok === false && HOST_REASON.test(value.reason)) return { ok: true, reason: null };
      return value;
    }),
  );
}

const desktop: BrowserContextOptions = { viewport: { width: 1440, height: 900 } };
const phone: BrowserContextOptions = {
  viewport: { width: 412, height: 915 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
};

// Content in place: nothing loading, fonts in, no toast over it.
async function settle(page: Page): Promise<void> {
  await page.waitForLoadState("networkidle");
  await page.waitForFunction(
    () =>
      !document.querySelector(
        'main [aria-busy="true"], main [data-slot="skeleton"], [data-sonner-toast]',
      ),
  );
  await page.evaluate(() => document.fonts.ready);
  await sleep(1000);
}

// Writes on for the fake only, so no screen is covered in "writes are off" notes.
// Nothing is ever submitted. The port differs from the perf scripts'.
const panel = await startPanel(47798, {
  DECO_WRITES: "wifi,clients,reservations",
});
let browser: Browser | undefined;
try {
  browser = await chromium.launch({ executablePath });
  mkdirSync(OUT, { recursive: true });
  const [name, value] = panel.cookie.split("=") as [string, string];

  // The first read opens the Deco session, and the panel is read-only until it has seen
  // the firmware: wait for that, or the first screen shows the read-only banner.
  const get = (path: string) => fetch(panel.base + path, { headers: { cookie: panel.cookie } });
  await get("/api/overview/nodes");
  for (let i = 0; ; i++) {
    const status = (await (await get("/api/status")).json()) as { deco: { readOnly: boolean } };
    if (!status.deco.readOnly) break;
    if (i > 50) throw new Error("the fake Deco's firmware was never verified");
    await sleep(200);
  }

  async function shoot(
    device: BrowserContextOptions,
    colorScheme: "light" | "dark",
    run: (page: Page, shot: (file: string) => Promise<void>) => Promise<void>,
  ) {
    // A fresh profile's theme is "System", so the colour scheme picks it.
    const context = await browser!.newContext({
      ...device,
      colorScheme,
      reducedMotion: "reduce",
    });
    await context.addCookies([{ name, value, url: panel.base }]);
    await context.route("**/api/**", async (route) => {
      const response = await route.fetch();
      if (!response.headers()["content-type"]?.startsWith("application/json")) {
        return route.fulfill({ response });
      }
      return route.fulfill({ response, body: rewrite(await response.text()) });
    });
    const page = await context.newPage();
    page.setDefaultTimeout(20_000);
    await run(page, async (file) => {
      await settle(page);
      await page.screenshot({ path: join(OUT, `${file}.png`) });
      console.log(`saved docs/images/${file}.png`);
    });
    await context.unrouteAll({ behavior: "ignoreErrors" });
    await context.close();
  }

  const open = async (page: Page, path: string, ready: string) => {
    await page.goto(panel.base + path);
    await page.locator(ready).first().waitFor();
  };
  const STATUS = '[data-testid="status-text"]';
  const CLIENT = 'main a[href*="mac="]';
  const SWITCH = 'main [role="switch"]';

  await shoot(desktop, "light", async (page, shot) => {
    await open(page, "/", STATUS);
    await shot("desktop-overview");

    await open(page, "/clients", CLIENT);
    await page.locator(CLIENT).first().click(); // online clients come first
    await page.locator('[data-testid="client-detail"]').waitFor();
    await shot("desktop-clients");

    await open(page, "/more/wifi-settings", SWITCH);
    await shot("desktop-wifi-settings");
  });

  await shoot(phone, "light", async (page, shot) => {
    await open(page, "/", STATUS);
    await shot("phone-overview");
    await open(page, "/clients", CLIENT);
    await shot("phone-clients");
    await open(page, "/more", "main h1");
    await shot("phone-more");
    await open(page, "/more/wifi-settings", SWITCH);
    await shot("phone-wifi-settings");
  });

  for (const [device, prefix] of [
    [desktop, "desktop"],
    [phone, "phone"],
  ] as const) {
    await shoot(device, "dark", async (page, shot) => {
      await open(page, "/", STATUS);
      await shot(`${prefix}-overview-dark`);
    });
  }
} finally {
  await browser?.close();
  await panel.stop();
}
