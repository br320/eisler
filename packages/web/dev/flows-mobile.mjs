// Touch steps for `check-app.mjs --device phone --steps dev/flows-mobile.mjs` against `serve-fixture.ts` (and, for
// `signin`, the mock-mode dev server, which has the models API). Every gesture is a real touch event sequence.
const SLUG = "usb-pd-source";

const HELPERS = `
	var byText = (selector, text) => [...document.querySelectorAll(selector)].find((element) => element.textContent.trim().includes(text));
	var centre = (element) => { const r = element.getBoundingClientRect(); return [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)]; };
	var type = (element, value) => {
		const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), "value").set;
		setter.call(element, value);
		element.dispatchEvent(new Event("input", { bubbles: true }));
	};
`;

/** Centre of the first element matching `selector` (and containing `text`), scrolled into view first. */
async function spot(evaluate, sleep, selector, text = "") {
	const found = await evaluate(`${HELPERS} (() => { const el = ${text ? `byText(${JSON.stringify(selector)}, ${JSON.stringify(text)})` : `document.querySelector(${JSON.stringify(selector)})`}; if (!el) return null; el.scrollIntoView({ block: "center" }); return true; })()`);
	if (!found) return null;
	// A touch that lands while the page is still scrolling only stops the scroll (as on a real phone).
	await sleep(1200);
	return evaluate(`${HELPERS} centre(${text ? `byText(${JSON.stringify(selector)}, ${JSON.stringify(text)})` : `document.querySelector(${JSON.stringify(selector)})`})`);
}

const zoom = (evaluate) => evaluate(`Number(document.querySelector(".ev-stage__zoom").innerText.replace("%", ""))`);
const transform = (evaluate) => evaluate(`document.querySelector(".ev-stage__content").style.transform`);
const translate = (value) => (/translate\((-?[\d.]+)px, (-?[\d.]+)px\)/.exec(value) ?? []).slice(1).map(Number);

/** Smallest tappable control on the page, ignoring inline text links. */
const SMALLEST_TARGET = `(() => {
	const controls = [...document.querySelectorAll("button, a.ev-button, input:not([type=hidden]), select, [role=tab], .rail__link, .tree__entry")].filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== "hidden"; });
	const sized = controls.map((el) => { const r = el.getBoundingClientRect(); return { h: Math.round(Math.min(r.height, r.width)), what: el.tagName.toLowerCase() + "." + [...el.classList].join(".") + " " + (el.innerText || el.getAttribute("aria-label") || el.type || "").trim().slice(0, 24) }; }).filter((c) => !/checkbox|range|radio/.test(c.what));
	sized.sort((a, b) => a.h - b.h);
	return sized.slice(0, 3).map((c) => c.h + "px " + c.what).join("; ");
})()`;

export default {
	/** Menu button → drawer → a project screen, and the drawer closes on arrival. */
	nav: async ({ evaluate, sleep, touch }) => {
		const menu = await spot(evaluate, sleep, ".mobilebar__menu");
		if (!menu) return "FAIL no menu button";
		await touch.tap(...menu);
		await sleep(500);
		const open = await evaluate(`document.querySelector(".rail").classList.contains("rail--open") && getComputedStyle(document.querySelector(".rail")).visibility`);
		const link = await evaluate(`${HELPERS} centre(byText(".rail a", "Decision log"))`);
		await touch.tap(...link);
		await sleep(1500);
		const after = await evaluate(`location.pathname + " drawer=" + (document.querySelector(".rail").classList.contains("rail--open") ? "open" : "closed")`);
		const targets = await evaluate(SMALLEST_TARGET);
		return open === "visible" && after === `/projects/${SLUG}/decisions drawer=closed` ? `menu opened the drawer; tapped Decision log → ${after}; smallest targets: ${targets}` : `FAIL open=${open} after=${after}`;
	},
	/** Leaves the navigation drawer open (for its screenshot). */
	drawer: async ({ evaluate, sleep, touch }) => {
		await touch.tap(...(await spot(evaluate, sleep, ".mobilebar__menu")));
		await sleep(600);
		const items = await evaluate(`document.querySelectorAll(".rail--open .rail__link").length`);
		return items > 0 ? `drawer open with ${items} items` : "FAIL drawer did not open";
	},
	/** Pinch out, pan, double-tap, Fit, a layer toggle, then press-and-hold to place a comment and send it. */
	board: async ({ evaluate, sleep, touch }) => {
		const [x, y] = await spot(evaluate, sleep, "[data-testid=stage]");
		const fitZoom = await zoom(evaluate);
		await touch.pinch([x - 30, y], [x + 30, y], [x - 90, y], [x + 90, y]);
		await sleep(300);
		const pinched = await zoom(evaluate);
		const before = translate(await transform(evaluate));
		await touch.drag([x, y], [x + 60, y + 40]);
		await sleep(300);
		const after = translate(await transform(evaluate));
		const moved = [Math.round(after[0] - before[0]), Math.round(after[1] - before[1])];
		await touch.doubleTap(x, y);
		await sleep(300);
		const doubled = await zoom(evaluate);
		await touch.tap(...(await evaluate(`${HELPERS} centre(byText(".ev-stage__controls button", "Fit"))`)));
		await sleep(300);
		const reset = await zoom(evaluate);

		const layer = await spot(evaluate, sleep, ".ev-layer-row:nth-child(2) input[type=checkbox]");
		const layerBefore = await evaluate(`document.querySelector(".ev-layer-row:nth-child(2) input[type=checkbox]").checked`);
		await touch.tap(...layer);
		await sleep(300);
		const layerAfter = await evaluate(`document.querySelector(".ev-layer-row:nth-child(2) input[type=checkbox]").checked`);

		const [sx, sy] = await spot(evaluate, sleep, "[data-testid=stage]");
		await touch.longPress(sx, sy - 20);
		await sleep(600);
		const dialog = await evaluate(`(() => { const d = document.querySelector('[role="dialog"]'); if (!d) return ""; const r = d.getBoundingClientRect(); return d.querySelector(".ev-muted")?.innerText + " | dialog " + Math.round(r.top) + "–" + Math.round(r.bottom) + " of " + innerHeight; })()`);
		await evaluate(`${HELPERS} type(document.querySelector('[role="dialog"] textarea'), "Touch check: is this via tented?")`);
		const send = await evaluate(`${HELPERS} centre(byText('[role="dialog"] button', "Send feedback"))`);
		await touch.tap(...send);
		await sleep(1500);
		const stored = await evaluate(`fetch("/api/projects/${SLUG}/feedback").then((r) => r.json()).then((body) => body.feedback.filter((item) => item.text.startsWith("Touch check")).map((item) => item.id + " " + item.target.anchor?.kind).join(", "))`);
		const pins = await evaluate(`document.querySelectorAll(".ev-stage__pin").length`);
		const good = pinched > fitZoom * 2.4 && Math.abs(moved[0] - 60) <= 2 && Math.abs(moved[1] - 40) <= 2 && Math.abs(doubled - pinched * 2) <= 2 && reset === fitZoom && layerBefore !== layerAfter && dialog.includes("dialog") && stored.includes("point");
		return `${good ? "" : "FAIL "}zoom fit ${fitZoom}% → pinch ${pinched}% → double-tap ${doubled}% → Fit ${reset}%; one-finger drag moved the drawing by ${moved}; layer 2 visible ${layerBefore} → ${layerAfter}; press-and-hold opened "${dialog}"; stored ${stored}; ${pins} pins`;
	},
	/** With the keyboard open (a short viewport): the feedback sheet keeps its field and its buttons on screen. */
	keyboard: async ({ evaluate, sleep, touch }) => {
		await spot(evaluate, sleep, "[data-testid=stage]");
		// Away from pins (an earlier `board` run leaves one): a hold on a pin opens the pin, as it should.
		const [x, y] = await evaluate(`(() => {
			const s = document.querySelector("[data-testid=stage]").getBoundingClientRect();
			const pins = [...document.querySelectorAll(".ev-stage__pin")].map((p) => { const r = p.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; });
			const candidates = [[0, 0], [-60, 0], [60, 0], [-60, -30], [60, 30], [0, 40], [0, -40]].map(([dx, dy]) => [Math.round(s.left + s.width / 2 + dx), Math.round(s.top + s.height / 2 + dy)]);
			return candidates.find(([cx, cy]) => pins.every(([px, py]) => Math.hypot(px - cx, py - cy) > 40)) ?? candidates[0];
		})()`);
		await touch.longPress(x, y);
		await sleep(600);
		const field = await evaluate(`${HELPERS} centre(document.querySelector('[role="dialog"] textarea'))`);
		await touch.tap(...field);
		await sleep(400);
		const where = await evaluate(`(() => { const d = document.querySelector('[role="dialog"]'); const t = d.querySelector("textarea"); const b = [...d.querySelectorAll("footer button")].pop(); const r = (e) => Math.round(e.getBoundingClientRect().top) + "–" + Math.round(e.getBoundingClientRect().bottom); return { focused: document.activeElement === t, field: r(t), send: r(b), height: innerHeight, inView: t.getBoundingClientRect().bottom <= innerHeight && b.getBoundingClientRect().bottom <= innerHeight && d.getBoundingClientRect().top >= 0 }; })()`);
		return where.focused && where.inView ? `viewport ${where.height} px: field ${where.field}, send button ${where.send}, all on screen` : `FAIL ${JSON.stringify(where)}`;
	},
	/** The board's 3D view: one-finger orbit and a pinch each change the picture (compared as screenshots). */
	model3d: async ({ evaluate, sleep, touch, send }) => {
		const button = await spot(evaluate, sleep, ".artifacts__bar button", "3D");
		await touch.tap(...button);
		await sleep(25000);
		const kind = await evaluate(`document.querySelector(".ev-viewer")?.dataset.viewer ?? ""`);
		if (kind !== "model") return `FAIL viewer is "${kind}"`;
		const [x, y] = await spot(evaluate, sleep, ".ev-model__canvas");
		const shot = async () => (await send("Page.captureScreenshot", { format: "png" })).data;
		const first = await shot();
		await touch.drag([x - 60, y], [x + 60, y + 20]);
		await sleep(800);
		const orbited = await shot();
		await touch.pinch([x - 30, y], [x + 30, y], [x - 100, y], [x + 100, y]);
		await sleep(800);
		const zoomed = await shot();
		return first !== orbited && orbited !== zoomed ? "3D model: one-finger drag orbited and a pinch zoomed (the picture changed each time)" : `FAIL orbit changed=${first !== orbited} pinch changed=${orbited !== zoomed}`;
	},
	/** Schematic: the same stage; one pinch is enough to show it works there too. */
	sch: async ({ evaluate, sleep, touch }) => {
		const [x, y] = await spot(evaluate, sleep, "[data-testid=stage]");
		const before = await zoom(evaluate);
		await touch.pinch([x - 40, y], [x + 40, y], [x - 80, y], [x + 80, y]);
		await sleep(300);
		const after = await zoom(evaluate);
		return after > before * 1.6 ? `pinch ${before}% → ${after}%` : `FAIL pinch ${before}% → ${after}%`;
	},
	/** The gate: read it, then approve by touch. */
	gate: async ({ evaluate, sleep, touch }) => {
		const approve = await spot(evaluate, sleep, ".gate-decide button", "Approve and continue");
		if (!approve) return "FAIL no approve button";
		const height = await evaluate(`${HELPERS} Math.round(byText(".gate-decide button", "Approve and continue").getBoundingClientRect().height)`);
		await touch.tap(...approve);
		await sleep(2000);
		const decided = await evaluate(`fetch("/api/projects/bench-supply/gate").then((r) => r.json()).then((body) => JSON.stringify(body.decision ?? body.decisions ?? null).slice(0, 80))`);
		const run = await evaluate(`fetch("/api/projects/bench-supply").then((r) => r.json()).then((body) => body.run.status)`);
		return decided.includes("approve") || run !== "awaiting-gate" ? `approve button ${height}px; after the tap the run is "${run}", decision ${decided}` : `FAIL run "${run}" decision ${decided}`;
	},
	/** Escalation window as a bottom sheet, with its note field. */
	esc: async ({ evaluate }) => {
		const sheet = await evaluate(`(() => { const d = document.querySelector('[role="dialog"]'); if (!d) return ""; const r = d.getBoundingClientRect(); return Math.round(r.left) + "," + Math.round(r.top) + " " + Math.round(r.width) + "×" + Math.round(r.height) + " in " + innerWidth + "×" + innerHeight + "; buttons " + [...d.querySelectorAll("footer button")].map((b) => Math.round(b.getBoundingClientRect().height)).join("/") + " px"; })()`);
		return sheet ? `escalation sheet ${sheet}` : "FAIL no escalation window";
	},
	/** Feedback list and statuses. */
	feedback: async ({ evaluate }) => {
		const rows = await evaluate(`document.querySelectorAll("tbody tr").length`);
		const statuses = await evaluate(`[...document.querySelectorAll("tbody .badge")].map((b) => b.innerText.trim()).slice(0, 4).join(", ")`);
		return rows > 0 ? `${rows} feedback rows; statuses ${statuses}` : "FAIL no feedback rows";
	},
	/** Models (mock server): "Sign in with Claude", then the code field focused: in view and at 16 px (no zoom on focus). */
	signin: async ({ evaluate, sleep, touch }) => {
		const button = await spot(evaluate, sleep, "button", "Sign in with Claude");
		if (!button) return "FAIL no sign-in button";
		await touch.tap(...button);
		await sleep(1500);
		const field = await spot(evaluate, sleep, '.signin input[name="signin-code"]');
		if (!field) return "FAIL no code field";
		await touch.tap(...field);
		await sleep(400);
		const state = await evaluate(`(() => { const input = document.activeElement; const r = input.getBoundingClientRect(); return input.name + " focused, font " + getComputedStyle(input).fontSize + ", at " + Math.round(r.top) + "–" + Math.round(r.bottom) + " of " + visualViewport.height + "; link target " + document.querySelector(".signin a")?.target; })()`);
		// The mock backend accepts "mock-code".
		await evaluate(`${HELPERS} type(document.activeElement, "mock-code")`);
		const value = await evaluate(`document.activeElement.value`);
		await touch.tap(...(await spot(evaluate, sleep, "button", "Finish sign-in")));
		await sleep(1500);
		const selects = await evaluate(`document.querySelectorAll("select").length`);
		const picker = await spot(evaluate, sleep, "select");
		const pickerHeight = picker ? await evaluate(`Math.round(document.querySelector("select").getBoundingClientRect().height) + "px, font " + getComputedStyle(document.querySelector("select")).fontSize`) : "none";
		return state.startsWith("signin-code focused, font 16px") && value === "mock-code" && selects > 0 ? `${state}; code pasted and sign-in finished; ${selects} role pickers (${pickerHeight})` : `FAIL ${state} value=${value} selects=${selects}`;
	},
	/** Projects: the new-project form, brief typed by touch-focus. */
	newproject: async ({ evaluate, sleep, touch }) => {
		const name = await spot(evaluate, sleep, ".section input.ev-input");
		await touch.tap(...name);
		await sleep(300);
		const focused = await evaluate(`document.activeElement.tagName + " " + getComputedStyle(document.activeElement).fontSize`);
		const create = await evaluate(`${HELPERS} Math.round(byText("button", "Create and start").getBoundingClientRect().height)`);
		const project = await evaluate(`${HELPERS} Math.round(document.querySelector(".table-cards__primary").getBoundingClientRect().height)`);
		return focused === "INPUT 16px" ? `name field focused at 16px; "Create and start" ${create}px; project link ${project}px tall` : `FAIL focused ${focused}`;
	},
	/** Report (a real rendered report in the fixture): a swipe and the next button, by touch. */
	report: async ({ evaluate, sleep, touch }) => {
		await sleep(1500);
		const [left, top, width, height] = await evaluate(`(() => { const f = document.querySelector("iframe"); f.scrollIntoView({ block: "center" }); const r = f.getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; })()`);
		await sleep(1200);
		const hash = () => evaluate(`document.querySelector("iframe").contentWindow.location.hash`);
		const before = await hash();
		await touch.drag([left + width * 0.8, top + height * 0.45], [left + width * 0.15, top + height * 0.45]);
		await sleep(800);
		const swiped = await hash();
		const next = await evaluate(`(() => { const f = document.querySelector("iframe"); const b = f.contentDocument.getElementById("nav-next"); const fr = f.getBoundingClientRect(); const r = b.getBoundingClientRect(); return [Math.round(fr.left + r.left + r.width / 2), Math.round(fr.top + r.top + r.height / 2), Math.round(r.width), Math.round(r.height)]; })()`);
		await touch.tap(next[0], next[1]);
		await sleep(800);
		const tapped = await hash();
		return before !== swiped && swiped !== tapped ? `slide ${before} → swipe ${swiped} → next button (${next[2]}×${next[3]} px) ${tapped}` : `FAIL ${before} → ${swiped} → ${tapped}; next button ${next}`;
	},
};
