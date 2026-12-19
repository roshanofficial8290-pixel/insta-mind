import { reactRouter } from "@react-router/dev/vite";
import { cloudflareDevProxy } from "@react-router/dev/vite/cloudflare";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

export default defineConfig(({ command }) => ({
  plugins: [
    ...(command === "serve" ? [cloudflareDevProxy()] : []),
    tailwindcss(),
    reactRouter(),
  ],
  // tsconfig.json's "~/*" path, in the dev server as well as the build.
  resolve: { tsconfigPaths: true },
  // The Worker bundle inlines every dependency. Only for the build: the dev server
  // runs SSR in Node, which cannot evaluate inlined CommonJS such as react-dom/server.
  ...(command === "build" ? { ssr: { noExternal: true, target: "webworker" as const } } : {}),
}));
