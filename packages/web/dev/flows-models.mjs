// Steps for `check-app.mjs --steps dev/flows-models.mjs` against a server with no model configured (the real
// service, or `eisler serve` on a fresh workspace): the path from the notice to the sign-in link and code field.
// The sign-in itself is the owner's; `cleanup` cancels the session the check started.
const HELPERS = `
	var byText = (selector, text) => [...document.querySelectorAll(selector)].find((element) => element.textContent.trim().includes(text));
`;

export default {
	/** Projects page: the notice names the problem and its button opens the Models screen without a reload. */
	notice: async ({ evaluate, sleep }) => {
		const notice = await evaluate(`${HELPERS} byText(".notice-block", "Models are not configured")?.innerText.replace(/\\s+/g, " ").slice(0, 90) ?? ""`);
		const disabled = await evaluate(`${HELPERS} byText("button", "Create and start").disabled`);
		await evaluate(`${HELPERS} window.__noReload = true; byText(".notice-block a", "Set up models").click()`);
		await sleep(1500);
		const after = await evaluate(`location.pathname + " noReload=" + (window.__noReload === true) + " h1=" + document.querySelector("h1")?.innerText`);
		return notice !== "" && disabled === true && after === "/models noReload=true h1=Models" ? `notice "${notice}…"; start disabled; button opened ${after}` : `FAIL notice="${notice}" disabled=${disabled} after="${after}"`;
	},
	/** Models page: "Sign in with Claude" produces the provider's link (new tab) and the code field. */
	signin: async ({ evaluate, sleep }) => {
		const before = await evaluate(`document.querySelector(".health").innerText.trim()`);
		await evaluate(`${HELPERS} byText("button", "Sign in with Claude").click()`);
		await sleep(4000);
		const link = await evaluate(`(() => { const a = document.querySelector(".signin a"); if (!a) return ""; const url = new URL(a.href); return url.origin + url.pathname + " target=" + a.target + " rel=" + a.rel; })()`);
		const field = await evaluate(`(() => { const input = document.querySelector('.signin input[name="signin-code"]'); return input ? "autocomplete=" + input.autocomplete + " value=" + JSON.stringify(input.value) : ""; })()`);
		const good = before === "Design runs cannot start" && link === "https://claude.ai/oauth/authorize target=_blank rel=noopener noreferrer" && field === 'autocomplete=off value=""';
		return `${good ? "" : "FAIL "}status "${before}"; link ${link}; code field ${field}`;
	},
	/** Ends the pending session: a new sign-in replaces it and is cancelled. */
	cleanup: async ({ evaluate }) => {
		const result = await evaluate(
			`fetch("/api/models/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ provider: "anthropic" }) }).then((r) => r.json()).then((login) => fetch("/api/models/login/" + login.loginId, { method: "DELETE" })).then((r) => r.status)`,
		);
		return result === 200 ? "pending sign-in cancelled" : `FAIL cancel answered ${result}`;
	},
};
