import { defineConfig } from "drizzle-kit";

const dataDir = process.env.DATA_DIR?.trim() || "./data";

export default defineConfig({
  dialect: "sqlite",
  schema: "./src/server/db/schema.ts",
  out: "./drizzle",
  dbCredentials: { url: `${dataDir}/deco-panel.db` },
});
