// Steps for `check-app.mjs --steps dev/flows.mjs` against `serve-fixture.ts`: the things a screenshot cannot show.
const SLUG = "usb-pd-source";

/** Page-side helpers, prepended to every expression. */
const HELPERS = `
	var byText = (selector, text) => [...document.querySelectorAll(selector)].find((element) => element.textContent.trim().includes(text));
	var type = (element, value) => {
		const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), "value").set;
		setter.call(element, value);
		element.dispatchEvent(new Event("input", { bubbles: true }));
	};
`;

export default {
	/** Stop, then Start again: the buttons work, and the events the fixture then plays arrive without a reload. */
	live: async ({ evaluate, sleep }) => {
		await evaluate(`${HELPERS} byText(".run-controls button", "Stop").click()`);
		await sleep(1500);
		const stopped = await evaluate(`document.querySelector(".topbar").innerText.replace(/\\s+/g, " ")`);
		await evaluate(`${HELPERS} byText(".run-controls button", "Start again").click()`);
		await sleep(24000);
		const text = await evaluate(`document.querySelector('[data-stage="routing"]').innerText.replace(/\\s+/g, " ")`);
		const lines = await evaluate(`document.querySelectorAll(".feed__row").length`);
		// The script ends with round 11's progress record (67 → 61 items) and round 12 starting.
		const good = /Stopped/.test(stopped) && /Generating/.test(text) && /round 12/.test(text) && /61 failing check items/.test(text) && /improving/.test(text) && lines >= 9;
		return `${good ? "" : "FAIL "}after Stop the header said "${stopped.slice(0, 50)}"; after Start again the routing row is "${text.slice(0, 120)}" with ${lines} activity lines`;
	},
	/**
	 * Against `serve-fixture.ts --reopen`: Stop, Start again; after the routing round, routing reopens placement. The
	 * reopened stage names the request, routing waits, and the activity has the harness's line.
	 */
	reopen: async ({ evaluate, sleep }) => {
		const row = (key) => `(document.querySelector('[data-stage="${key}"]')?.innerText ?? "").replace(/\\s+/g, " ")`;
		await evaluate(`${HELPERS} byText(".run-controls button", "Stop").click()`);
		await sleep(1500);
		await evaluate(`${HELPERS} byText(".run-controls button", "Start again").click()`);
		await sleep(32000);
		const routing = await evaluate(row("routing"));
		const placement = await evaluate(row("placement"));
		const harness = await evaluate(`[...document.querySelectorAll(".feed__row--harness")].map((line) => line.innerText.replace(/\\s+/g, " ")).join(" | ")`);
		await evaluate(`document.querySelector('[data-stage="placement"]').scrollIntoView({ block: "start" })`);
		await sleep(1000);
		const good = /Pending/.test(routing) && /paused at round 12/.test(routing) && /reopened placement/.test(routing) && /Reopened by routing/.test(placement) && /reopened placement/.test(harness);
		return `${good ? "" : "FAIL "}routing "${routing.slice(0, 160)}"; placement "${placement.slice(0, 110)}"; harness "${harness}"`;
	},
	/** A comment on a datasheet page from the viewer's own button: through the form, to the server, back as a pin. */
	comment: async ({ evaluate, sleep }) => {
		await evaluate(`${HELPERS} byText(".ev-viewer button", "Comment on page").click()`);
		await sleep(400);
		await evaluate(`${HELPERS} type(document.querySelector('[role="dialog"] textarea'), "Browser check: please state the airflow assumption."); `);
		await sleep(200);
		await evaluate(`${HELPERS} byText('[role="dialog"] button', "Send feedback").click()`);
		await sleep(1200);
		const listed = await evaluate(`document.querySelector(".details").innerText.includes("Browser check: please state the airflow assumption.")`);
		const stored = await evaluate(`fetch("/api/projects/${SLUG}/feedback").then((r) => r.json()).then((body) => body.feedback.filter((item) => item.text.startsWith("Browser check")).map((item) => item.id + " on " + item.target.path).join(", "))`);
		return listed && stored ? `stored as ${stored}; listed beside the viewer` : `FAIL listed=${listed} stored="${stored}"`;
	},
	/** The board's 3D variant. */
	board3d: async ({ evaluate, sleep }) => {
		await evaluate(`${HELPERS} byText(".artifacts__bar button", "3D").click()`);
		await sleep(25000);
		const kind = await evaluate(`document.querySelector(".ev-viewer")?.dataset.viewer ?? document.querySelector(".artifact-pane").innerText.slice(0, 200)`);
		return kind === "model" ? "3D model viewer shown" : `FAIL viewer is "${kind}"`;
	},
	/** "Comment on this slide" reads the slide id from the iframe's hash. */
	slide: async ({ evaluate, sleep }) => {
		await evaluate(`document.querySelector("iframe").contentWindow.location.hash = "#/board-overview"`);
		await sleep(300);
		await evaluate(`${HELPERS} byText(".page-header button", "Comment on this slide").click()`);
		await sleep(400);
		const where = await evaluate(`document.querySelector('[role="dialog"] .ev-muted').innerText`);
		// A link inside the report navigates this app without a reload.
		await evaluate(`${HELPERS} byText('[role="dialog"] button', "Cancel").click(); window.__noReload = true; document.querySelector("iframe").contentDocument.querySelector('section[id="/board-overview"] a').click()`);
		await sleep(1500);
		const after = await evaluate(`location.pathname + " noReload=" + (window.__noReload === true)`);
		return /board-overview/.test(where) && after.includes("kicad_pcb noReload=true") ? `form says "${where}"; report link opened ${after}` : `FAIL form "${where}", after link ${after}`;
	},
	/** Token mode: the first load keeps working and the token leaves the address bar. */
	token: async ({ evaluate }) => {
		const state = await evaluate(`location.pathname + location.search + " | " + document.querySelectorAll("tbody tr").length + " projects"`);
		return state.startsWith("/ | 3") ? `address bar "${state}"` : `FAIL ${state}`;
	},
	/** Token mode without the cookie: the hint, not an empty screen. */
	notoken: async ({ evaluate }) => {
		const text = await evaluate(`document.body.innerText`);
		return text.includes("Open the link with your access token") ? "token hint shown" : `FAIL page says "${text.slice(0, 200)}"`;
	},
};
