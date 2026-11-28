import { defineConfig } from "vitest/config";
import { cloudflareTest } from "@cloudflare/vitest-plugin";

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.toml" },
      miniflare: {
        bindings: {
          DEEPSEEK_API_KEY: "test-key",
          FRONTEND_ORIGIN: "https://pages.example.dev",
        },
      },
    }),
  ],
});
