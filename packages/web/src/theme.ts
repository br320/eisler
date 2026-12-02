import { useCallback, useState } from "react";
import { readStored, writeStored } from "./ui.js";

/** `system` follows the operating system (no `data-theme`); the other two are the owner's stored choice. */
export type Theme = "system" | "light" | "dark";

const THEME_KEY = "eisler.theme";

export function storedTheme(): Theme {
	const value = readStored(THEME_KEY);
	return value === "light" || value === "dark" ? value : "system";
}

/** The viewers' stylesheet reads `data-theme` on `<html>`; absent means "follow the system". */
export function applyTheme(theme: Theme): void {
	if (theme === "system") delete document.documentElement.dataset.theme;
	else document.documentElement.dataset.theme = theme;
	applyThemeColor(theme);
}

/** The app bar's surface in each theme; `index.html` holds the same two values for the first paint. */
const BAR_COLOUR = { light: "#ffffff", dark: "#171a1f" } as const;

/**
 * The browser's (or an Android WebView wrapper's) status-bar colour follows the chosen theme: an explicit choice
 * pins both `theme-color` tags to it, "system" restores one per colour scheme.
 */
function applyThemeColor(theme: Theme): void {
	const tags = document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]');
	for (const tag of tags) {
		const scheme = (tag.getAttribute("media") ?? "").includes("dark") ? "dark" : "light";
		tag.content = BAR_COLOUR[theme === "system" ? scheme : theme];
	}
}

export function nextTheme(theme: Theme): Theme {
	return theme === "system" ? "light" : theme === "light" ? "dark" : "system";
}

export function useTheme(): [Theme, (theme: Theme) => void] {
	const [theme, setTheme] = useState<Theme>(storedTheme);
	const update = useCallback((value: Theme) => {
		setTheme(value);
		writeStored(THEME_KEY, value === "system" ? undefined : value);
		applyTheme(value);
	}, []);
	return [theme, update];
}
