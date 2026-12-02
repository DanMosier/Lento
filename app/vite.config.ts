import { defineConfig, type Plugin } from "vite";
import { VitePWA } from "vite-plugin-pwa";
import { execSync } from "node:child_process";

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

// base "./" so the build works from any folder, including GitHub Pages (/Lento/)
export default defineConfig({
  base: "./",
  build: { chunkSizeWarningLimit: 2000 },
  define: { __LENTO_COMMIT__: JSON.stringify(commit), __LENTO_BUILT__: JSON.stringify(built) },
  plugins: [
    versionFile(),
    VitePWA({
      registerType: "autoUpdate",
      includeAssets: ["icon.svg"],
      manifest: {
        name: "Lento",
        short_name: "Lento",
        description: "Practise with your sheet music: slowed playback, loops, a metronome, a tuner, and note-by-note intonation and timing feedback.",
        theme_color: "#7a3e1d",
        background_color: "#faf7f2",
        display: "standalone",
        start_url: ".",
        icons: [
          { src: "icon-192.png", sizes: "192x192", type: "image/png" },
          { src: "icon-512.png", sizes: "512x512", type: "image/png" },
          { src: "icon-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
        ],
      },
      workbox: {
        globPatterns: ["**/*.{js,css,html,svg,png}"],
        maximumFileSizeToCacheInBytes: 6_000_000,
        // The SoundFont synthesizer (~300 KB) is only for people who choose "My own SoundFont": it isn't installed
        // with the app, but kept for offline use once it has loaded.
        // Likewise Ask Claude's code (~90 KB: the API library and the take report), only for people who use it.
        globIgnores: ["**/soundfont-*.js", "**/spessasynth_processor*.js", "**/claude-*.js", "**/ai-ask-*.js", "**/node.browser-*.js"],
        runtimeCaching: [
          {
            // Example pieces (Practice): not installed with the app, so it starts fast; each file is kept once
            // opened (or all of them, after "Keep all offline"), and refreshed in the background when online.
            urlPattern: /\/examples\/[^/]+$/,
            handler: "StaleWhileRevalidate",
            options: { cacheName: "lento-examples", expiration: { maxEntries: 60 } },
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
