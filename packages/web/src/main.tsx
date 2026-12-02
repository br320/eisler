import "@eisler/viewers/viewers.css";
import "./app.css";
import "./concept.css";
import "./shell.css";
import "./css/live.css";
import "./css/files.css";
import "./css/admin.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.js";
import { navigate } from "./router.js";
import { applyTheme, storedTheme } from "./theme.js";

/**
 * Token mode: the owner opens `/?token=…` once and the server sets a cookie on that first response. The token
 * has done its work by the time this runs, so it is taken out of the address bar (and so out of bookmarks).
 */
function stripToken(): void {
	const url = new URL(window.location.href);
	if (!url.searchParams.has("token")) return;
	url.searchParams.delete("token");
	navigate(`${url.pathname}${url.search}${url.hash}`, { replace: true });
}

/**
 * Publishes the visible part of the page (what the on-screen keyboard leaves) as `--app-vv-top` and
 * `--app-vv-height`, so a dialog can sit above the keyboard, and keeps a focused field in view inside it.
 */
function trackVisualViewport(): void {
	const viewport = window.visualViewport;
	if (!viewport) return;
	const root = document.documentElement;
	const update = (): void => {
		root.style.setProperty("--app-vv-top", `${viewport.offsetTop}px`);
		root.style.setProperty("--app-vv-height", `${viewport.height}px`);
	};
	viewport.addEventListener("scroll", update);
	viewport.addEventListener("resize", () => {
		update();
		// The keyboard opened or closed: keep the field being typed in visible in its dialog.
		const field = document.activeElement;
		if (field instanceof HTMLElement && field.matches("input, textarea, select") && field.closest(".modal")) {
			void field.scrollIntoView({ block: "nearest" });
		}
	});
	update();
}

async function start(): Promise<void> {
	stripToken();
	trackVisualViewport();
	applyTheme(storedTheme());
	if (import.meta.env.MODE === "mock") {
		const { startBrowserMock } = await import("./mock/install.js");
		startBrowserMock();
	}
	const root = document.getElementById("app");
	if (!root) throw new Error("index.html has no #app element");
	createRoot(root).render(
		<StrictMode>
			<App />
		</StrictMode>,
	);
}

void start();
