/// <reference types="vitest/config" />
import { fileURLToPath, URL } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

/** Tells index.html where each language's words ended up, so that it can ask for the right ones at once. */
const wordsAddresses = (): Plugin => ({
  name: "oneshelf-words",
  transformIndexHtml: {
    order: "post",
    handler(html, { bundle }) {
      if (bundle === undefined) return html;      // the development server: fetched when they are imported
      const places = Object.fromEntries(Object.values(bundle).flatMap((file) => {
        const language = file.type === "chunk" ? /\/i18n\/words\/(\w+)\.ts$/.exec(file.facadeModuleId ?? "")?.[1] : undefined;
        return language === undefined ? [] : [[language, `/${file.fileName}`]];
      }));
      if (!places.en || !places.ar || !html.includes("const words = {};")) throw new Error("index.html cannot ask for the words");
      return html.replace("const words = {};", `const words = ${JSON.stringify(places)};`);
    },
  },
});

// The SPA is served from the same origin as the API in production; in development Vite proxies to the
// backend so cookies, the Origin check and the Host allowlist behave exactly as they will in the container.
export default defineConfig({
  plugins: [react(), wordsAddresses()],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  server: {
    port: 5173,
    proxy: {
      "/api": { target: process.env.ONESHELF_API ?? "http://127.0.0.1:8420", changeOrigin: false },
    },
  },
  build: { outDir: "dist", sourcemap: true },
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: ["./src/test/setup.ts"],
    css: false,
    include: ["src/**/*.test.{ts,tsx}"],
  },
});
