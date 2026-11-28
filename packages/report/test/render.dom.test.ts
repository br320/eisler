// @vitest-environment happy-dom
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { buildSkeleton, renderReport, writeReport } from "../src/index.js";
import { createFixture } from "./fixture.js";

it("loads in a DOM with the first slide visible and the keyboard moving through slides and steps", async () => {
	const fixture = await createFixture("render-dom");
	await writeReport(fixture.project, await buildSkeleton(fixture.project, fixture.deps));
	await renderReport(fixture.project);
	const html = await readFile(join(fixture.project.root, "report/index.html"), "utf8");
	const script = await readFile(join(fixture.project.root, "report/assets/report.js"), "utf8");

	document.documentElement.innerHTML = html.replace(/^[\s\S]*?<html[^>]*>/, "").replace(/<\/html>\s*$/, "").replace(/<link[^>]*>/, ""); // happy-dom does not load stylesheets
	window.eval(script);

	const slides = [...document.querySelectorAll<HTMLElement>(".slide")];
	const active = (): string[] => slides.filter((slide) => slide.classList.contains("active")).map((slide) => slide.dataset.id ?? "");
	const press = (key: string): void => {
		document.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
	};
	expect(slides.length).toBeGreaterThan(20);
	expect(active()).toEqual(["cover"]);
	expect(document.getElementById("bar-count")?.textContent).toBe(`1 / ${slides.length}`);

	press("ArrowRight");
	expect(active()).toEqual(["brief"]);
	expect(window.location.hash).toBe("#/brief");

	// The next slide has steps: one is shown, the next key reveals the second before moving on.
	press(" ");
	expect(active()).toEqual(["brief-spec-1"]);
	const pending = (): number => document.querySelectorAll("#slide-brief-spec-1 .step.pending").length;
	expect(pending()).toBe(1);
	press("ArrowRight");
	expect(active()).toEqual(["brief-spec-1"]);
	expect(pending()).toBe(0);
	press("ArrowRight");
	expect(active()).toEqual(["brief-assumptions-1"]);

	press("End");
	expect(active()).toEqual([slides.at(-1)?.dataset.id]);
	press("Home");
	expect(active()).toEqual(["cover"]);

	press("o");
	expect(document.getElementById("overview")?.hidden).toBe(false);
	expect(document.querySelectorAll("#overview-grid .card").length).toBe(slides.length);
	press("Escape");
	expect(document.getElementById("overview")?.hidden).toBe(true);

	// Every fact block shows its sources.
	for (const block of document.querySelectorAll(".value, .figure, .table-block, .bars, .compare")) expect(block.querySelector(".sources .chip"), block.textContent ?? "").not.toBeNull();
	expect(document.querySelector(".diagram")).not.toBeNull();
});
