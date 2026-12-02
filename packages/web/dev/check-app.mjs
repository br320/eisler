// Opens app routes in headless Chromium, saves a screenshot of each, and reports console errors, uncaught
// exceptions, failed requests and any request that leaves the server's origin.
//   node dev/check-app.mjs --url http://127.0.0.1:8090 [--theme light|dark] [--out .tmp/browser] [--size 1280x800]
//        [--wait 2500] [--full] [--scale n] [--steps dev/flows.mjs] [--device phone|small|landscape|tablet|keyboard|desktop] name=/path[@waitMs] ...
// `--device` emulates a touch device (touch events, `pointer: coarse`, deviceScaleFactor 3; tablet 2) at the
// preset's size instead of `--size`, and fails a route whose page scrolls horizontally (or whose document, rather
// than the content area, scrolls at all).
// `--steps` names a module whose default export maps a route name to `async ({ evaluate, sleep }) => string`:
// it runs in the page after the wait and before the screenshot (clicks, typing), and its result is printed;
// a result that starts with "FAIL" fails the route. Steps also get `touch` (tap, longPress, drag, pinch,
// doubleTap in CSS pixels of the viewport, dispatched as real touch events) and `send` (raw DevTools call).
// Exits 1 when a route logs an error or makes an off-origin request.
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const args = process.argv.slice(2);
const option = (name, fallback) => {
	const index = args.indexOf(`--${name}`);
	return index >= 0 ? args.splice(index, 2)[1] : fallback;
};
const baseUrl = option("url", "http://127.0.0.1:8090");
const theme = option("theme", "light");
const outDir = resolve(option("out", ".tmp/browser"));
const DEVICES = {
	phone: { width: 390, height: 844, scale: 3, touch: true },
	small: { width: 360, height: 740, scale: 3, touch: true },
	landscape: { width: 844, height: 390, scale: 3, touch: true },
	tablet: { width: 820, height: 1180, scale: 2, touch: true },
	// A 390-px phone with the on-screen keyboard open, as Chrome on Android lays it out (interactive-widget=resizes-content).
	keyboard: { width: 390, height: 470, scale: 3, touch: true },
	desktop: { width: 1440, height: 900, scale: 1, touch: false },
};
const deviceName = option("device");
const scaleOverride = option("scale");
const device = deviceName ? { ...DEVICES[deviceName], ...(scaleOverride ? { scale: Number(scaleOverride) } : {}) } : undefined;
if (deviceName && !DEVICES[deviceName]) throw new Error(`unknown --device ${deviceName}; one of ${Object.keys(DEVICES).join(", ")}`);
const [width, height] = device ? [device.width, device.height] : option("size", "1280x800").split("x").map(Number);
const settle = Number(option("wait", "2500"));
// --full: after the checks, grow the viewport to the content's whole height so the screenshot shows the full page.
const fullIndex = args.indexOf("--full");
const full = fullIndex >= 0;
if (full) args.splice(fullIndex, 1);
const stepsFile = option("steps");
const steps = stepsFile ? (await import(pathToFileURL(resolve(stepsFile)).href)).default : {};
const chromium = process.env.CHROMIUM ?? "chromium";
const routes = args.map((arg) => {
	const name = arg.slice(0, arg.indexOf("="));
	const [path, wait] = arg.slice(arg.indexOf("=") + 1).split("@");
	return { name, path, wait: wait ? Number(wait) : settle };
});
if (routes.length === 0) routes.push({ name: "projects", path: "/", wait: settle });

mkdirSync(outDir, { recursive: true });
const profile = mkdtempSync(join(outDir, "profile-"));
const browser = spawn(
	chromium,
	["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, `--window-size=${width},${height}`, "--hide-scrollbars", "--enable-unsafe-swiftshader", "--use-angle=swiftshader", "--no-first-run", "about:blank"],
	{ stdio: ["ignore", "ignore", "pipe"] },
);
const endpoint = await new Promise((resolveEndpoint, reject) => {
	let buffer = "";
	browser.stderr.on("data", (chunk) => {
		buffer += chunk;
		const match = /DevTools listening on (ws:\/\/\S+)/.exec(buffer);
		if (match) resolveEndpoint(match[1]);
	});
	browser.on("exit", (code) => reject(new Error(`chromium exited (${code}) before DevTools was ready:\n${buffer}`)));
});

const socket = new WebSocket(endpoint);
await new Promise((ready) => socket.addEventListener("open", ready, { once: true }));
let nextId = 0;
const pending = new Map();
const listeners = new Set();
socket.addEventListener("message", (event) => {
	const message = JSON.parse(event.data);
	if (message.id && pending.has(message.id)) {
		const { resolveCall, rejectCall } = pending.get(message.id);
		pending.delete(message.id);
		if (message.error) rejectCall(new Error(message.error.message));
		else resolveCall(message.result);
	} else for (const listener of listeners) listener(message);
});
const send = (method, params = {}, sessionId) =>
	new Promise((resolveCall, rejectCall) => {
		nextId += 1;
		pending.set(nextId, { resolveCall, rejectCall });
		socket.send(JSON.stringify({ id: nextId, method, params, sessionId }));
	});
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const origin = new URL(baseUrl).origin;

/** Empty when the page does not scroll sideways; otherwise the widest offenders. */
const OVERFLOW_PROBE = `(() => {
	const root = document.scrollingElement;
	const wide = root.scrollWidth - root.clientWidth;
	const main = document.querySelector(".content");
	const inner = main ? main.scrollWidth - main.clientWidth : 0;
	const tall = root.scrollHeight - root.clientHeight;
	if (tall > 0) return "the document itself scrolls " + tall + " px (only .content should)";
	if (wide <= 0 && inner <= 0) return "";
	const limit = window.innerWidth;
	const offenders = [...document.querySelectorAll("body *")].filter((el) => el.getBoundingClientRect().right > limit + 1 && getComputedStyle(el).position !== "fixed").slice(0, 4).map((el) => el.tagName.toLowerCase() + "." + [...el.classList].join(".") + " right=" + Math.round(el.getBoundingClientRect().right));
	return "page " + wide + " px, content " + inner + " px; " + offenders.join(", ");
})()`;

/** Touch gestures as the browser's touch pipeline sees them (pointerType "touch"). */
function touchHelpers(dispatch) {
	const at = (points) => points.map(([x, y], id) => ({ x, y, id, radiusX: 4, radiusY: 4, force: 1 }));
	const move = async (from, to, steps = 8) => {
		for (let step = 1; step <= steps; step += 1) {
			const t = step / steps;
			await dispatch({ type: "touchMove", touchPoints: at(from.map(([x, y], index) => [x + (to[index][0] - x) * t, y + (to[index][1] - y) * t])) });
			await sleep(16);
		}
	};
	return {
		tap: async (x, y) => {
			await dispatch({ type: "touchStart", touchPoints: at([[x, y]]) });
			await sleep(40);
			await dispatch({ type: "touchEnd", touchPoints: [] });
		},
		doubleTap: async (x, y) => {
			for (let i = 0; i < 2; i += 1) {
				await dispatch({ type: "touchStart", touchPoints: at([[x, y]]) });
				await sleep(40);
				await dispatch({ type: "touchEnd", touchPoints: [] });
				await sleep(90);
			}
		},
		longPress: async (x, y, ms = 700) => {
			await dispatch({ type: "touchStart", touchPoints: at([[x, y]]) });
			await sleep(ms);
			await dispatch({ type: "touchEnd", touchPoints: [] });
		},
		drag: async (from, to) => {
			await dispatch({ type: "touchStart", touchPoints: at([from]) });
			await move([from], [to]);
			await dispatch({ type: "touchEnd", touchPoints: [] });
		},
		/** Two fingers from `a`/`b` to `a2`/`b2`. */
		pinch: async (a, b, a2, b2) => {
			await dispatch({ type: "touchStart", touchPoints: at([a, b]) });
			await move([a, b], [a2, b2], 10);
			await dispatch({ type: "touchEnd", touchPoints: [] });
		},
	};
}

let failures = 0;
try {
	for (const route of routes) {
		const { targetId } = await send("Target.createTarget", { url: "about:blank" });
		const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
		const problems = [];
		const offOrigin = new Set();
		const listener = (message) => {
			if (message.sessionId !== sessionId) return;
			const { method, params } = message;
			if (method === "Runtime.exceptionThrown") problems.push(`exception: ${params.exceptionDetails.exception?.description ?? params.exceptionDetails.text}`);
			if (method === "Runtime.consoleAPICalled" && (params.type === "error" || params.type === "warning")) problems.push(`console.${params.type}: ${params.args.map((arg) => arg.value ?? arg.description ?? "").join(" ")}`);
			if (method === "Log.entryAdded" && params.entry.level === "error") problems.push(`log: ${params.entry.text} ${params.entry.url ?? ""}`);
			if (method === "Network.requestWillBeSent") {
				const url = params.request.url;
				if (/^https?:/.test(url) && new URL(url).origin !== origin) offOrigin.add(url);
			}
		};
		listeners.add(listener);
		for (const domain of ["Runtime", "Log", "Page", "Network"]) await send(`${domain}.enable`, {}, sessionId);
		await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: device?.scale ?? 1, mobile: device?.touch ?? false, screenOrientation: width > height ? { type: "landscapePrimary", angle: 90 } : { type: "portraitPrimary", angle: 0 } }, sessionId);
		if (device?.touch) {
			await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 }, sessionId);
			await send("Emulation.setEmitTouchEventsForMouse", { enabled: true, configuration: "mobile" }, sessionId);
		}
		await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] }, sessionId);
		await send("Page.navigate", { url: `${baseUrl}${route.path}` }, sessionId);
		await sleep(route.wait);
		const evaluate = async (expression) => {
			const answer = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }, sessionId);
			if (answer.exceptionDetails) throw new Error(answer.exceptionDetails.exception?.description ?? answer.exceptionDetails.text);
			return answer.result.value;
		};
		const touch = touchHelpers((params) => send("Input.dispatchTouchEvent", params, sessionId));
		// "21-gate-change" runs the step "gate-change": a numeric prefix only orders the screenshots.
		const step = steps[route.name] ?? steps[route.name.replace(/^\d+-/, "")];
		if (step) {
			const outcome = String(await step({ evaluate, sleep, touch, send: (method, params) => send(method, params, sessionId) }));
			console.log(`     step: ${outcome}`);
			if (outcome.startsWith("FAIL")) problems.push(outcome);
		}
		const { result } = await send("Runtime.evaluate", { expression: "JSON.stringify({ title: document.title, path: location.pathname + location.search, text: document.body.innerText.slice(0, 160).replace(/\\s+/g, ' ') })", returnByValue: true }, sessionId);
		if (device?.touch) {
			const wide = await evaluate(OVERFLOW_PROBE);
			if (wide) problems.push(`page scroll: ${wide}`);
		}
		if (full) {
			const tall = await evaluate(`(() => { const c = document.querySelector(".content"); return c ? Math.ceil(c.scrollHeight + c.getBoundingClientRect().top) : document.body.scrollHeight; })()`);
			await send("Emulation.setDeviceMetricsOverride", { width, height: Math.min(Math.max(tall, height), 16000), deviceScaleFactor: Math.min(device?.scale ?? 1, 2), mobile: device?.touch ?? false }, sessionId);
			await sleep(800);
		}
		const shot = await send("Page.captureScreenshot", { format: "png" }, sessionId);
		const file = join(outDir, `${route.name}-${theme}.png`);
		writeFileSync(file, Buffer.from(shot.data, "base64"));
		for (const url of offOrigin) problems.push(`off-origin request: ${url}`);
		if (problems.length > 0) failures += 1;
		console.log(`${problems.length === 0 ? "ok  " : "FAIL"} ${route.name} ${result.value}`);
		for (const problem of problems) console.log(`     ${problem}`);
		listeners.delete(listener);
		await send("Target.closeTarget", { targetId });
	}
} finally {
	socket.close();
	browser.kill();
	await sleep(300);
	rmSync(profile, { recursive: true, force: true });
}
console.log(`${routes.length - failures}/${routes.length} routes clean; screenshots in ${outDir}`);
process.exit(failures === 0 ? 0 : 1);
