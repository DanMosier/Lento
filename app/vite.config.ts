import { defineConfig, type Plugin } from "vite";
import { VitePWA } from "vite-plugin-pwa";
import { execSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

// The version shown in Settings: the commit it was built from, and when. version.json (not cached by the app) lets
// an open copy of the app notice that a newer one has been published.
const commit = (() => {
  if (process.env.GITHUB_SHA) return process.env.GITHUB_SHA.slice(0, 7);
  try {
    return execSync("git rev-parse --short=7 HEAD", { stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
  } catch {
    return "dev";
  }
})();
const built = new Date().toISOString();
const versionFile = (): Plugin => ({
  name: "lento-version",
  apply: "build",
  generateBundle() {
    this.emitFile({ type: "asset", fileName: "version.json", source: JSON.stringify({ commit, built }) });
  },
});

// pdf.js decodes some kinds of scanned page (CCITT fax and JBIG2 black-and-white scans, JPEG 2000) and colour
// profiles with small helper files it fetches by name from one folder. Without them those pages come out white.
// They are copied, unchanged, to pdfjs/ (wasm/ and iccs/) next to the app, and fetched only when a PDF needs them.
const pdfjsDir = dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json"));
const pdfjsHelpers = (): { name: string; file: string }[] =>
  [
    ...readdirSync(join(pdfjsDir, "wasm"))
      .filter((f) => /^(jbig2|openjpeg|qcms)/.test(f) && /\.(wasm|js)$/.test(f))
      .map((f) => ({ name: `wasm/${f}`, file: join(pdfjsDir, "wasm", f) })),
    ...readdirSync(join(pdfjsDir, "iccs"))
      .filter((f) => f.endsWith(".icc"))
      .map((f) => ({ name: `iccs/${f}`, file: join(pdfjsDir, "iccs", f) })),
  ];
const pdfjsFiles = (): Plugin => ({
  name: "lento-pdfjs-files",
  configureServer(server) {
    server.middlewares.use((req, res, next) => {
      const m = /\/pdfjs\/((?:wasm|iccs)\/[^/?]+)/.exec(req.url ?? "");
      const hit = m && pdfjsHelpers().find((h) => h.name === m[1]);
      if (!hit) return next();
      res.setHeader("Content-Type", hit.name.endsWith(".wasm") ? "application/wasm" : hit.name.endsWith(".js") ? "text/javascript" : "application/octet-stream");
      res.end(readFileSync(hit.file));
    });
  },
  generateBundle() {
    for (const h of pdfjsHelpers()) this.emitFile({ type: "asset", fileName: `pdfjs/${h.name}`, source: readFileSync(h.file) });
  },
});

// base "./" so the build works from any folder, including GitHub Pages (/Lento/)
export default defineConfig({
  base: "./",
  build: {
    chunkSizeWarningLimit: 2000,
    rollupOptions: {
      output: {
        // The code of the screens that are copies of Practice is named as such, so its size can be watched apart from
        // the app's (perf/run.mjs).
        chunkFileNames: (c) => {
          const copy = ["practice-beta", "play-live"].find((dir) => c.moduleIds.some((id) => id.includes(`/src/${dir}/`)));
          return `assets/${copy ? `${copy}-` : ""}[name]-[hash].js`;
        },
      },
    },
  },
  define: { __LENTO_COMMIT__: JSON.stringify(commit), __LENTO_BUILT__: JSON.stringify(built) },
  plugins: [
    versionFile(),
    pdfjsFiles(),
    VitePWA({
      registerType: "autoUpdate",
      includeAssets: ["icon.svg"],
      manifest: {
        name: "Lento",
        short_name: "Lento",
        description: "Practise with your sheet music: slowed playback, loops, a metronome, a tuner, and note-by-note intonation and timing feedback.",
        theme_color: "#14181f",
        background_color: "#ffffff",
        display: "standalone",
        start_url: ".",
        icons: [
          { src: "icon-192.png", sizes: "192x192", type: "image/png" },
          { src: "icon-512.png", sizes: "512x512", type: "image/png" },
          { src: "icon-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
        ],
      },
      workbox: {
        globPatterns: ["**/*.{js,css,html,svg,png,woff2}"],
        maximumFileSizeToCacheInBytes: 6_000_000,
        // The SoundFont synthesizer (~300 KB) is only for people who choose "My own SoundFont": it isn't installed
        // with the app, but kept for offline use once it has loaded.
        // Likewise Ask Claude's code (~90 KB: the API library and the take report), only for people who use it.
        globIgnores: ["**/soundfont-*.js", "**/spessasynth_processor*.js", "**/claude-*.js", "**/ai-ask-*.js", "**/node.browser-*.js", "pdfjs/**"],
        runtimeCaching: [
          {
            // Example pieces (Practice): not installed with the app, so it starts fast; each file is kept once
            // opened (or all of them, after "Keep all offline"), and refreshed in the background when online.
            urlPattern: /\/examples\/[^/]+$/,
            handler: "StaleWhileRevalidate",
            options: { cacheName: "lento-examples", expiration: { maxEntries: 60 } },
          },
          {
            // pdf.js's scan decoders (see pdfjsFiles above): kept once a PDF has needed them.
            urlPattern: /\/pdfjs\/(wasm|iccs)\/[^/]+$/,
            handler: "CacheFirst",
            options: { cacheName: "lento-pdfjs-files", expiration: { maxEntries: 12 } },
          },
          {
            urlPattern: /\/assets\/(soundfont-|spessasynth_processor)[^/]*\.js$/,
            handler: "CacheFirst",
            options: { cacheName: "lento-soundfont-code", expiration: { maxEntries: 6 } },
          },
          {
            urlPattern: /\/assets\/(claude-|ai-ask-|node\.browser-)[^/]*\.js$/,
            handler: "CacheFirst",
            options: { cacheName: "lento-claude-code", expiration: { maxEntries: 4 } },
          },
        ],
      },
    }),
  ],
});
