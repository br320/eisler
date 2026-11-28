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
