import { Marked } from "marked";

export function escapeHtml(text: string): string {
	return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/**
 * Markdown for narrative text. Raw HTML is shown as text, never interpreted; links and images are reduced to their
 * text (with the address in brackets) because a report must not load or link anything outside the project folder.
 */
const marked = new Marked({
	gfm: true,
	async: false,
	renderer: {
		html(token) {
			return escapeHtml(token.text);
		},
		link(token) {
			const text = this.parser.parseInline(token.tokens);
			return token.href === token.text ? text : `${text} <span class="md-href">[${escapeHtml(token.href)}]</span>`;
		},
		image(token) {
			return escapeHtml(token.text);
		},
	},
});

export function renderMarkdown(markdown: string): string {
	return marked.parse(markdown, { async: false });
}

export function renderInline(markdown: string): string {
	return marked.parseInline(markdown, { async: false });
}
