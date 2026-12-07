import { serve } from "@hono/node-server";
import { createApp } from "./app.ts";
import { loadDotEnv, parseEnv } from "./env.ts";
import { log, registerSecrets } from "./log.ts";

loadDotEnv();
const env = parseEnv();
registerSecrets(env);

const app = createApp(env, { clientDir: env.CLIENT_DIR });

serve({ fetch: app.fetch, hostname: env.HOST, port: env.PORT }, (info) => {
  log.info(
    `deco-panel listening on http://${info.address}:${info.port}`,
    `mode=${env.DECO_MODE}`,
    `writes=${env.DECO_WRITES.join(",") || "off"}`,
  );
});
