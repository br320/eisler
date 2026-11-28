import { useState } from "react";
import type { Anchor } from "@eisler/contracts";
import { anchorKey } from "../anchor.js";

/**
 * Identity of the host's current focus request; "" when there is none.
 * It changes when the anchor's value changes, when `focusToken` changes, and when `focus` is given again after
 * having been absent — so the host can send the viewer back to an anchor it has already shown. A new but equal
 * anchor object alone is not a new request: hosts commonly rebuild the object on every render.
 */
export function useFocusRequest(focus: Anchor | undefined, focusToken: string | number | undefined): string {
	const present = focus !== undefined;
	const [seen, setSeen] = useState({ present, appearances: 0 });
	if (seen.present !== present) setSeen({ present, appearances: seen.appearances + (present ? 1 : 0) });
	return present ? `${anchorKey(focus)}#${focusToken ?? ""}#${seen.appearances}` : "";
}
