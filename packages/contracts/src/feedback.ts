import type { ArtifactRef } from "./artifacts.js";
import type { IsoTime } from "./json.js";

/** `open`: not yet seen by an agent. `delivered`: routed to an agent. `addressed` / `declined`: closed by an agent with a note. */
export type FeedbackStatus = "open" | "delivered" | "addressed" | "declined";

export interface NewFeedback {
	readonly target: ArtifactRef;
	readonly text: string;
	readonly author?: string;
}

/** `feedback/<id>.json`: a human comment anchored to an artifact. */
export interface Feedback extends NewFeedback {
	/** `F-0001`. */
	readonly id: string;
	readonly status: FeedbackStatus;
	readonly createdAt: IsoTime;
	/** Stage id that owns the artifact the feedback is about. */
	readonly routedTo?: string;
	/** Stage key of the stage the item was delivered to (the stage running at the time). */
	readonly deliveredTo?: string;
	readonly resolution?: { readonly note: string; readonly at: IsoTime; readonly decisionId?: string };
}
