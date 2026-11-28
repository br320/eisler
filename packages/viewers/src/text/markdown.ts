import { Marked, type Tokens } from "marked";

export function escapeHtml(text: string): string {
	return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

const LINK_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);

function resolve(href: string, baseUrl: string): URL | undefined {
	try {
		return new URL(href, new URL(baseUrl, window.location.href));
	} catch {
		return undefined;
	}
}

/**
 * Renders markdown to HTML that is safe to insert: raw HTML in the source is shown as text, link targets are
 * limited to http(s) and mailto, and images load only from the Eisler server itself (the viewers make no
 * requests to other hosts).
 */
export function renderMarkdown(source: string, baseUrl: string): string {
	const marked = new Marked({
		gfm: true,
		renderer: {
			html({ text }: Tokens.HTML | Tokens.Tag): string {
				return escapeHtml(text);
			},
			link({ href, title, tokens }: Tokens.Link): string {
				const body = this.parser.parseInline(tokens);
				const url = resolve(href, baseUrl);
				if (!url || !LINK_PROTOCOLS.has(url.protocol)) return body;
				const titleAttribute = title ? ` title="${escapeHtml(title)}"` : "";
				return `<a href="${escapeHtml(url.href)}"${titleAttribute} target="_blank" rel="noreferrer noopener">${body}</a>`;
			},
			image({ href, title, text }: Tokens.Image): string {
				const url = resolve(href, baseUrl);
				if (!url || url.origin !== window.location.origin) {
					return `<span class="ev-md__blocked">[image not loaded: ${escapeHtml(href)}]</span>`;
				}
				const titleAttribute = title ? ` title="${escapeHtml(title)}"` : "";
				return `<img src="${escapeHtml(url.href)}" alt="${escapeHtml(text)}"${titleAttribute} loading="lazy">`;
			},
			code({ text, lang }: Tokens.Code): string {
				if (lang?.trim().toLowerCase() === "mermaid") return `<div class="ev-md__mermaid" data-mermaid="${escapeHtml(text)}"></div>`;
				return `<pre><code>${escapeHtml(text)}</code></pre>\n`;
			},
		},
	});
	return marked.parse(source, { async: false });
}
