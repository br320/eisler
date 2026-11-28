import { useEffect, useRef, useState, type ReactNode } from "react";
import type { ArtifactRef } from "@eisler/contracts";
import { urls } from "../api.js";
import { FeedbackDialog } from "../components.js";
import { navigate } from "../router.js";
import { useProjectLive, useProjectStore } from "../store.js";
import { Button, Empty, Icon, PageHeader } from "../ui.js";

const REPORT_INDEX = "report/index.html";
/**
 * What slide feedback is attached to. It must be a file the report stage requires, or the harness cannot route the
 * comment once the run has completed (`owningStage` matches required-artifact patterns; the bare directory `report`
 * matches none). The report package's own slide references use this file too.
 */
export const REPORT_FEEDBACK_PATH = "report/report.json";

/** The report's slide id from its URL hash (`#/<slide-id>`); undefined before the first slide change. */
export function slideFromHash(hash: string): string | undefined {
	const id = decodeURIComponent(hash.replace(/^#\/?/, ""));
	return id === "" ? undefined : id;
}

type Probe = "checking" | "present" | "absent";

export default function Report({ slug }: { slug: string }): ReactNode {
	const live = useProjectLive();
	const store = useProjectStore();
	const frame = useRef<HTMLIFrameElement>(null);
	const [probe, setProbe] = useState<Probe>("checking");
	const [draft, setDraft] = useState<ArtifactRef>();
	const [notice, setNotice] = useState<string>();
	const src = urls.file(slug, REPORT_INDEX);
	const version = Math.max(live.changed.get("report") ?? 0, live.changed.get(REPORT_INDEX) ?? 0, live.changed.get(REPORT_FEEDBACK_PATH) ?? 0);

	useEffect(() => {
		let current = true;
		setProbe("checking");
		fetch(src, { method: "HEAD", credentials: "same-origin" }).then(
			(response) => current && setProbe(response.ok ? "present" : "absent"),
			() => current && setProbe("absent"),
		);
		return () => {
			current = false;
		};
	}, [src, version]);

	/** Links inside the report point into this app; follow them here instead of reloading the whole page. */
	function adoptLinks(): void {
		const inner = frame.current?.contentDocument;
		if (!inner) return;
		inner.addEventListener("click", (event) => {
			const link = (event.target as Element | null)?.closest?.("a[href]");
			const href = link?.getAttribute("href");
			if (!href || !href.startsWith("/") || href.startsWith("/api/") || event.defaultPrevented) return;
			event.preventDefault();
			navigate(href);
		});
	}

	function commentOnSlide(): void {
		let slide: string | undefined;
		try {
			slide = slideFromHash(frame.current?.contentWindow?.location.hash ?? "");
		} catch {
			slide = undefined;
		}
		if (slide === undefined) {
			setNotice("The report has not said which slide is showing; the comment will be about the report as a whole.");
			setDraft({ path: REPORT_FEEDBACK_PATH, anchor: { kind: "artifact" } });
			return;
		}
		setNotice(undefined);
		setDraft({ path: REPORT_FEEDBACK_PATH, anchor: { kind: "slide", slide } });
	}

	return (
		<div className="page page--fill">
			<PageHeader
				title="Report"
				lead="The design, step by step. Every figure names the script, inputs and datasheet page it came from; those links open the source here."
				actions={
					probe === "present" ? (
						<>
							<a className="ev-button" href={src} target="_blank" rel="noreferrer">
								<Icon name="external" /> Open in its own tab
							</a>
							<Button variant="primary" onClick={commentOnSlide}>
								<Icon name="comment" /> Comment on this slide
							</Button>
						</>
					) : null
				}
			/>
			{notice ? <p className="ev-notice">{notice}</p> : null}
			{probe === "present" ? (
				<iframe key={version} ref={frame} className="report-frame" title="Design report" src={src} onLoad={adoptLinks} />
			) : probe === "absent" ? (
				<Empty title="The report is not written yet">It is the last stage of the run: once the release files exist, Eisler assembles the slideshow and it opens here.</Empty>
			) : (
				<div className="ev-message" role="status">
					Looking for the report…
				</div>
			)}
			{draft ? <FeedbackDialog slug={slug} target={draft} onClose={() => setDraft(undefined)} onPosted={(item) => store.addFeedback(item)} /> : null}
		</div>
	);
}
