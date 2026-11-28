import { defineConfig } from "vitest/config";

export default defineConfig({
	test: {
		include: ["packages/*/test/**/*.test.{ts,tsx}"],
		exclude: ["**/node_modules/**", "**/dist/**", "**/.tmp/**"],
		testTimeout: 120_000,
		hookTimeout: 120_000,
		pool: "forks",
	},
});
