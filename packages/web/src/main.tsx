import "@eisler/viewers/viewers.css";
import "./app.css";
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

async function start(): Promise<void> {
	stripToken();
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
