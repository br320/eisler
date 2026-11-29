// @vitest-environment happy-dom
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Anchor, ArtifactEntry, ViewDescriptor } from "@eisler/contracts";
import { analysisRuns, analysisSummary, checkResult } from "../fixtures/records.js";
import { renderBoard } from "../src/gerber/render.js";
import { layerRole, parseX2Attributes } from "../src/gerber/x2.js";
import { anchorLabel, ArtifactViewer, CheckResultView, SvgLayersViewer, SvgPagesViewer, type Marker } from "../src/index.js";
import { renderMarkdown } from "../src/text/markdown.js";
import { isDoubleTap, pinchStep, toUser } from "../src/stage/view.js";

const FIXTURES = join(import.meta.dirname, "../fixtures");
const A4_SVG = '<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" width="297mm" height="210mm" viewBox="0 0 297 210"><path d="M10 10L20 20"/></svg>';
const entry: ArtifactEntry = { path: "design/demo.kicad_sch", kind: "schematic", title: "Demo", updatedAt: "2026-11-27T00:00:00Z" };

/** The stage is 800 × 600 px with its corner at (10, 20) in the window. */
const STAGE = { left: 10, top: 20, width: 800, height: 600 };

beforeEach(() => {
	vi.stubGlobal("fetch", async () => new Response(A4_SVG, { status: 200 }));
	vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ ...STAGE, x: STAGE.left, y: STAGE.top, right: 810, bottom: 620, toJSON: () => ({}) });
	// Node's own experimental `localStorage` global shadows happy-dom's; give the viewers a working one.
	const stored = new Map<string, string>();
	const storage = { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => void stored.set(key, value) };
	Object.defineProperty(window, "localStorage", { value: storage, configurable: true });
});

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe("anchorLabel", () => {
	it("formats every anchor kind", () => {
		const cases: [Anchor, string][] = [
			[{ kind: "artifact" }, "whole artifact"],
			[{ kind: "point", x: 102.4, y: 55.94, sheet: "power" }, "sheet power, (102.4, 55.9) mm"],
			[{ kind: "point", x: 1, y: 2, layer: "F.Cu" }, "layer F.Cu, (1.0, 2.0) mm"],
			[{ kind: "region", x: 10, y: 20, width: 5, height: 2.5 }, "5.0 × 2.5 mm at (10.0, 20.0) mm"],
			[{ kind: "ref", ref: "U3.7" }, "U3 pin 7"],
			[{ kind: "ref", ref: "R12" }, "R12"],
			[{ kind: "net", net: "VBUS" }, "net VBUS"],
			[{ kind: "uuid", uuid: "3b1f0c52-8f7e-4a3d-9a51-1f0d6a7e2c11" }, "item 3b1f0c52"],
			[{ kind: "page", page: 4 }, "page 4"],
			[{ kind: "text", line: 12, quote: "ripple" }, "line 12: “ripple”"],
			[{ kind: "text", quote: "ripple" }, "“ripple”"],
			[{ kind: "slide", slide: "intro" }, "slide intro"],
		];
		for (const [anchor, label] of cases) expect(anchorLabel(anchor)).toBe(label);
	});
});

describe("ArtifactViewer", () => {
	it("picks the viewer for each descriptor kind", () => {
		const views: [ViewDescriptor, string][] = [
			[{ kind: "svg-pages", pages: [{ id: "/", title: "Root", url: "/a.svg" }] }, "svg-pages"],
			[{ kind: "svg-layers", layers: [{ id: "F.Cu", title: "F.Cu", url: "/f.svg", defaultVisible: true }] }, "svg-layers"],
			[{ kind: "gerber", files: [{ name: "a.gtl", url: "/a.gtl", role: "gerber" }] }, "gerber"],
			[{ kind: "model", glbUrl: "/b.glb" }, "model"],
			[{ kind: "pdf", url: "/a.pdf" }, "pdf"],
			[{ kind: "image", url: "/a.png" }, "image"],
			[{ kind: "markdown", url: "/a.md" }, "text"],
			[{ kind: "text", url: "/a.txt" }, "text"],
			[{ kind: "json", url: "/a.json" }, "text"],
			[{ kind: "csv", url: "/a.csv" }, "text"],
			[{ kind: "analysis", analysisId: "x" }, "analysis"],
			[{ kind: "html", url: "/a.html" }, "html"],
			[{ kind: "download", url: "/a.step" }, "download"],
		];
		for (const [view, expected] of views) {
			const { container, unmount } = render(<ArtifactViewer entry={entry} view={view} />);
			expect(container.querySelector("[data-viewer]")?.getAttribute("data-viewer"), view.kind).toBe(expected);
			unmount();
		}
	});

	it("falls back to the rendered image, and says why, where there is no WebGL", () => {
		// happy-dom has no WebGL, like a browser with hardware acceleration disabled.
		render(<ArtifactViewer entry={entry} view={{ kind: "model", glbUrl: "/b.glb", downloadUrl: "/b.step", previewUrl: "/renders/top.png" }} />);
		expect(screen.getByText(/no WebGL.*Showing the rendered image instead/)).toBeTruthy();
		expect(screen.getByRole("img").getAttribute("src")).toBe("/renders/top.png");
	});

	it("names the failing URL when a file cannot be fetched", async () => {
		vi.stubGlobal("fetch", async () => new Response("", { status: 404, statusText: "Not Found" }));
		render(<ArtifactViewer entry={entry} view={{ kind: "text", url: "/files/missing.txt" }} />);
		expect((await screen.findByRole("alert")).textContent).toContain("/files/missing.txt: HTTP 404 Not Found");
	});

	it("names the failing URL for an HTML artifact too, instead of framing the server's error page", async () => {
		vi.stubGlobal("fetch", async () => new Response("", { status: 404, statusText: "Not Found" }));
		const { container } = render(<ArtifactViewer entry={entry} view={{ kind: "html", url: "/files/missing.html" }} />);
		expect((await screen.findByRole("alert")).textContent).toContain("/files/missing.html: HTTP 404 Not Found");
		expect(container.querySelector("iframe")).toBeNull();
	});
});

describe("SvgPagesViewer comment mode", () => {
	// Fitting a 297 × 210 page into 800 × 600 with a 24 px margin gives 752/297 px per mm, centred vertically.
	const scale = 752 / 297;
	const origin = { x: STAGE.left + 24, y: STAGE.top + (600 - 210 * scale) / 2 };
	const at = (xMm: number, yMm: number) => ({ clientX: origin.x + xMm * scale, clientY: origin.y + yMm * scale, button: 0, pointerId: 1 });

	async function openInCommentMode(unitsPerMm: number) {
		const onAnchor = vi.fn();
		const view: ViewDescriptor = { kind: "svg-pages", unitsPerMm, pages: [{ id: "power", title: "Power", url: "/power.svg" }] };
		render(<SvgPagesViewer entry={entry} view={view} onAnchor={onAnchor} />);
		const stage = await screen.findByTestId("stage");
		await waitFor(() => expect(stage.querySelector("img")).not.toBeNull());
		fireEvent.click(screen.getByRole("button", { name: "Comment" }));
		return { stage, onAnchor };
	}

	it("turns a click into a point anchor in millimetres on the current sheet", async () => {
		const { stage, onAnchor } = await openInCommentMode(1);
		fireEvent.pointerDown(stage, at(100, 50));
		fireEvent.pointerUp(stage, at(100, 50));
		expect(onAnchor).toHaveBeenCalledExactlyOnceWith({ kind: "point", x: 100, y: 50, sheet: "power" });
	});

	it("turns a drag into a region anchor, whichever way it was dragged", async () => {
		const { stage, onAnchor } = await openInCommentMode(1);
		fireEvent.pointerDown(stage, at(60, 80));
		fireEvent.pointerMove(stage, at(40, 70));
		fireEvent.pointerUp(stage, at(40, 70));
		expect(onAnchor).toHaveBeenCalledExactlyOnceWith({ kind: "region", x: 40, y: 70, width: 20, height: 10, sheet: "power" });
	});

	it("turns a touch press-and-hold into a point anchor without comment mode", async () => {
		const onAnchor = vi.fn();
		const view: ViewDescriptor = { kind: "svg-pages", unitsPerMm: 1, pages: [{ id: "power", title: "Power", url: "/power.svg" }] };
		render(<SvgPagesViewer entry={entry} view={view} onAnchor={onAnchor} />);
		const stage = await screen.findByTestId("stage");
		await waitFor(() => expect(stage.querySelector("img")).not.toBeNull());
		// A short touch is a tap (no comment); a finger that wobbles less than the slop and stays is a comment.
		fireEvent.pointerDown(stage, { ...at(10, 10), pointerType: "touch" });
		fireEvent.pointerUp(stage, { ...at(10, 10), pointerType: "touch" });
		fireEvent.pointerDown(stage, { ...at(100, 50), pointerType: "touch", pointerId: 2 });
		fireEvent.pointerMove(stage, { ...at(100, 50), clientX: at(100, 50).clientX + 3, pointerType: "touch", pointerId: 2 });
		await waitFor(() => expect(onAnchor).toHaveBeenCalledExactlyOnceWith({ kind: "point", x: 100, y: 50, sheet: "power" }), { timeout: 1500 });
		fireEvent.pointerUp(stage, { ...at(100, 50), pointerType: "touch", pointerId: 2 });
		expect(onAnchor).toHaveBeenCalledTimes(1);
	});

	it("divides SVG user units by unitsPerMm", async () => {
		const { stage, onAnchor } = await openInCommentMode(2);
		fireEvent.pointerDown(stage, at(100, 50));
		fireEvent.pointerUp(stage, at(100, 50));
		expect(onAnchor).toHaveBeenCalledExactlyOnceWith({ kind: "point", x: 50, y: 25, sheet: "power" });
	});

	describe("with a frame (symbol export: origin inside the drawing, file Y up)", () => {
		// File (0, 0) is at SVG (100, 50); file (10, 20) is therefore at SVG (110, 30).
		const view: ViewDescriptor = { kind: "svg-pages", unitsPerMm: 1, frame: { originX: 100, originY: 50, yUp: true }, pages: [{ id: "unit1", title: "Unit 1", url: "/r.svg" }] };

		it("emits anchors in file coordinates", async () => {
			const onAnchor = vi.fn();
			render(<SvgPagesViewer entry={entry} view={view} onAnchor={onAnchor} />);
			const stage = await screen.findByTestId("stage");
			await waitFor(() => expect(stage.querySelector("img")).not.toBeNull());
			fireEvent.click(screen.getByRole("button", { name: "Comment" }));
			fireEvent.pointerDown(stage, at(110, 30));
			fireEvent.pointerUp(stage, at(110, 30));
			expect(onAnchor).toHaveBeenLastCalledWith({ kind: "point", x: 10, y: 20, sheet: "unit1" });
			fireEvent.click(screen.getByRole("button", { name: "Comment" }));
			fireEvent.pointerDown(stage, at(100, 50));
			fireEvent.pointerMove(stage, at(110, 30));
			fireEvent.pointerUp(stage, at(110, 30));
			expect(onAnchor).toHaveBeenLastCalledWith({ kind: "region", x: 0, y: 0, width: 10, height: 20, sheet: "unit1" });
		});

		it("draws a marker given in file coordinates at its SVG position", async () => {
			const marker = { id: "m1", kind: "check" as const, label: "Pin off grid", anchor: { kind: "point" as const, x: 10, y: 20 } };
			render(<SvgPagesViewer entry={entry} view={view} markers={[marker]} />);
			const stage = await screen.findByTestId("stage");
			await waitFor(() => expect(stage.querySelector('[data-marker="m1"]')).not.toBeNull());
			const pin = stage.querySelector<HTMLElement>('[data-marker="m1"]');
			expect(Number.parseFloat(pin?.style.left ?? "")).toBeCloseTo(24 + 110 * scale, 3);
			expect(Number.parseFloat(pin?.style.top ?? "")).toBeCloseTo((600 - 210 * scale) / 2 + 30 * scale, 3);
		});
	});

	it("lists markers it cannot place instead of dropping them", async () => {
		const view: ViewDescriptor = { kind: "svg-pages", unitsPerMm: 1, pages: [{ id: "power", title: "Power", url: "/power.svg" }] };
		render(
			<SvgPagesViewer
				entry={entry}
				view={view}
				markers={[
					{ id: "m1", kind: "check", severity: "error", label: "Short", anchor: { kind: "point", x: 10, y: 10, sheet: "power" } },
					{ id: "m2", kind: "finding", severity: "major", label: "No decoupling", anchor: { kind: "ref", ref: "U2" } },
				]}
			/>,
		);
		const stage = await screen.findByTestId("stage");
		await waitFor(() => expect(stage.querySelector('[data-marker="m1"]')).not.toBeNull());
		expect(stage.querySelector('[data-marker="m2"]')).toBeNull();
		expect(screen.getByTestId("marker-list").textContent).toContain("No decoupling");
	});

	describe("focus", () => {
		const view: ViewDescriptor = { kind: "svg-pages", unitsPerMm: 1, pages: [{ id: "power", title: "Power", url: "/power.svg" }] };
		const marker = { id: "m1", kind: "check" as const, label: "Short", anchor: { kind: "point" as const, x: 60, y: 40, sheet: "power" } };
		const focusOn = (): Anchor => ({ kind: "point", x: 60, y: 40, sheet: "power" });
		const pinLeft = (stage: HTMLElement) => stage.querySelector<HTMLElement>('[data-marker="m1"]')?.style.left;

		async function focusThenPanAway(show: (focus: Anchor | undefined, focusToken?: number) => void) {
			show(focusOn());
			const stage = await screen.findByTestId("stage");
			await waitFor(() => expect(pinLeft(stage)).toBe("400px"));
			fireEvent.pointerDown(stage, { clientX: 300, clientY: 300, button: 0, pointerId: 1 });
			fireEvent.pointerMove(stage, { clientX: 500, clientY: 400, button: 0, pointerId: 1 });
			fireEvent.pointerUp(stage, { clientX: 500, clientY: 400, button: 0, pointerId: 1 });
			expect(pinLeft(stage)).toBe("600px");
			return stage;
		}

		it("returns to the same anchor when the host asks again with a new focusToken", async () => {
			const { rerender } = render(<div />);
			const stage = await focusThenPanAway((focus, focusToken) => rerender(<SvgPagesViewer entry={entry} view={view} markers={[marker]} focus={focus} focusToken={focusToken} />));
			rerender(<SvgPagesViewer entry={entry} view={view} markers={[marker]} focus={focusOn()} />);
			expect(pinLeft(stage), "an equal anchor alone must not steal the view on every host render").toBe("600px");
			rerender(<SvgPagesViewer entry={entry} view={view} markers={[marker]} focus={focusOn()} focusToken={1} />);
			await waitFor(() => expect(pinLeft(stage)).toBe("400px"));
		});

		it("returns to the same anchor after the host cleared the focus", async () => {
			const { rerender } = render(<div />);
			const stage = await focusThenPanAway((focus) => rerender(<SvgPagesViewer entry={entry} view={view} markers={[marker]} focus={focus} />));
			rerender(<SvgPagesViewer entry={entry} view={view} markers={[marker]} />);
			rerender(<SvgPagesViewer entry={entry} view={view} markers={[marker]} focus={focusOn()} />);
			await waitFor(() => expect(pinLeft(stage)).toBe("400px"));
		});
	});

	it("hides overlay classes, remembers the choice, and still shows a focused marker and a new comment", async () => {
		const view: ViewDescriptor = { kind: "svg-pages", unitsPerMm: 1, pages: [{ id: "power", title: "Power", url: "/power.svg" }] };
		const check = { id: "c1", kind: "check" as const, severity: "warning", label: "Off grid", anchor: { kind: "point" as const, x: 60, y: 40, sheet: "power" } };
		const comment = { id: "f1", kind: "feedback" as const, label: "Move this", anchor: { kind: "point" as const, x: 20, y: 20, sheet: "power" } };
		const pin = (stage: HTMLElement, id: string) => stage.querySelector(`[data-marker="${id}"]`);
		const show = (markers: Marker[], extra: { focus?: Anchor; focusToken?: number } = {}) => (
			<SvgPagesViewer entry={entry} view={view} markers={markers} onAnchor={() => {}} {...extra} />
		);
		const { rerender, unmount } = render(show([check, comment]));
		const stage = await screen.findByTestId("stage");
		await waitFor(() => expect(pin(stage, "c1")).not.toBeNull());

		fireEvent.click(screen.getByTestId("overlays-menu"));
		fireEvent.click(screen.getByLabelText(/^ERC\s*\d+$/));
		expect(pin(stage, "c1")).toBeNull();
		expect(pin(stage, "f1")).not.toBeNull();
		fireEvent.keyDown(stage, { key: "h" });
		expect(pin(stage, "f1")).toBeNull();

		// Opening the check from a list shows that one marker; the next toggle hides it again.
		rerender(show([check, comment], { focus: { sheet: "power", y: 40, x: 60, kind: "point" }, focusToken: 1 }));
		await waitFor(() => expect(pin(stage, "c1")).not.toBeNull());
		expect(pin(stage, "f1")).toBeNull();

		// A comment placed with comments hidden appears once the host adds it.
		fireEvent.click(screen.getByRole("button", { name: "Comment" }));
		fireEvent.pointerDown(stage, { clientX: 200, clientY: 200, button: 0, pointerId: 1 });
		fireEvent.pointerUp(stage, { clientX: 200, clientY: 200, button: 0, pointerId: 1 });
		const added = { ...comment, id: "f2" };
		rerender(show([check, comment, added], { focus: { sheet: "power", y: 40, x: 60, kind: "point" }, focusToken: 1 }));
		await waitFor(() => expect(pin(stage, "f2")).not.toBeNull());

		// Showing everything again ends the temporary reveals; ERC stays off as chosen.
		fireEvent.click(screen.getByTestId("overlays-toggle"));
		expect([pin(stage, "c1"), pin(stage, "f1"), pin(stage, "f2")].map(Boolean)).toEqual([false, true, true]);

		// The choice outlives the viewer: a new one (another artifact, a reload) starts from it.
		unmount();
		render(show([check, comment]));
		const again = await screen.findByTestId("stage");
		await waitFor(() => expect(pin(again, "f1")).not.toBeNull());
		expect(pin(again, "c1")).toBeNull();
	});

	it("toggles comment mode with C in either case", async () => {
		const { stage } = await openInCommentMode(1);
		expect(stage.className).toContain("ev-stage--commenting");
		fireEvent.keyDown(stage, { key: "C", shiftKey: true });
		expect(stage.className).not.toContain("ev-stage--commenting");
		fireEvent.keyDown(stage, { key: "c" });
		expect(stage.className).toContain("ev-stage--commenting");
	});
});

describe("touch gesture math", () => {
	const limits = { min: 0.01, max: 100 };
	it("keeps the drawing under both fingers while pinching and moving", () => {
		const view = { scale: 2, tx: 10, ty: -30 };
		const previous = { a: { x: 100, y: 200 }, b: { x: 200, y: 200 } };
		const next = { a: { x: 60, y: 260 }, b: { x: 260, y: 260 } };
		const after = pinchStep(view, previous, next, limits);
		expect(after.scale).toBeCloseTo(4);
		// The user-space point under the old midpoint is under the new midpoint.
		const under = toUser(view, { x: 150, y: 200 });
		const now = toUser(after, { x: 160, y: 260 });
		expect(now.x).toBeCloseTo(under.x);
		expect(now.y).toBeCloseTo(under.y);
	});

	it("stops at the zoom limits instead of drifting", () => {
		const view = { scale: 99, tx: 0, ty: 0 };
		const after = pinchStep(view, { a: { x: 0, y: 0 }, b: { x: 10, y: 0 } }, { a: { x: 0, y: 0 }, b: { x: 100, y: 0 } }, limits);
		expect(after.scale).toBe(100);
	});

	it("counts a double tap only when quick and close", () => {
		const first = { x: 100, y: 100, at: 1000 };
		expect(isDoubleTap(first, { x: 110, y: 104, at: 1250 })).toBe(true);
		expect(isDoubleTap(first, { x: 110, y: 104, at: 1400 })).toBe(false);
		expect(isDoubleTap(first, { x: 180, y: 100, at: 1100 })).toBe(false);
		expect(isDoubleTap(null, first)).toBe(false);
	});
});

describe("SvgLayersViewer", () => {
	const view: ViewDescriptor = {
		kind: "svg-layers",
		unitsPerMm: 1,
		layers: [
			{ id: "F.Cu", title: "F.Cu", url: "/F.Cu.svg", defaultVisible: true },
			{ id: "B.Cu", title: "B.Cu", url: "/B.Cu.svg", defaultVisible: false },
		],
	};
	const layer = (stage: HTMLElement, id: string) => stage.querySelector<HTMLElement>(`[data-layer="${id}"]`);

	it("toggles layer visibility and remembers it for the artifact", async () => {
		const first = render(<SvgLayersViewer entry={entry} view={view} />);
		let stage = await screen.findByTestId("stage");
		await waitFor(() => expect(layer(stage, "F.Cu")).not.toBeNull());
		expect(layer(stage, "F.Cu")?.hidden).toBe(false);
		expect(layer(stage, "B.Cu")?.hidden).toBe(true);

		fireEvent.click(screen.getByLabelText("Show B.Cu"));
		fireEvent.click(screen.getByLabelText("Show F.Cu"));
		expect(layer(stage, "F.Cu")?.hidden).toBe(true);
		expect(layer(stage, "B.Cu")?.hidden).toBe(false);

		first.unmount();
		render(<SvgLayersViewer entry={entry} view={view} />);
		stage = await screen.findByTestId("stage");
		await waitFor(() => expect(layer(stage, "B.Cu")).not.toBeNull());
		expect(layer(stage, "F.Cu")?.hidden).toBe(true);
		expect(layer(stage, "B.Cu")?.hidden).toBe(false);
	});

	it("shows the layer a focused anchor is on", async () => {
		render(<SvgLayersViewer entry={entry} view={view} focus={{ kind: "point", x: 100, y: 50, layer: "B.Cu" }} />);
		const stage = await screen.findByTestId("stage");
		await waitFor(() => expect(layer(stage, "B.Cu")?.hidden).toBe(false));
		expect(layer(stage, "F.Cu")?.hidden).toBe(false);
	});
});

describe("markdown", () => {
	it("shows raw HTML as text and refuses script URLs and off-site images", () => {
		const host = document.createElement("div");
		host.innerHTML = renderMarkdown('<script>alert(1)</script> <img src=x onerror=alert(1)>\n\n[go](javascript:alert(1)) ![logo](https://example.com/logo.png)', "/docs/a.md");
		expect(host.querySelector("script, img, a")).toBeNull();
		expect(host.textContent).toContain("<script>alert(1)</script>");
	});
});

describe("records", () => {
	it("groups check issues by severity and links each to its anchor", () => {
		const onOpenIssue = vi.fn();
		const { container } = render(<CheckResultView result={checkResult} onOpenIssue={onOpenIssue} />);
		expect(container.querySelectorAll('[data-severity="error"] .ev-issue')).toHaveLength(2);
		expect(container.querySelectorAll('[data-severity="excluded"] .ev-issue')).toHaveLength(1);
		fireEvent.click(screen.getByRole("button", { name: /sheet pic_sockets/ }));
		expect(onOpenIssue).toHaveBeenCalledWith(checkResult.issues[0]?.at);
	});

	it("shows an analysis with its stale badge, failed assertions and a two-run diff", async () => {
		const view: ViewDescriptor = { kind: "analysis", analysisId: "buck-inductor-ripple" };
		render(<ArtifactViewer entry={entry} view={view} loaders={{ analysis: async () => ({ summary: analysisSummary, runs: analysisRuns }) }} />);
		expect((await screen.findByTestId("command")).textContent).toContain("calc.mjs");
		expect(screen.getAllByText("Stale").length).toBeGreaterThan(0);
		fireEvent.click(screen.getByLabelText(`Compare with run ${analysisRuns[0]?.runId}`));
		const diff = screen.getByTestId("run-diff");
		expect(diff.textContent).toContain("-0.68 (-39.8%)");
		expect(screen.getByText("Now passes")).toBeTruthy();
	});

	it("fetches run files from the descriptor's filesUrl unless the host supplies its own fileUrl", async () => {
		const view: ViewDescriptor = { kind: "analysis", analysisId: "buck-inductor-ripple", filesUrl: "/api/p/demo/files/analysis/buck-inductor-ripple" };
		const bundle = { summary: analysisSummary, runs: analysisRuns };
		// The viewer opens on the newest run; run ids sort by time.
		const run = [...analysisRuns].sort((a, b) => b.runId.localeCompare(a.runId))[0];
		const plot = run?.series[0]?.plot;
		if (!run || !plot) throw new Error("the newest analysis fixture run has no plotted series");
		const expected = `${view.filesUrl}/runs/${run.runId}/${plot}`;
		const sources = (container: HTMLElement) => [...container.querySelectorAll(".ev-chart img")].map((img) => img.getAttribute("src"));

		const first = render(<ArtifactViewer entry={entry} view={view} loaders={{ analysis: async () => bundle }} />);
		await screen.findByTestId("command");
		expect(sources(first.container)).toContain(expected);
		first.unmount();

		const second = render(<ArtifactViewer entry={entry} view={view} loaders={{ analysis: async () => ({ ...bundle, fileUrl: (runId, path) => `/host/${runId}/${path}` }) }} />);
		await screen.findByTestId("command");
		expect(sources(second.container)).toContain(`/host/${run.runId}/${plot}`);
	});
});

describe("gerbers from KiCad 10", () => {
	const dir = join(FIXTURES, "gerber");
	const files = readdirSync(dir).map((name) => ({ name, source: readFileSync(join(dir, name), "utf8") }));

	it("takes each file's place in the stackup from its X2 attributes, not its name", () => {
		const roles = Object.fromEntries(files.map((file) => [file.name.replace("pic_programmer", ""), layerRole(parseX2Attributes(file.source), file.name.endsWith(".drl") ? "drill" : "gerber")]));
		expect(roles["-top_layer.gtl"]).toEqual({ type: "copper", side: "top" });
		expect(roles["-B_Mask.gbs"]).toEqual({ type: "soldermask", side: "bottom" });
		expect(roles["-Edge_Cuts.gm1"]).toEqual({ type: "outline", side: "all" });
		expect(roles[".drl"]).toEqual({ type: "drill", side: "all" });
		expect(roles["-F_Fab.gbr"]).toBeUndefined();
	});

	it("renders both sides of the demo board at its real size", async () => {
		const layers = files.flatMap((file) => {
			const role = layerRole(parseX2Attributes(file.source), file.name.endsWith(".drl") ? "drill" : "gerber");
			return role ? [{ name: file.name, source: file.source, role }] : [];
		});
		const picture = await renderBoard(layers);
		expect(picture.top.svg).toMatch(/^<svg[\s\S]+<\/svg>$/);
		expect(picture.bottom.svg.length).toBeGreaterThan(10_000);
		// Edge.Cuts of pic_programmer is 160 × 99 mm.
		expect(picture.top.width).toBeCloseTo(160.02, 1);
		expect(picture.top.height).toBeCloseTo(99.06, 1);
	});
});
