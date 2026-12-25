import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import react from "@vitejs/plugin-react";
import { getRequestListener } from "@hono/node-server";
import { defineConfig, isRunnableDevEnvironment, type Plugin } from "vite-plus";

// Dev: mount the Hono app in the Vite dev server. Requests under /api go to
// app.fetch (loaded through Vite's module runner, so server edits hot-reload);
// everything else is the client. Production serves both from one Hono process.
function honoDevServer(): Plugin {
  // Opened once and kept across requests, like index.ts does.
  let db: unknown;
  let wiring:
    | Promise<{
        port: unknown;
        session: unknown;
        gate: unknown;
        reads: unknown;
        diagnostics: unknown;
        speedtest: unknown;
        close(): Promise<void>;
      }>
    | undefined;
  return {
    name: "deco-panel:hono-dev-server",
    apply: "serve",
    configureServer(server) {
      // Stop the fake Deco, or release the live session, with the dev server.
      server.httpServer?.on("close", () => void wiring?.then((r) => r.close()));
      server.middlewares.use(async (req, res, next) => {
        if (!req.url?.startsWith("/api")) return next();
        const ssr = server.environments.ssr;
        if (!isRunnableDevEnvironment(ssr)) return next();
        try {
          const { loadDotEnv, parseEnv } = await ssr.runner.import("/src/server/env.ts");
          const { registerSecrets } = await ssr.runner.import("/src/server/log.ts");
          const { createApp } = await ssr.runner.import("/src/server/app.ts");
          const { claimDb, dbFileFor, openDb } = await ssr.runner.import(
            "/src/server/db/client.ts",
          );
          loadDotEnv();
          const env = parseEnv();
          registerSecrets(env);
          // The demo may run twice; the real Deco has one panel per database.
          if (!db && env.DECO_MODE === "live" && !claimDb(env.DATA_DIR, dbFileFor("live"))) {
            throw new Error("a panel or a live script is using the live database: stop it first");
          }
          db ??= openDb(env.DATA_DIR, env.MIGRATIONS_DIR, dbFileFor(env.DECO_MODE));
          // Port, session and gate built as index.ts builds them, kept across requests.
          const { createWiring } = await ssr.runner.import("/src/server/wiring.ts");
          wiring ??= createWiring(env, db) as NonNullable<typeof wiring>;
          const { port, session, gate, reads, diagnostics, speedtest } = await wiring;
          await getRequestListener(
            createApp(env, { db, port, session, gate, reads, diagnostics, speedtest }).fetch,
          )(req, res);
        } catch (err) {
          server.ssrFixStacktrace(err as Error);
          next(err);
        }
      });
    },
  };
}

// Not source: other tooling, generated output, and the hand-written docs (the
// safety docs in particular must never be reformatted by a tool).
const ignorePatterns = [
  "tools/**",
  "dist/**",
  "data/**",
  "drizzle/**",
  "docs/**",
  "design/**",
  "android/**",
  ".claude/**",
  ".agents/**",
  "**/*.md",
  "skills-lock.json",
  "src/client/routeTree.gen.ts",
];

export default defineConfig({
  plugins: [
    tanstackRouter({
      target: "react",
      routesDirectory: "./src/client/routes",
      generatedRouteTree: "./src/client/routeTree.gen.ts",
      autoCodeSplitting: true,
    }),
    react(),
    tailwindcss(),
    honoDevServer(),
  ],
  resolve: {
    tsconfigPaths: true,
  },
  // research/ (git-ignored) is ~57k files: watching it exhausts the Linux inotify
  // limit (ENOSPC). None of these folders is app source.
  server: {
    watch: {
      ignored: [
        "**/research/**",
        "**/data/**",
        "**/tools/**",
        "**/design/**",
        "**/docs/**",
        "**/android/**",
      ],
    },
  },
  build: {
    outDir: "dist/client",
    emptyOutDir: true,
  },
  test: {
    include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
    // Server and API tests run in node; component tests (*.test.tsx) opt in to
    // jsdom with a `// @vitest-environment jsdom` docblock.
    environment: "node",
    // Windows runs the suite roughly 3x slower under load (file transforms, ~15 ms
    // timer ticks, Defender scanning), so at the default one-worker-per-core
    // setting tests time out that never do on Linux. A quarter of the cores and longer
    // waits keep it reliable there; Linux keeps the defaults.
    ...(process.platform === "win32" && {
      maxWorkers: "25%",
      testTimeout: 15_000,
      hookTimeout: 30_000,
      setupFiles: ["./src/client/testSetupWindows.ts"],
    }),
  },
  fmt: {
    ignorePatterns,
  },
  lint: {
    ignorePatterns,
    jsPlugins: [{ name: "vite-plus", specifier: "vite-plus/oxlint-plugin" }],
    rules: { "vite-plus/prefer-vite-plus-imports": "error" },
    options: { typeAware: true, typeCheck: true },
  },
});
