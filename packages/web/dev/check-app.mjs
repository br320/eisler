// Opens app routes in headless Chromium, saves a screenshot of each, and reports console errors, uncaught
// exceptions, failed requests and any request that leaves the server's origin.
//   node dev/check-app.mjs --url http://127.0.0.1:8090 [--theme light|dark] [--out .tmp/browser] [--size 1280x800]
//        [--wait 2500] [--steps dev/flows.mjs] name=/path[@waitMs] ...
// `--steps` names a module whose default export maps a route name to `async ({ evaluate, sleep }) => string`:
// it runs in the page after the wait and before the screenshot (clicks, typing), and its result is printed;
// a result that starts with "FAIL" fails the route.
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
const [width, height] = option("size", "1280x800").split("x").map(Number);
const settle = Number(option("wait", "2500"));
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
		await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false }, sessionId);
		await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] }, sessionId);
		await send("Page.navigate", { url: `${baseUrl}${route.path}` }, sessionId);
		await sleep(route.wait);
		const evaluate = async (expression) => {
			const answer = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }, sessionId);
			if (answer.exceptionDetails) throw new Error(answer.exceptionDetails.exception?.description ?? answer.exceptionDetails.text);
			return answer.result.value;
		};
		if (steps[route.name]) {
			const outcome = String(await steps[route.name]({ evaluate, sleep }));
			console.log(`     step: ${outcome}`);
			if (outcome.startsWith("FAIL")) problems.push(outcome);
		}
		const { result } = await send("Runtime.evaluate", { expression: "JSON.stringify({ title: document.title, path: location.pathname + location.search, text: document.body.innerText.slice(0, 160).replace(/\\s+/g, ' ') })", returnByValue: true }, sessionId);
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
