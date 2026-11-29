import { defineConfig } from "vite";
import { resolve } from "node:path";

export default defineConfig({
  root: "web",
  envDir: ".",
  base: "./",
  build: {
    outDir: "dist",
    emptyOutDir: true,
    rollupOptions: {
      input: {
        main: resolve(__dirname, "web/index.html"),
        column: resolve(__dirname, "web/column/index.html"),
        vol1: resolve(__dirname, "web/column/vol1.html"),
        vol2: resolve(__dirname, "web/column/vol2.html"),
        vol3: resolve(__dirname, "web/column/vol3.html"),
        vol4: resolve(__dirname, "web/column/vol4.html"),
        contact: resolve(__dirname, "web/contact/index.html"),
        privacy: resolve(__dirname, "web/privacy/index.html"),
      },
    },
  },
});
