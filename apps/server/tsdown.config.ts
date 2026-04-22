import { defineConfig } from "tsdown";

export default defineConfig({
  entry: "./src/index.ts",
  format: "esm",
  outDir: "./dist",
  clean: true,
  // Bundle workspace packages AND drizzle-orm so Render doesn't need root node_modules
  noExternal: [/@my-better-t-app\/.*/, /drizzle-orm.*/],
});
