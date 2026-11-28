import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

/**
 * `vite build` produces the library (ESM + one CSS file) consumed by `@eisler/web`.
 * `vite` (dev) serves `index.html`, the fixture gallery.
 */
export default defineConfig({
	plugins: [react()],
	build: {
		target: "es2022",
		lib: {
			entry: "src/index.ts",
			formats: ["es"],
			fileName: "index",
			cssFileName: "viewers",
		},
		rollupOptions: {
			// React is the host's: the bare packages and every subpath (jsx-runtime, client).
			external: [/^react(\/|$)/, /^react-dom(\/|$)/],
			output: { chunkFileNames: "chunks/[name]-[hash].js" },
		},
	},
	server: { port: 5183, strictPort: false },
});
