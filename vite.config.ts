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
        vol5: resolve(__dirname, "web/column/vol5.html"),
        vol6: resolve(__dirname, "web/column/vol6.html"),
        vol7: resolve(__dirname, "web/column/vol7.html"),
        vol8: resolve(__dirname, "web/column/vol8.html"),
        vol9: resolve(__dirname, "web/column/vol9.html"),
        vol10: resolve(__dirname, "web/column/vol10.html"),
        vol11: resolve(__dirname, "web/column/vol11.html"),
        vol12: resolve(__dirname, "web/column/vol12.html"),
        contact: resolve(__dirname, "web/contact/index.html"),
        partners: resolve(__dirname, "web/partners/index.html"),
        privacy: resolve(__dirname, "web/privacy/index.html"),
        about: resolve(__dirname, "web/about/index.html"),
        terms: resolve(__dirname, "web/terms/index.html"),
        tokushoho: resolve(__dirname, "web/tokushoho/index.html"),
      },
    },
  },
});
