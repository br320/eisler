import { createReadStream, existsSync, statSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

const here = fileURLToPath(new URL(".", import.meta.url));
const FIXTURE_TYPES: Readonly<Record<string, string>> = {
	".svg": "image/svg+xml",
	".pdf": "application/pdf",
	".png": "image/png",
	".glb": "model/gltf-binary",
	".json": "application/json",
	".csv": "text/csv",
	".md": "text/markdown",
};

/** Mock mode only: serves the viewers' fixture files under `/fixtures/`, which the mock view descriptors point at. */
function viewerFixtures(): Plugin {
	const root = join(here, "..", "viewers", "fixtures");
	return {
		name: "eisler-viewer-fixtures",
		configureServer(server) {
			server.middlewares.use("/fixtures", (request, response, next) => {
				const file = normalize(join(root, decodeURIComponent((request.url ?? "/").split("?")[0] ?? "/")));
				if (!file.startsWith(root) || !existsSync(file) || !statSync(file).isFile()) {
					response.statusCode = 404;
					response.end("Not found");
					return;
				}
				response.setHeader("Content-Type", FIXTURE_TYPES[extname(file)] ?? "text/plain; charset=utf-8");
				createReadStream(file).on("error", next).pipe(response);
			});
		},
	};
}

/**
 * `vite build` writes the static site to `dist-static/`, which `@eisler/server` serves.
 * `vite` proxies `/api` to a server on 127.0.0.1:8080; `vite --mode mock` needs no server (see `src/mock/`).
 *
 * File names: the server marks a static file `immutable` only when its name carries a hash that contains a digit.
 * Rollup's hash alone may be all letters, so every name gets the literal `h1` in front of the hash.
 */
export default defineConfig(({ mode }) => ({
	plugins: [react(), ...(mode === "mock" ? [viewerFixtures()] : [])],
	build: {
		target: "es2022",
		outDir: "dist-static",
		emptyOutDir: true,
		// The big chunks are the viewers' own lazy ones (three, mermaid, ELK): loaded only when such a file is opened.
		chunkSizeWarningLimit: 1600,
		rollupOptions: {
			output: {
				entryFileNames: "assets/[name]-h1[hash:10].js",
				chunkFileNames: "assets/[name]-h1[hash:10].js",
				assetFileNames: "assets/[name]-h1[hash:10][extname]",
			},
		},
	},
	server: {
		port: 5184,
		strictPort: false,
		proxy: mode === "mock" ? undefined : { "/api": { target: process.env.EISLER_SERVER ?? "http://127.0.0.1:8080", changeOrigin: false } },
	},
}));
