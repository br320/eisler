// Opens every gallery fixture in headless Chromium, records console errors and failed requests, and saves a
// screenshot of each. Usage (with `npm run dev -w @eisler/viewers` running, or pass --url):
//   node dev/check-gallery.mjs [--url http://localhost:5183] [--theme light|dark] [--out .tmp/gallery] [id ...]
// Exits 1 when any fixture logs an error. The "missing" fixture is expected to fail one request (its 404).
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const args = process.argv.slice(2);
const option = (name, fallback) => {
	const index = args.indexOf(`--${name}`);
	return index >= 0 ? args.splice(index, 2)[1] : fallback;
};
const baseUrl = option("url", "http://localhost:5183");
const theme = option("theme", "light");
const outDir = resolve(option("out", ".tmp/gallery"));
const chromium = process.env.CHROMIUM ?? "chromium";
const SETTLE_MS = 2500;
const SLOW = { model: 9000, gerber: 6000, mermaid: 9000, markdown: 9000, schematic: 5000 };
const ALL = ["schematic", "board", "symbol", "footprint", "gerber", "model", "pdf", "image", "markdown", "mermaid", "text", "csv", "json", "jsonl", "analysis", "download", "missing", "check", "review", "decisions"];
const ids = args.length > 0 ? args : ALL;

mkdirSync(outDir, { recursive: true });
const profile = mkdtempSync(join(outDir, "profile-"));
const browser = spawn(
	chromium,
	["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--window-size=1280,720", "--hide-scrollbars", "--enable-unsafe-swiftshader", "--use-angle=swiftshader", "--no-first-run", "about:blank"],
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

let failures = 0;
try {
	for (const id of ids) {
		const { targetId } = await send("Target.createTarget", { url: "about:blank" });
		const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
		const problems = [];
		const listener = (message) => {
			if (message.sessionId !== sessionId) return;
			const { method, params } = message;
			if (method === "Runtime.exceptionThrown") problems.push(`exception: ${params.exceptionDetails.exception?.description ?? params.exceptionDetails.text}`);
			if (method === "Runtime.consoleAPICalled" && (params.type === "error" || params.type === "warning")) {
				problems.push(`console.${params.type}: ${params.args.map((arg) => arg.value ?? arg.description ?? "").join(" ")}`);
			}
			if (method === "Log.entryAdded" && params.entry.level === "error") problems.push(`log: ${params.entry.text} ${params.entry.url ?? ""}`);
		};
		listeners.add(listener);
		for (const domain of ["Runtime", "Log", "Page"]) await send(`${domain}.enable`, {}, sessionId);
		await send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false }, sessionId);
		await send("Page.navigate", { url: `${baseUrl}/?theme=${theme}#${id}` }, sessionId);
		await sleep(SLOW[id] ?? SETTLE_MS);
		const shot = await send("Page.captureScreenshot", { format: "png" }, sessionId);
		writeFileSync(join(outDir, `${id}-${theme}.png`), Buffer.from(shot.data, "base64"));
		listeners.delete(listener);
		await send("Target.closeTarget", { targetId });
		const expected = id === "missing" ? problems.filter((problem) => !/404|does-not-exist/.test(problem)) : problems;
		if (expected.length > 0) failures += 1;
		console.log(`${expected.length === 0 ? "ok  " : "FAIL"} ${id}${problems.length > 0 ? `\n     ${problems.join("\n     ")}` : ""}`);
	}
} finally {
	socket.close();
	browser.kill();
	await sleep(300);
	rmSync(profile, { recursive: true, force: true });
}
console.log(failures === 0 ? `All ${ids.length} fixtures rendered without console errors (${theme} theme). Screenshots: ${outDir}` : `${failures} fixture(s) logged errors.`);
process.exit(failures === 0 ? 0 : 1);
