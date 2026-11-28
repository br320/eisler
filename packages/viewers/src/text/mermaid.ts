let diagramCount = 0;

function token(styles: CSSStyleDeclaration, name: string, fallback: string): string {
	return styles.getPropertyValue(name).trim() || fallback;
}

/**
 * Renders a mermaid diagram to an SVG string, coloured from the host's theme variables as resolved at `themed`.
 * Mermaid is large and is imported only when the first diagram is shown.
 */
export async function renderMermaid(source: string, themed: Element): Promise<string> {
	const { default: mermaid } = await import("mermaid");
	const styles = getComputedStyle(themed);
	const text = token(styles, "--ev-text", "#1c2024");
	const border = token(styles, "--ev-border-strong", "#b9bfc6");
	const surface = token(styles, "--ev-surface", "#ffffff");
	mermaid.initialize({
		startOnLoad: false,
		securityLevel: "strict",
		// Without this a diagram that fails to parse leaves mermaid's own error graphic in the host's <body>.
		suppressErrorRendering: true,
		theme: "base",
		fontFamily: token(styles, "--ev-font", "system-ui, sans-serif"),
		themeVariables: {
			background: surface,
			primaryColor: token(styles, "--ev-surface-sunken", "#f3f4f6"),
			primaryTextColor: text,
			primaryBorderColor: border,
			secondaryColor: surface,
			tertiaryColor: surface,
			lineColor: token(styles, "--ev-text-muted", "#5f6872"),
			textColor: text,
			mainBkg: token(styles, "--ev-surface-sunken", "#f3f4f6"),
			nodeBorder: border,
			clusterBkg: surface,
			clusterBorder: border,
			edgeLabelBackground: surface,
			fontSize: "14px",
		},
	});
	diagramCount += 1;
	const id = `ev-mermaid-${diagramCount}`;
	try {
		const { svg } = await mermaid.render(id, source);
		return svg;
	} finally {
		// Mermaid measures in a scratch element appended to <body> (`d<id>`); a failed render can leave it there.
		document.getElementById(`d${id}`)?.remove();
		document.getElementById(id)?.remove();
	}
}
