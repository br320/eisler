import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api } from "../api.js";
import { routes } from "../links.js";
import { navigate } from "../router.js";
import { useProjectLive } from "../store.js";
import { Async, Modal, useAsync } from "../ui.js";
import { usesLibrary } from "../unsettled.js";
import { Breadcrumbs, Navigator } from "../review/Navigator.js";
import { buildTree, canonicalId, pathTo, type ReviewData, type ReviewNode } from "../review/model.js";
import { NodeView, ReviewContext, type ReviewContextValue } from "../review/views.js";

/** Keys a reviewer uses all day; shown by `?`. */
const SHORTCUTS: readonly (readonly [string, string])[] = [
	["j / k", "Next / previous item in the tree (opens it)"],
	["] / [", "Next / previous stage"],
	["u", "Up one level"],
	["g", "The gate"],
	["o", "Overview"],
	["?", "This list"],
];

function isTyping(target: EventTarget | null): boolean {
	return target instanceof HTMLElement && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));
}

/** What j / k walk: the tree with every branch on the way to the selection open, as the navigator shows it. */
function visibleOrder(tree: ReviewNode, expanded: ReadonlySet<string>): ReviewNode[] {
	const walk = (node: ReviewNode): ReviewNode[] => [node, ...(expanded.has(node.id) ? node.children.flatMap(walk) : [])];
	return [tree, ...tree.children.flatMap(walk)];
}

function useShortcuts(slug: string, tree: ReviewNode | undefined, selected: string, expanded: ReadonlySet<string>, onHelp: () => void): void {
	useEffect(() => {
		if (!tree) return;
		const onKey = (event: KeyboardEvent): void => {
			if (event.metaKey || event.ctrlKey || event.altKey || isTyping(event.target)) return;
			const go = (node: ReviewNode | undefined): void => {
				if (!node) return;
				event.preventDefault();
				navigate(routes.review(slug, node.id));
			};
			const order = visibleOrder(tree, expanded);
			const index = order.findIndex((node) => node.id === selected);
			const path = pathTo(tree, selected);
			const stages = tree.children;
			const stageIndex = stages.findIndex((node) => node.id === path[1]?.id);
			switch (event.key) {
				case "j":
					return go(order[index + 1]);
				case "k":
					return go(index > 0 ? order[index - 1] : undefined);
				case "]":
					return go(stages[stageIndex + 1] ?? (stageIndex < 0 ? stages[0] : undefined));
				case "[":
					return go(stageIndex > 0 ? stages[stageIndex - 1] : undefined);
				case "u":
					return go(path.length >= 2 ? path[path.length - 2] : undefined);
				case "g":
					return go(stages.find((node) => node.kind === "gate"));
				case "o":
					return go(tree);
				case "?":
					event.preventDefault();
					onHelp();
					return;
			}
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [slug, tree, selected, expanded, onHelp]);
}

/**
 * The review workspace: the run as a tree on the left, one item in the middle (the only scroll area for content),
 * and what that item relates to on the right. On a phone the tree is replaced by drill-down: every branch lists its
 * children as its content, the breadcrumbs go back up, and the related panel follows the content.
 */
export default function Review({ slug, node, search }: { slug: string; node: string; search: string }): ReactNode {
	const live = useProjectLive();
	const run = live.run;
	const state = useAsync(async () => {
		const [checks, reviews, analyses, artifacts, gate] = await Promise.all([api.checks(slug, true), api.reviews(slug), api.analyses(slug), api.artifacts(slug), api.gate(slug)]);
		return { checks: checks.results, reviews, analyses: analyses.analyses, artifacts: artifacts.entries, gate };
	}, [slug, live.versions.records, live.versions.artifacts, live.versions.gate]);
	const decisions = useAsync(() => api.decisions(slug), [slug, live.versions.decisions]);
	const inUse = usesLibrary(run);
	const statusReport = useAsync(() => (inUse ? api.statusReport(slug) : Promise.resolve(undefined)), [slug, inUse, live.versions.records]);

	const tree = useMemo(() => {
		if (!run || !state.data) return undefined;
		const data: ReviewData = { run, ...state.data, gateOpen: run.status === "awaiting-gate", hasGatePackage: state.data.gate.package !== null };
		return buildTree(data);
	}, [run, state.data]);

	const selected = canonicalId(node);
	const path = useMemo(() => (tree ? pathTo(tree, selected) : []), [tree, selected]);
	const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
	// The branch to the selection is always open, and so is the selection itself: j steps into it next.
	const expanded = useMemo(() => new Set([...opened, ...path.map((entry) => entry.id), selected]), [opened, path, selected]);
	const toggle = useCallback((id: string) => setOpened((previous) => {
		const next = new Set(previous);
		if (next.has(id)) next.delete(id);
		else next.add(id);
		return next;
	}), []);
	const [help, setHelp] = useState(false);
	const showHelp = useCallback(() => setHelp(true), []);
	useShortcuts(slug, tree, selected, expanded, showHelp);

	// A new item starts at its top, unless the address points inside it (a finding, an entry).
	const content = useRef<HTMLDivElement>(null);
	useEffect(() => {
		if (new URLSearchParams(search).size === 0) content.current?.scrollTo({ top: 0 });
	}, [selected, search]);

	const context = useMemo<ReviewContextValue | undefined>(
		() =>
			tree && state.data
				? { slug, tree, data: state.data, decisions, unsettled: statusReport.data?.unsettled ?? [], statusReportError: statusReport.error, search, reload: state.reload }
				: undefined,
		[slug, tree, state.data, decisions, statusReport.data, statusReport.error, search, state.reload],
	);

	return (
		<div className="ws">
			<Async state={state} what="the run's checks, reviews and analyses">
				{() =>
					tree && context ? (
						<ReviewContext.Provider value={context}>
							<Navigator slug={slug} tree={tree} selected={selected} expanded={expanded} onToggle={toggle} />
							<NodeView key={selected} node={path[path.length - 1]} address={node} contentRef={content} crumbs={<Breadcrumbs slug={slug} path={path} />} />
						</ReviewContext.Provider>
					) : null
				}
			</Async>
			{help ? (
				<Modal title="Keys in the review workspace" onClose={() => setHelp(false)}>
					<dl className="keys">
						{SHORTCUTS.map(([keys, what]) => (
							<div key={keys} className="keys__row">
								<dt>
									<kbd>{keys}</kbd>
								</dt>
								<dd>{what}</dd>
							</div>
						))}
					</dl>
				</Modal>
			) : null}
		</div>
	);
}
