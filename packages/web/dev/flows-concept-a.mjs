// Steps for the concept-A screenshots (dev/check-app.mjs --steps): open the details a reviewer would open.
export default {
	"gate-folded": async ({ evaluate, sleep }) => {
		const opened = await evaluate(`(() => { const card = document.getElementById("card-G-STACKUP"); card?.querySelectorAll(".folded details").forEach((d) => (d.open = true)); return card ? "ok" : "FAIL no card"; })()`);
		await sleep(400);
		return opened;
	},
	"conversation-tools": async ({ evaluate, sleep }) => {
		const clicked = await evaluate(`(() => { const chip = [...document.querySelectorAll(".filters .chip")].find((b) => b.textContent.includes("Tool calls")); chip?.click(); return chip ? "hid tool calls" : "FAIL no chip"; })()`);
		await sleep(300);
		return clicked;
	},
};
