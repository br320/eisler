// Steps for `check-app.mjs --steps dev/flows-concept-c.mjs` (concept C screenshots, docs/concepts/c/).
// Every step also counts the scroll areas on the page: concept C allows exactly one (`.content`), except in a dialog.

/** Elements below `.content` that scroll vertically by themselves (their content is taller than they are). */
const SCROLL_PROBE = `(() => {
	const nested = [...document.querySelectorAll(".content *")].filter((element) => {
		if (element.closest(".modal")) return false;
		const style = getComputedStyle(element);
		return /(auto|scroll)/.test(style.overflowY) && element.scrollHeight > element.clientHeight + 1;
	});
	return nested.map((element) => element.className || element.tagName).slice(0, 5);
})()`;

async function scrollAreas(evaluate) {
	const nested = await evaluate(SCROLL_PROBE);
	return nested.length === 0 ? "one scroll area" : `FAIL nested scroll areas: ${nested.join(", ")}`;
}

/** A step that only checks the scroll areas, optionally after some page-side preparation. */
const probe =
	(prepare = "") =>
	async ({ evaluate, sleep }) => {
		if (prepare) {
			await evaluate(prepare);
			await sleep(800);
		}
		return scrollAreas(evaluate);
	};

/** Scrolls the page's scroll area (not the window) so the element is at the top, as the app's own links do. */
const scrollTo = (selector) => `(() => {
	const target = document.querySelector(${JSON.stringify(selector)});
	const content = document.querySelector(".content");
	content.scrollTo({ top: content.scrollTop + target.getBoundingClientRect().top - content.getBoundingClientRect().top - 12 });
})()`;

const press = (key, extra = "") => `window.dispatchEvent(new KeyboardEvent("keydown", { key: "${key}", bubbles: true${extra} }))`;
const typeInto = (selector, value) => `(() => {
	const element = document.querySelector("${selector}");
	const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
	setter.call(element, ${JSON.stringify(value)});
	element.dispatchEvent(new Event("input", { bubbles: true }));
})()`;

export default {
	home: probe(),
	"home-phone": probe(),
	gate: probe(),
	"gate-phone": probe(),
	/** The thermal card: the decision with the assumption and risks folded into it, folds opened. */
	"gate-card": probe(`(() => {
		document.querySelectorAll("#G-STACKUP .gate-fold details").forEach((fold) => { fold.open = true; });
		document.querySelector("#G-STACKUP .gate-evidence")?.removeAttribute("open");
	})(); ${scrollTo("#G-STACKUP")}`),
	"gate-card-phone": probe(scrollTo("#G-STACKUP")),
	reviews: probe(),
	"reviews-phone": probe(),
	finding: probe(),
	reader: probe(),
	"reader-phone": probe(),
	"reader-checks": probe(),
	analysis: probe(),
	"analysis-phone": probe(),
	/** Ctrl-K, then an id: the palette finds the decision-log entry, the gate item and the findings that name it. */
	palette: async ({ evaluate, sleep }) => {
		await evaluate(press("k", ", ctrlKey: true"));
		await sleep(2500);
		await evaluate(typeInto(".palette__input", "thermal"));
		await sleep(800);
		const rows = await evaluate(`document.querySelectorAll(".palette__row").length`);
		return rows > 0 ? `${rows} results for "thermal"` : "FAIL the palette shows no results";
	},
	"palette-phone": async ({ evaluate, sleep }) => {
		await evaluate(`document.querySelector(".mobilebar__search").click()`);
		await sleep(2500);
		await evaluate(typeInto(".palette__input", "D-0193"));
		await sleep(800);
		const rows = await evaluate(`document.querySelectorAll(".palette__row").length`);
		return rows > 0 ? `${rows} results for "D-0193"` : "FAIL the palette shows no results";
	},
};
