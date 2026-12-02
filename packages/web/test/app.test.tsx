// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Anchor, RunEvent } from "@eisler/contracts";
import type { ViewerProps } from "@eisler/viewers";
import { App } from "../src/App.js";
import { MockBackend, type MockRequest } from "../src/mock/backend.js";
import * as data from "../src/mock/data.js";
import { installMock } from "../src/mock/install.js";
import { navigate } from "../src/router.js";
import { foldGate } from "../src/gatefold.js";
import { feedRows, mainArtifact } from "../src/screens/Run.js";
import { ProjectStore, type ActivityItem } from "../src/store.js";

const PICKED: Anchor = { kind: "point", x: 12.5, y: 30, sheet: "/" };

/** A viewer that shows what the app hands it and lets a test "pick" a place, without any drawing. */
vi.mock("@eisler/viewers", async (original) => ({
	...(await original<typeof import("@eisler/viewers")>()),
	ArtifactViewer: (props: ViewerProps) => (
		<div data-testid="viewer" data-focus={JSON.stringify(props.focus ?? null)} data-token={String(props.focusToken)}>
			<button type="button" onClick={() => props.onAnchor?.(PICKED)}>
				pick a point
			</button>
			<ol data-testid="pins">
				{(props.markers ?? []).map((marker) => (
					<li key={marker.id}>
						{marker.kind}: {marker.label}
					</li>
				))}
			</ol>
		</div>
	),
}));

let backend: MockBackend;
let uninstall: () => void;

function open(path: string): void {
	navigate(path);
	render(<App />);
}

const bodyOf = (request: MockRequest | undefined): unknown => request?.body;
const PROJECT = `/projects/${data.SLUG}`;

beforeEach(() => {
	// Node's own experimental `localStorage` global shadows happy-dom's; give the app a working one.
	const stored = new Map<string, string>();
	Object.defineProperty(window, "localStorage", {
		value: { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => void stored.set(key, value), removeItem: (key: string) => void stored.delete(key) },
		configurable: true,
	});
	backend = new MockBackend();
	uninstall = installMock(backend);
});

afterEach(() => {
	cleanup();
	uninstall();
});

describe("projects", () => {
	it("creates a project and opens its run", async () => {
		open("/");
		fireEvent.change(await screen.findByLabelText("Name"), { target: { value: "Bench Meter" } });
		fireEvent.change(screen.getByLabelText(/^Brief/), { target: { value: "something like a USB power meter" } });
		fireEvent.click(screen.getByRole("button", { name: "Create and start" }));
		await screen.findByRole("heading", { name: "Overview" });
		expect(bodyOf(backend.last("POST", "/api/projects"))).toEqual({ name: "Bench Meter", brief: "something like a USB power meter", start: true });
		expect(window.location.pathname).toBe("/projects/bench-meter");
	});

	it("says so when the project was created but its run did not start, and reports why on Start", async () => {
		backend.failNextStart = true;
		open("/");
		fireEvent.change(await screen.findByLabelText("Name"), { target: { value: "Bench Meter" } });
		fireEvent.change(screen.getByLabelText(/^Brief/), { target: { value: "a brief" } });
		fireEvent.click(screen.getByRole("button", { name: "Create and start" }));
		await screen.findByText(/was created, but its run did not start/);
		expect(window.location.pathname).toBe("/");
		fireEvent.click(screen.getByRole("button", { name: "Start" }));
		await screen.findByText("No model provider is configured for the role generator");
	});
});

describe("models", () => {
	it("leads from the not-configured notice to the sign-in, shows the link and the code field, and ends signed in", async () => {
		backend.requireSignIn = true;
		open("/");
		expect(await screen.findByText(/Models are not configured, so a design run cannot start/)).toBeTruthy();
		expect((screen.getByRole("button", { name: "Create and start" }) as HTMLButtonElement).disabled).toBe(true);
		fireEvent.click(screen.getByRole("link", { name: "Set up models" }));

		fireEvent.click(await screen.findByRole("button", { name: "Sign in with Claude" }));
		const link = (await screen.findByRole("link", { name: /Open the Claude sign-in page/ })) as HTMLAnchorElement;
		expect(link.href).toBe("https://claude.ai/oauth/authorize?mock=1");
		expect(link.target).toBe("_blank");
		expect(link.rel).toContain("noopener");

		// A wrong code is refused in the server's words and the code is gone from the page.
		const field = screen.getByLabelText(/Paste the code the page shows/) as HTMLInputElement;
		fireEvent.change(field, { target: { value: "wrong" } });
		fireEvent.click(screen.getByRole("button", { name: "Finish sign-in" }));
		expect(await screen.findByText(/did not accept the code/)).toBeTruthy();
		expect(field.value).toBe("");
		fireEvent.click(screen.getByRole("button", { name: "Start again" }));

		fireEvent.click(await screen.findByRole("button", { name: "Sign in with Claude" }));
		fireEvent.change(await screen.findByLabelText(/Paste the code the page shows/), { target: { value: backend.signInCode } });
		fireEvent.click(screen.getByRole("button", { name: "Finish sign-in" }));
		expect(await screen.findByText("Design runs can start")).toBeTruthy();
		expect(screen.getByText(/Eisler uses your/).textContent).toContain("Claude subscription");
		expect(screen.getByRole("button", { name: "Sign out" })).toBeTruthy();
		const requests = backend.requests.filter((request) => request.path.startsWith("/api/models/login/") && request.method === "POST");
		expect(bodyOf(requests.at(-1))).toEqual({ code: backend.signInCode });

		// Every role starts on the first (most capable) model; one is changed and saved.
		const picker = screen.getByLabelText("Model for Blind critic") as HTMLSelectElement;
		await waitFor(() => expect(picker.value).toBe("anthropic/mock-large-2"));
		fireEvent.change(picker, { target: { value: "anthropic/mock-small-1" } });
		fireEvent.click(screen.getByRole("button", { name: "Save" }));
		await screen.findByText(/Saved\. New work uses these models/);
		expect((bodyOf(backend.last("PUT", "/api/models/roles")) as { roles: Record<string, { modelId: string }> }).roles["blind-critic"]?.modelId).toBe("mock-small-1");
	});
});

describe("overview and stage pages", () => {
	it("gives one row per stage whose numbers open the stage's tabs, and a stage page with its round's checks", async () => {
		open(PROJECT);
		const stages = await screen.findByRole("list", { name: "Stages" });
		const row = stages.querySelector<HTMLElement>('[data-stage="routing"]') ?? expect.fail("no routing row");
		const failing = within(row).getByRole("link", { name: /1\s*checks failing/ });
		expect(failing.getAttribute("href")).toBe(`${PROJECT}/stages/routing/checks`);
		expect(within(row).getByRole("link", { name: /2\s*blocking/ }).getAttribute("href")).toBe(`${PROJECT}/stages/routing/reviews`);

		fireEvent.click(failing);
		await screen.findByRole("heading", { level: 1, name: "Routing" });
		const tabs = screen.getByRole("navigation", { name: "Stage sections" });
		expect(within(tabs).getByRole("link", { name: /Checks/ }).getAttribute("aria-current")).toBe("page");
		// The latest round is shown; failing checks first and open.
		expect(await screen.findByText(/checks fail\. Deterministic checks run before any critic\./)).toBeTruthy();
		fireEvent.click(within(tabs).getByRole("link", { name: /Reviews/ }));
		expect(window.location.pathname).toBe(`${PROJECT}/stages/routing/reviews`);
	});
});

describe("gate cards", () => {
	it("folds an assumption or risk into the decision it shares decision-log entries with, and leaves the rest loose", () => {
		const item = (id: string, kind: string, decisionIds: string[], feature?: string) => ({ id, kind, title: id, proposal: "", decisionIds, ...(feature ? { feature } : {}) }) as unknown as Parameters<typeof foldGate>[0][number];
		const folded = foldGate([
			item("G-STACKUP", "decision", ["D-1", "D-2", "D-3"], "mech"),
			item("G-BUDGET", "budget", ["D-3", "D-9"]),
			item("G-RISK-THERMAL", "risk", ["D-2", "D-3"]),
			item("G-A-ENV", "assumption", ["D-3"]),
			item("G-RISK-EMC", "risk", ["D-7"]),
		]);
		expect(folded.cards.map((card) => [card.item.id, card.related.map((entry) => entry.id)])).toEqual([
			["G-STACKUP", ["G-RISK-THERMAL", "G-A-ENV"]],
			["G-BUDGET", []],
		]);
		expect(folded.loose.map((entry) => entry.id)).toEqual(["G-RISK-EMC"]);
	});
});

describe("run", () => {
	it("updates the timeline from the event stream and shows an owner-accepted stage as such", async () => {
		open(`${PROJECT}/live`);
		const stages = await screen.findByRole("list", { name: "Stages" });
		const row = (key: string): HTMLElement => stages.querySelector<HTMLElement>(`[data-stage="${key}"]`) ?? expect.fail(`no row for ${key}`);
		expect(within(row("pcb-setup")).getByText("Accepted by owner")).toBeTruthy();
		expect(within(row("library")).getByText("Passed")).toBeTruthy();
		expect(within(row("placement")).getByText("Passed")).toBeTruthy();
		expect(within(row("routing")).getByText("Reviewing")).toBeTruthy();
		expect(within(row("release")).getByText("Pending")).toBeTruthy();
		// Rounds have no cap; the stalled figure, its best round and what the harness did about the stall.
		expect(within(row("routing")).getByText("round 10")).toBeTruthy();
		expect(within(row("routing")).getByText("67 failing check items")).toBeTruthy();
		expect(within(row("routing")).getByText("best so far (round 9)")).toBeTruthy();
		expect(within(row("routing")).getByText("flat: nothing changed")).toBeTruthy();
		expect(within(row("routing")).getByText("critics diagnosing")).toBeTruthy();
		expect(within(row("routing")).getByRole("img", { name: /per round, oldest first: 201, 161, .*, 67, 67$/ })).toBeTruthy();

		for (const event of data.script) backend.emit(data.SLUG, event);
		await waitFor(() => expect(within(row("routing")).getByText("Generating")).toBeTruthy());
		expect(within(row("routing")).getByText("round 12")).toBeTruthy();
		expect(within(row("routing")).getByText("61 failing check items")).toBeTruthy();
		expect(within(row("routing")).getByText("improving")).toBeTruthy();
		expect(within(row("routing")).queryByText("critics diagnosing")).toBeNull();
		// Activity: the generator's failed tool call is one line, marked as failed.
		const feed = await screen.findByRole("log", { name: "Agent activity" });
		await waitFor(() => expect(within(feed).getByText(/clearance violation near U2 pad 3 — failed/)).toBeTruthy());
		expect(within(feed).getAllByText("pcb_route_track")).toHaveLength(2);
		// A tap on a row shows its whole text (a phone has no hover for the tooltip).
		fireEvent.click(within(feed).getByText(/clearance violation near U2 pad 3 — failed/).closest("button") ?? expect.fail("feed row is not a button"));
		expect((await screen.findByRole("status", { name: "Full text of the selected step" })).textContent).toMatch(/pcb_route_track — .*clearance violation near U2 pad 3 \(failed\)/);

		const routing = data.runStages.find((stage) => stage.key === "routing");
		backend.emit(data.SLUG, { type: "stage", stage: { ...routing!, status: "passed", iteration: 12 } } satisfies RunEvent);
		await waitFor(() => expect(within(row("routing")).getByText("Passed")).toBeTruthy());
		expect(within(row("routing")).getByText("12 rounds")).toBeTruthy();
	});

	it("shows a stage reopened by a later one, the later one waiting, and what the harness did in the activity", async () => {
		open(`${PROJECT}/live`);
		const stages = await screen.findByRole("list", { name: "Stages" });
		const row = (key: string): HTMLElement => stages.querySelector<HTMLElement>(`[data-stage="${key}"]`) ?? expect.fail(`no row for ${key}`);
		await within(row("routing")).findByText("Reviewing");
		for (const event of [...data.script, ...data.reopenScript]) backend.emit(data.SLUG, event);

		await waitFor(() => expect(within(row("routing")).getByText("Pending")).toBeTruthy());
		expect(within(row("routing")).getByText("paused at round 12")).toBeTruthy();
		expect(within(row("routing")).getByText("reopened placement")).toBeTruthy();
		expect(within(row("routing")).getByText("Waiting: it asked for placement to change, and resumes after it.")).toBeTruthy();
		expect(within(row("placement")).getByText("Generating")).toBeTruthy();
		expect(within(row("placement")).getByText("Reopened by routing: Move U3 2 mm towards the board edge; Rotate C21 by 90°")).toBeTruthy();

		// A stall answered by the harness is a line of its own too.
		const stall = { ...data.round11, iteration: 13, kind: "review", defects: 1, best: 1, class: "churning", action: "change-method", recurring: [{ issue: "blind:10:B1", rounds: 2 }] } as const;
		backend.emit(data.SLUG, { type: "progress", record: stall } satisfies RunEvent);
		const feed = await screen.findByRole("log", { name: "Agent activity" });
		await waitFor(() => expect(within(feed).getByText("Routing reopened placement: Move U3 2 mm towards the board edge; Rotate C21 by 90°")).toBeTruthy());
		await waitFor(() => expect(within(feed).getByText(/^Routing, round 13: 1 open blocking issue, flat: churning → change of method; .*blind critic's B1 \(round 10\), 2 rounds$/)).toBeTruthy());
		// Only with every conversation shown: the harness belongs to none of them.
		fireEvent.click(within(screen.getByRole("tablist", { name: "Conversation" })).getByRole("tab", { name: "Generator #22" }));
		expect(within(feed).queryByText(/reopened placement/)).toBeNull();
	});

	it("shows what an agent is doing from the run state it loads and from live events, with no activity arriving", async () => {
		const since = new Date(Date.now() - 95_000).toISOString();
		const thinking = { conversationId: 22, role: "generator", stageKey: "routing", phase: "thinking", since, lastActivityAt: new Date().toISOString(), thinking: "Weighing the return path of the VBUS loop", thinkingChars: 12_400 } as const;
		// As after a reload or a restart of the service: the first state already says an answer is streaming.
		backend.setRun(data.SLUG, { ...backend.run(data.SLUG), live: [thinking], lastActivityAt: thinking.lastActivityAt });
		open(`${PROJECT}/live`);
		const now = await screen.findByRole("status", { name: "What the agents are doing now" });
		expect(within(now).getByText("Thinking")).toBeTruthy();
		expect(within(now).getByText(/for 1 min 3\d s/)).toBeTruthy();
		expect(within(now).getByText(/Weighing the return path/)).toBeTruthy();
		expect(within(now).getByText(/12,400 characters so far, the end shown/)).toBeTruthy();

		backend.emit(data.SLUG, { type: "live", live: { ...thinking, phase: "tool", tools: [{ name: "pcb_route_track", status: "running" }], thinking: undefined, thinkingChars: undefined } } satisfies RunEvent);
		await waitFor(() => expect(within(now).getByText("Running pcb_route_track")).toBeTruthy());
		expect(within(now).queryByText(/Weighing the return path/)).toBeNull();

		// Output that stopped arriving is not shown as busy.
		backend.emit(data.SLUG, { type: "live", live: { ...thinking, lastActivityAt: new Date(Date.now() - 400_000).toISOString() } } satisfies RunEvent);
		await waitFor(() => expect(now.querySelector('[data-live-tone="silent"]')).toBeTruthy());

		backend.emit(data.SLUG, { type: "live", live: { ...thinking, phase: "idle" } } satisfies RunEvent);
		await waitFor(() => expect(within(now).getByText(/No model request or tool is running/)).toBeTruthy());
	});

	it.each([
		["Retry with guidance", "retry"],
		["Accept as is", "accept-as-is"],
		["Stop the run", "stop"],
	] as const)("the escalation window sends “%s”", async (button, action) => {
		open("/projects/led-driver/live");
		const dialog = await screen.findByRole("dialog");
		expect(within(dialog).getByText(/reached the cost limit set for it/)).toBeTruthy();
		expect(within(dialog).getByText(data.escalation.summary)).toBeTruthy();
		fireEvent.change(within(dialog).getByLabelText(/^Guidance for the generator/), { target: { value: "move the connector 2 mm" } });
		fireEvent.click(within(dialog).getByRole("button", { name: button }));
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		expect(bodyOf(backend.last("POST", "/api/projects/led-driver/escalation"))).toEqual({ escalationId: "ESC-0001", action, note: "move the connector 2 mm" });
	});

	it("still shows an escalation of a run recorded when stages had a round limit", async () => {
		backend.setRun("led-driver", { ...backend.run("led-driver"), escalation: data.oldEscalation });
		open("/projects/led-driver/live");
		const dialog = await screen.findByRole("dialog");
		expect(within(dialog).getByText("iteration-limit")).toBeTruthy();
		expect(within(dialog).getByText(/used every review round an older run allowed/)).toBeTruthy();
		expect(within(dialog).getByText(data.oldEscalation.summary)).toBeTruthy();
		expect(document.querySelector(".banner--warning")?.textContent).toMatch(/cannot go on by itself and waits for you/);
	});
});

describe("library items that need an in-person check", () => {
	it("lists them on the stage's checks tab, and marks them in a failing status check instead of offering a waiver", async () => {
		// As `verification.status` reports them: an unsettled item is a warning, an unverified one an error.
		const below = (name: string, kind: "footprint" | "symbol", path: string, unsettledIds?: string[]) => ({
			issue: { code: unsettledIds ? "unsettled" : "below-minimum-status", severity: unsettledIds ? "warning" : "error", message: `${kind} ${name} is draft, below the required datasheet-verified`, at: { path: `library:${path}` } },
			item: { kind, name, contentHash: data.statusReport.unsettled?.[0]?.contentHash, status: "draft", ...(unsettledIds ? { unsettled: unsettledIds } : {}) },
		});
		const unsettled = below("L_Coilcraft_XAL7070", "footprint", "footprints/eisler.pretty/L_Coilcraft_XAL7070.kicad_mod", ["footprint.pin1"]);
		const other = below("XT30", "symbol", "symbols/XT30.kicad_sym");
		const failing = { ...data.checks[0]!.result, checkId: "verification.status", stageKey: "routing", iteration: 10, title: "Library release status", summary: "2 problem(s)", issues: [unsettled.issue, other.issue], data: { belowMinimum: [unsettled.item, other.item] } };
		backend.overrides.push((request) => (request.path.endsWith("/checks") ? { status: 200, body: { results: [{ stageKey: "routing", iteration: 10, result: failing }] } } : undefined));
		open(`${PROJECT}/stages/routing/checks`);

		const listed = (await screen.findByRole("heading", { name: /Needs an in-person check/ }, { timeout: 3000 })).closest("section") ?? expect.fail("no section");
		expect(within(listed).getByText("footprint.pin1")).toBeTruthy();
		expect(within(listed).getByText(data.inductorPin1.reason)).toBeTruthy();
		expect(within(listed).getByRole("link", { name: /Footprint L_Coilcraft_XAL7070/ }).getAttribute("href")).toBe("/library/items/footprint/L_Coilcraft_XAL7070");

		const items = (await screen.findByText("Library items below the minimum status")).closest(".waivers") ?? expect.fail("no waiver panel");
		const row = (name: string): HTMLElement => [...items.querySelectorAll<HTMLElement>(".waiver")].find((entry) => entry.textContent?.includes(name)) ?? expect.fail(`no row for ${name}`);
		expect(within(row("L_Coilcraft_XAL7070")).getByText("needs an in-person check")).toBeTruthy();
		expect(within(row("L_Coilcraft_XAL7070")).getByText(data.inductorPin1.reason)).toBeTruthy();
		expect(within(row("L_Coilcraft_XAL7070")).queryByRole("button")).toBeNull();
		expect(within(row("XT30")).getByRole("button", { name: "Accept for this design…" })).toBeTruthy();
	});

	it("shows the item's unsettled check, and the verification that recorded it, on the item page", async () => {
		open("/library/items/footprint/L_Coilcraft_XAL7070");
		await screen.findByText("verification unsettled");
		expect(screen.getAllByText("needs an in-person check").length).toBeGreaterThan(0);
		expect(screen.getAllByText(data.inductorPin1.reason).length).toBe(2); // the status list and the record's observation
		expect(screen.getByText("in person")).toBeTruthy();
	});
});

describe("metrics", () => {
	it("shows cache tokens, the progress per round, stall actions and compactions", async () => {
		open(`${PROJECT}/metrics`);
		const table = await screen.findByRole("table");
		for (const heading of ["Rounds", "Progress", "Tokens", "Stall actions", "Compactions"]) expect(within(table).getByRole("columnheader", { name: heading })).toBeTruthy();
		const library = within(table).getByText("Library").closest("tr") ?? expect.fail("no library row");
		expect(within(library).getByText("9 → 0")).toBeTruthy();
		expect(within(library).getByText("cache 432 k read · 92 k written")).toBeTruthy();
		expect(within(library).getByRole("img", { name: /oldest first: 9, 4, 4, 0$/ })).toBeTruthy();
	});
});

describe("superseded screens", () => {
	it("sends the old checks and reviews address to the overview, whose rows open each stage's checks", async () => {
		open(`${PROJECT}/reviews`);
		await waitFor(() => expect(window.location.pathname).toBe(PROJECT));
		expect(screen.queryByRole("link", { name: "Checks and reviews" })).toBeNull();
	});
});

describe("unknown project", () => {
	it("says there is no such project and offers none of its screens", async () => {
		open("/projects/nope");
		await screen.findByText('There is no project "nope"');
		const rail = screen.getByRole("navigation", { name: "Main" });
		expect(within(rail).getByText("Projects")).toBeTruthy();
		expect(within(rail).queryByText("Gate")).toBeNull();
	});
});

describe("run helpers", () => {
	it("pairs parallel calls of one tool with their own ends", () => {
		const call = (seq: number, kind: "tool-start" | "tool-end", summary: string, isError = false): ActivityItem => ({
			seq,
			at: "2026-11-28T10:00:00Z",
			conversationId: 7,
			role: "generator",
			stageKey: "routing",
			kind,
			tool: { name: "pcb_route_track", summary, ...(kind === "tool-end" ? { isError } : {}) },
		});
		const rows = feedRows([call(1, "tool-start", "A"), call(2, "tool-start", "B"), call(3, "tool-end", "A failed", true), call(4, "tool-end", "B done")], undefined);
		expect(rows.filter((row) => row.kind === "tool").map((row) => (row.kind === "tool" ? [row.summary, row.state] : []))).toEqual([
			["A failed", "error"],
			["B done", "done"],
		]);
	});

	it("comments on the stage's real main artifact", () => {
		const stage = (id: "schematic" | "release" | "gate", artifacts: { pattern: string; kind: "other" | "schematic" | "release-manifest" | "gate-package" }[]) => ({
			stage: id,
			title: id,
			artifacts: artifacts.map((artifact) => ({ ...artifact, description: "" })),
			checks: [],
			critics: [],
		});
		const requirements = [
			stage("gate", [{ pattern: "gate/decision.json", kind: "gate-package" }]),
			stage("schematic", [
				{ pattern: "kicad/{slug}.kicad_pro", kind: "other" },
				{ pattern: "kicad/{slug}.kicad_sch", kind: "schematic" },
			]),
			stage("release", [
				{ pattern: "release/*/manifest.json", kind: "release-manifest" },
				{ pattern: "release/*/status-report.json", kind: "other" },
			]),
		];
		const at = (current: string) => ({ ...backend.run(data.SLUG), currentStage: current, stages: requirements.map((entry) => ({ ...data.runStages[0]!, key: entry.stage, stage: entry.stage })) });
		const entry = (path: string, updatedAt: string) => ({ path, kind: "release-manifest" as const, title: path, updatedAt });
		expect(mainArtifact(requirements, at("schematic"), "psu")?.path).toBe("kicad/psu.kicad_sch");
		expect(mainArtifact(requirements, at("gate"), "psu")?.path).toBe("gate/package.json");
		expect(mainArtifact(requirements, at("release"), "psu")).toBeUndefined();
		const existing = [entry("release/A/manifest.json", "2026-11-01T00:00:00Z"), entry("release/B/manifest.json", "2026-11-02T00:00:00Z"), entry("release/B/gerbers/x.gbr", "2026-11-03T00:00:00Z")];
		expect(mainArtifact(requirements, at("release"), "psu", existing)?.path).toBe("release/B/manifest.json");
	});
});

describe("event stream", () => {
	it("reopens the stream after the server answered it with an error, and refetches what it may have missed", async () => {
		const sources: { readyState: number; onerror: ((event: Event) => void) | null }[] = [];
		const Mock = globalThis.EventSource;
		class Recording extends (Mock as unknown as new (url: string) => EventSource) {
			constructor(url: string) {
				super(url);
				sources.push(this as unknown as (typeof sources)[number]);
			}
		}
		globalThis.EventSource = Recording as unknown as typeof EventSource;
		vi.useFakeTimers();
		const store = new ProjectStore(data.SLUG);
		try {
			store.open();
			await vi.advanceTimersByTimeAsync(0);
			expect(store.getSnapshot().connection).toBe("live");
			// What a browser does on a non-200 answer: one error, stream closed for good.
			sources[0]!.readyState = 2;
			sources[0]!.onerror?.(new Event("error"));
			expect(store.getSnapshot().connection).toBe("reconnecting");
			await vi.advanceTimersByTimeAsync(2_100);
			expect(sources).toHaveLength(2);
			expect(store.getSnapshot().connection).toBe("live");
			expect(store.getSnapshot().versions.artifacts).toBe(1);
			expect(store.getSnapshot().run).toBeDefined();
		} finally {
			store.close();
			vi.useRealTimers();
		}
	});
});

describe("gate", () => {
	const GATE = "/api/projects/bench-supply/gate";

	it("approves with one click and exactly the decision shown", async () => {
		open("/projects/bench-supply/gate");
		await screen.findByRole("heading", { name: "Four-switch buck-boost with TPS55288" });
		expect(screen.getByText(/6 of 6 items approved as proposed/)).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: "Approve and continue" }));
		await screen.findByText("You approved this round.");
		expect(bodyOf(backend.last("POST", GATE))).toEqual({ round: 1, action: "approve" });
	});

	it("sends back one changed item with its note, and lists feedback posted while waiting", async () => {
		backend.feedback.push({ id: "F-0009", target: { path: "concept/bom.json" }, text: "Use the 1210 capacitor we already stock.", status: "open", createdAt: "2026-11-28T10:00:00Z" });
		open("/projects/bench-supply/gate");
		const waiting = (await screen.findByRole("heading", { name: /Your feedback while waiting/ })).closest("aside") ?? expect.fail("no feedback panel");
		expect(within(waiting).getByText("Use the 1210 capacitor we already stock.")).toBeTruthy();

		const item = document.querySelector<HTMLElement>('[data-item="G-04"]') ?? expect.fail("no item G-04");
		fireEvent.click(within(item).getByLabelText("Change"));
		expect((screen.getByRole("button", { name: "Approve and continue" }) as HTMLButtonElement).disabled).toBe(true);
		expect((screen.getByRole("button", { name: "Send back with changes" }) as HTMLButtonElement).disabled).toBe(true); // no note yet
		fireEvent.change(within(item).getByLabelText(/What to change/), { target: { value: "Route D+/D- to a test header" } });
		fireEvent.click(screen.getByRole("button", { name: "Send back with changes" }));
		await screen.findByText("You sent this round back with changes.");
		expect(bodyOf(backend.last("POST", GATE))).toEqual({ round: 1, action: "redirect", items: [{ id: "G-04", action: "change", note: "Route D+/D- to a test header" }] });
	});

	it("shows a stored decision's changed items as changed, with their notes", async () => {
		backend.decisions.set("bench-supply", { round: 1, action: "redirect", items: [{ id: "G-04", action: "change", note: "Route D+/D- to a test header" }] });
		backend.setRun("bench-supply", { ...backend.run("bench-supply"), status: "running", gate: { open: false, round: 1 } });
		open("/projects/bench-supply/gate");
		await screen.findByText("You sent this round back with changes.");
		const item = document.querySelector<HTMLElement>('[data-item="G-04"]') ?? expect.fail("no item G-04");
		expect((within(item).getByLabelText("Change") as HTMLInputElement).checked).toBe(true);
		expect((within(item).getByLabelText(/What to change/) as HTMLInputElement).value).toBe("Route D+/D- to a test header");
		const other = document.querySelector<HTMLElement>('[data-item="G-01"]') ?? expect.fail("no item G-01");
		expect((within(other).getByLabelText("Approve") as HTMLInputElement).checked).toBe(true);
	});

	it("refreshes when the gate was already decided elsewhere (409)", async () => {
		open("/projects/bench-supply/gate");
		await screen.findByRole("heading", { name: "Four-switch buck-boost with TPS55288" });
		// Another window approved in the meantime.
		backend.decisions.set("bench-supply", { round: 1, action: "approve", decidedBy: "someone else" });
		backend.setRun("bench-supply", { ...backend.run("bench-supply"), status: "running", gate: { open: false, round: 1 } });
		fireEvent.click(screen.getByRole("button", { name: "Approve and continue" }));
		await screen.findByText(/The gate is not open: it was already decided/);
		await screen.findByText("You approved this round.");
	});
});

describe("artifacts", () => {
	const BOARD = `kicad/${data.SLUG}.kicad_pcb`;

	it("hands the deep link's anchor to the viewer as its focus", async () => {
		const anchor: Anchor = { kind: "region", x: 118, y: 62, width: 14, height: 10, layer: "F.Cu" };
		open(`${PROJECT}/artifacts/${BOARD}?anchor=${encodeURIComponent(JSON.stringify(anchor))}`);
		const viewer = await screen.findByTestId("viewer");
		expect(JSON.parse(viewer.dataset.focus ?? "null")).toEqual(anchor);
		// Findings, check issues and feedback that point at the board are pinned on it.
		const pins = within(screen.getByTestId("pins"));
		await waitFor(() => expect(pins.getByText(/finding: B1 VBUS output loop/)).toBeTruthy());
		expect(pins.getByText(/feedback: Keep this corner clear/)).toBeTruthy();
	});

	it("posts feedback for a place picked in the viewer and pins it at once", async () => {
		open(`${PROJECT}/artifacts/kicad/${data.SLUG}.kicad_sch`);
		fireEvent.click(within(await screen.findByTestId("viewer")).getByRole("button", { name: "pick a point" }));
		const dialog = await screen.findByRole("dialog", { name: "Leave feedback" });
		fireEvent.change(within(dialog).getByLabelText(/^Your comment/), { target: { value: "This net label is wrong." } });
		fireEvent.click(within(dialog).getByRole("button", { name: "Send feedback" }));
		await waitFor(() => expect(within(screen.getByTestId("pins")).getByText("feedback: This net label is wrong.")).toBeTruthy());
		expect(bodyOf(backend.last("POST", `/api/projects/${data.SLUG}/feedback`))).toEqual({ target: { path: `kicad/${data.SLUG}.kicad_sch`, anchor: PICKED }, text: "This net label is wrong." });
		// The new item is the viewer's focus and is listed beside it.
		expect(JSON.parse(screen.getByTestId("viewer").dataset.focus ?? "null")).toEqual(PICKED);
		expect(within(screen.getByLabelText("About this artifact")).getByText("This net label is wrong.")).toBeTruthy();
	});

	it("says that KiCad is unavailable on a 503 and offers a retry", async () => {
		backend.overrides.push((request) => (request.path.includes("/views/") ? { status: 503, body: { error: { code: "unavailable", message: "kicad-cli did not start" } }, headers: { "Retry-After": "30" } } : undefined));
		open(`${PROJECT}/artifacts/${BOARD}`);
		await screen.findByText("KiCad is not available on the server");
		expect(screen.getByText(/Trying again in 30 s/)).toBeTruthy();
		expect(screen.getByRole("button", { name: "Retry now" })).toBeTruthy();
	});
});

describe("token mode", () => {
	it("shows where the access token goes instead of an empty screen on a 401", async () => {
		backend.overrides.push(() => ({ status: 401, body: { error: { code: "unauthorized", message: "A valid access token is required" } } }));
		open("/");
		await screen.findByText("Open the link with your access token");
	});
});
