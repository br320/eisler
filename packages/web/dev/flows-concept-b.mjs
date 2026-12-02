// Steps for the concept B screenshots (docs/concepts/b): open the thing a screenshot is about before it is taken.
//   node dev/check-app.mjs --url http://127.0.0.1:8092 --steps dev/flows-concept-b.mjs gate-details=/projects/<slug>/gate ...
const click = (selector, index = 0) => `(() => {
	const all = [...document.querySelectorAll(${JSON.stringify(selector)})];
	const target = all[${index}];
	if (!target) return "FAIL: nothing matches ${selector.replaceAll('"', "'")}";
	target.click();
	return "clicked " + (target.textContent ?? "").trim().slice(0, 60);
})()`;

export default {
	"gate-details": async ({ evaluate, sleep }) => {
		const result = await evaluate(click(".gcard__foot .ev-button"));
		await sleep(1500);
		return result;
	},
	"gate-bom": async ({ evaluate, sleep }) => {
		const result = await evaluate(`(() => { const b = [...document.querySelectorAll("button")].find((x) => x.textContent.includes("Budgets and bill")); if (!b) return "FAIL: no button"; b.click(); return "opened"; })()`);
		await sleep(2500);
		return result;
	},
	"convo-open": async ({ evaluate, sleep }) => {
		const result = await evaluate(click(".convo__entry--tools summary", 1));
		await sleep(500);
		return result;
	},
	// The undecided gate with one item marked "Change" and no note yet: the bar asks for the note.
	"gate-change": async ({ evaluate, sleep }) => {
		const result = await evaluate(`(() => { const radio = [...document.querySelectorAll(".gcard input[type=radio]")].find((input) => input.closest("label")?.textContent?.trim() === "Change"); if (!radio) return "FAIL: no Change choice"; radio.click(); radio.closest(".gcard")?.scrollIntoView({ block: "center" }); return "marked " + (radio.closest(".gcard")?.querySelector(".gcard__title")?.textContent ?? "").slice(0, 50); })()`);
		await sleep(800);
		return result;
	},
	"gate-note": async ({ evaluate, sleep }) => {
		const result = await evaluate(click(".gbar__note"));
		await sleep(500);
		return result;
	},
	// The phone's More sheet (the full menu) opened from the bottom navigation.
	more: async ({ evaluate, sleep }) => {
		const result = await evaluate(click(".tabbar__item[aria-controls]"));
		await sleep(600);
		return result;
	},
	"checks-open": async ({ evaluate, sleep }) => {
		const result = await evaluate(click(".card-fold > summary", 0));
		await sleep(500);
		return result;
	},
};
