// Route change time and INP on a throttled phone, against the built panel on the fake
// Deco. vp run perf:interaction [-- --runs=5] (after the two builds; CHROME_PATH
// overrides the Chromium that playwright-core expects).
//
// Phone: 412x915 touch screen, CPU 4x slower, 10 ms / 30 Mb/s (perf:lighthouse's
// lan-phone). Each run is a fresh browser context, so screen chunks are not cached on
// the first round; the second round in the same page revisits them.
import { existsSync } from "node:fs";
import { chromium, type Page } from "playwright-core";
import { round, save, sleep, startPanel } from "./lib.ts";

const runs = Number(process.argv.find((a) => a.startsWith("--runs="))?.slice(7) ?? 5);
const executablePath =
  process.env.CHROME_PATH ??
  [chromium.executablePath(), "/usr/bin/google-chrome"].find((p) => existsSync(p));

// Writes on for the fake only, so the Wi-Fi edit dialog opens. Nothing is submitted.
const panel = await startPanel(47799, { DECO_WRITES: "wifi" });
const browser = await chromium.launch({ executablePath });

type Ready = { path?: string; heading?: string; selector?: string };
type Painted = { contentMs: number; completeMs: number };
declare global {
  interface Window {
    __events: { id: number; ms: number }[];
    __painted: Promise<Painted>;
  }
}

// From the tap's click event to the first frame with the result on screen. `content`:
// right path, heading and content selector. `complete`: also no loading skeleton left
// (secondary cards included).
async function tapAndTime(page: Page, tap: string, ready: Ready): Promise<Painted> {
  await page.evaluate((r) => {
    window.__painted = new Promise((resolve, reject) => {
      addEventListener(
        "click",
        (e) => {
          const t0 = e.timeStamp;
          let contentMs: number | undefined;
          const painted = (fn: (ms: number) => void) =>
            requestAnimationFrame(() => setTimeout(() => fn(performance.now() - t0)));
          const poll = () => {
            const main = document.querySelector("main")!;
            const there =
              (!r.path ||
                (r.path.endsWith("*")
                  ? location.pathname.startsWith(r.path.slice(0, -1))
                  : location.pathname === r.path)) &&
              (!r.heading || main.querySelector("h1")?.textContent === r.heading) &&
              (!r.selector || document.querySelector(r.selector));
            const full = there && !main.querySelector('[aria-busy="true"]');
            if (there && contentMs === undefined) {
              contentMs = -1;
              painted((ms) => (contentMs = ms));
            }
            if (full) painted((ms) => resolve({ contentMs: contentMs!, completeMs: ms }));
            else if (performance.now() - t0 > 10_000)
              reject(new Error(`never ready: ${JSON.stringify(r)}`));
            else requestAnimationFrame(poll);
          };
          requestAnimationFrame(poll);
        },
        { capture: true, once: true },
      );
    });
  }, ready);
  await page.locator(tap).first().tap();
  const result = await page.evaluate(() => window.__painted);
  await sleep(500);
  return result;
}

// `inpMs`: the longest event of the interaction (what INP counts); the browser reports
// none under 16 ms, so 0 means "under 16 ms".
async function inpOf(page: Page, action: () => Promise<unknown>) {
  await page.evaluate(() => (window.__events = []));
  await action();
  await sleep(600);
  const events = await page.evaluate(() => window.__events);
  return Math.max(0, ...events.filter((e) => e.id > 0).map((e) => e.ms));
}

const tab = (name: string) => `nav[aria-label="Sections"] a:has-text("${name}")`;
const overview: Ready = {
  path: "/",
  heading: "Overview",
  selector: '[data-testid="status-text"]',
};
const clients: Ready = { path: "/clients", heading: "Clients", selector: 'a[href*="mac="]' };
const wifi: [string, string, Ready] = [
  "More -> Wi-Fi Settings",
  'main a[href="/more/wifi-settings"]',
  { path: "/more/wifi-settings", selector: 'main [role="switch"]' },
];
const steps: [string, string, Ready][] = [
  ["Overview -> Clients", tab("Clients"), clients],
  ["Clients -> Overview", tab("Overview"), overview],
  ["Overview -> node", 'main a[href^="/nodes/"]', { path: "/nodes/*", selector: "h1" }],
  ["node -> More", tab("More"), { path: "/more", heading: "More" }],
  wifi,
  ["Wi-Fi Settings -> back", 'main a[aria-label="Back"]', { path: "/more", heading: "More" }],
];

type Round = "first" | "again";
const nav: Record<string, Record<Round, Painted[]>> = {};
const inp: Record<string, { inp: number[]; shown: number[] }> = {};

try {
  // Warm the server's read cache: the budget is for a screen with cached data.
  const warm = ["overview/internet", "overview/nodes", "clients", "client-isolation", "wifi"];
  for (const p of warm.map((w) => `/api/${w}`)) {
    await fetch(panel.base + p, { headers: { cookie: panel.cookie } });
  }
  const [name, value] = panel.cookie.split("=") as [string, string];
  for (let run = 0; run < runs; run++) {
    const context = await browser.newContext({
      viewport: { width: 412, height: 915 },
      deviceScaleFactor: 2.625,
      isMobile: true,
      hasTouch: true,
    });
    await context.addCookies([{ name, value, url: panel.base }]);
    await context.addInitScript(() => {
      window.__events = [];
      new PerformanceObserver((list) => {
        for (const e of list.getEntries() as PerformanceEventTiming[]) {
          window.__events.push({ id: e.interactionId, ms: e.duration });
        }
        // durationThreshold is in Event Timing but not in TypeScript's DOM types.
      }).observe({ type: "event", durationThreshold: 16 } as PerformanceObserverInit);
    });
    const page = await context.newPage();
    page.setDefaultTimeout(15_000);
    const cdp = await context.newCDPSession(page);
    await cdp.send("Network.enable");
    await cdp.send("Network.emulateNetworkConditions", {
      offline: false,
      latency: 10,
      downloadThroughput: 30e6 / 8,
      uploadThroughput: 30e6 / 8,
    });
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });

    await page.goto(panel.base + "/");
    await page.locator('[data-testid="status-text"]').waitFor();
    await sleep(1500);
    for (const pass of ["first", "again"] as const) {
      for (const [label, tap, ready] of steps) {
        (nav[label] ??= { first: [], again: [] })[pass].push(await tapAndTime(page, tap, ready));
      }
      await tapAndTime(page, tab("Overview"), overview);
    }

    const row = (label: string) => (inp[label] ??= { inp: [], shown: [] });
    // A tap whose result is on screen when `selector` matches.
    const measureTap = async (label: string, tap: string, selector: string) => {
      let shown = 0;
      row(label).inp.push(
        await inpOf(page, async () => {
          shown = (await tapAndTime(page, tap, { selector })).contentMs;
        }),
      );
      row(label).shown.push(shown);
    };
    const measureTyping = async (label: string, input: string, text: string) => {
      const field = page.locator(input).first();
      row(label).inp.push(await inpOf(page, () => field.pressSequentially(text)));
    };

    await tapAndTime(page, tab("Clients"), clients);
    await measureTap("open client sheet", 'main a[href*="mac="]', '[role="dialog"] h2');
    await page.keyboard.press("Escape");
    await page.locator('[role="dialog"]').waitFor({ state: "detached" });
    await measureTyping("type in client search", 'main input:not([type="checkbox"])', "phone");
    await tapAndTime(page, tab("More"), { path: "/more", heading: "More" });
    await measureTap("toggle theme segment", 'main button[aria-label="Dark"]', "html.dark");
    await page.locator('main button[aria-label="System"]').tap();
    await tapAndTime(page, wifi[1], wifi[2]);
    await measureTap(
      "open Wi-Fi edit dialog",
      'main button:has-text("Name, password")',
      "#main-ssid",
    );
    await measureTyping("type in Network Name field", "#main-ssid", "-home");
    await context.close();
  }

  const stat = (xs: number[]) => {
    const s = xs.toSorted((a, b) => a - b);
    return { median: round(s[Math.floor(s.length / 2)]!, 0), max: round(s.at(-1)!, 0) };
  };
  const result = {
    date: new Date().toISOString(),
    runs,
    browser: browser.version(),
    routes: Object.fromEntries(
      Object.entries(nav).map(([k, v]) => [
        k,
        {
          first: stat(v.first.map((p) => p.contentMs)),
          again: stat(v.again.map((p) => p.contentMs)),
          firstComplete: stat(v.first.map((p) => p.completeMs)),
        },
      ]),
    ),
    interactions: Object.fromEntries(
      Object.entries(inp).map(([k, v]) => [
        k,
        { inp: stat(v.inp), ...(v.shown.length && { shown: stat(v.shown) }) },
      ]),
    ),
  };
  save("interaction.json", result);
  console.table(
    Object.fromEntries(
      Object.entries(result.routes).map(([k, r]) => [
        k,
        {
          firstMedian: r.first.median,
          firstMax: r.first.max,
          againMedian: r.again.median,
          againMax: r.again.max,
          firstCompleteMedian: r.firstComplete.median,
        },
      ]),
    ),
  );
  console.table(
    Object.fromEntries(
      Object.entries(result.interactions).map(([k, r]) => [
        k,
        { inpMedian: r.inp.median, inpMax: r.inp.max, shownMedian: r.shown?.median },
      ]),
    ),
  );
} finally {
  await browser.close();
  await panel.stop();
}
