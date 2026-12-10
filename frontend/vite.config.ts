import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import path from "path";
import { fileURLToPath } from "url";
import tailwindcss from "tailwindcss";
import autoprefixer from "autoprefixer";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig(({ mode }) => {
  loadEnv(mode, process.cwd());
  const isElectron = mode === "electron";

  return {
    plugins: [react()],
    css: {
      // Vite minifies the CSS of a build itself (build.cssMinify).
      postcss: {
        plugins: [tailwindcss(), autoprefixer()],
      },
    },
    resolve: {
      alias: {
        "@": path.resolve(__dirname, "./src"),
      },
    },
    base: isElectron ? "./" : "/",
    define: {
      "import.meta.env.VITE_ELECTRON": JSON.stringify(String(isElectron)),
    },
    build: {
      outDir: "dist",
      // The largest file is pdf.js (about 515 KB, one module that cannot be
      // split), downloaded only when someone opens a PDF book.
      chunkSizeWarningLimit: 560,
      rollupOptions: {
        output: {
          // Libraries every screen needs, in files of their own: they change
          // far less often than the app, so after an update browsers keep them
          // and download only the app's own code again.
          manualChunks(id) {
            if (!id.includes("node_modules")) return undefined;
            if (/[\\/]node_modules[\\/](react|react-dom|scheduler|react-router|react-router-dom)[\\/]/.test(id)) return "react";
            if (/[\\/]node_modules[\\/](@apollo[\\/]client|graphql|optimism|zen-observable-ts|@wry[\\/][^\\/]+|apollo3-cache-persist|ts-invariant)[\\/]/.test(id)) return "apollo";
            if (/[\\/]node_modules[\\/](i18next|react-i18next)[\\/]/.test(id)) return "i18n";
            return undefined;
          },
        },
      },
    },
    server: {
      port: 3000,
      proxy:
        mode === "development" || mode === "network"
          ? {
              // As nginx does: /api/graphql, /api/uploads/... map onto the API's root.
              "/api": {
                target: "http://localhost:4000",
                rewrite: (p) => p.replace(/^\/api/, ""),
                changeOrigin: true,
              },
              // Uploaded files and the manifest built from the institution's settings.
              "/files": { target: "http://localhost:4000", changeOrigin: true },
              "/manifest.webmanifest": { target: "http://localhost:4000", changeOrigin: true },
            }
          : undefined,
    },
  };
});
