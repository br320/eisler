import type { AnalysisRun, AnalysisSummary } from "./analysis.js";
import type { IsoTime } from "./json.js";
import type { AttestationRecord, EvidenceRecord, LibraryItemRef, LibraryItemStatus, PartRecord, ReleaseStatus, StatusReport } from "./parts.js";
import type { AgentIdentity } from "./review.js";
import type { DesignRevision, ProjectPaths } from "./workspace.js";

export interface CommitInfo {
	readonly commit: string;
	readonly at: IsoTime;
	readonly author: string;
	readonly subject: string;
	readonly paths?: readonly string[];
	/** Agent role and `provider/model` recorded with the commit, when Eisler made it. */
	readonly role?: string;
	readonly model?: string;
}

/**
 * Revision control for one repository (the library, or one project). The storage boundary: today git on the local
 * filesystem; nothing outside the `store` package runs git.
 */
export interface VersionStore {
	readonly root: string;
	/** Creates the repository if missing. Idempotent. */
	init(): Promise<void>;
	head(): Promise<string | null>;
	isDirty(paths?: readonly string[]): Promise<boolean>;
	/** Commits the given paths (default: everything). Resolves null when there was nothing to commit. */
	commit(input: { readonly message: string; readonly paths?: readonly string[]; readonly author: AgentIdentity }): Promise<string | null>;
	tag(name: string, commit?: string): Promise<void>;
	log(options?: { readonly path?: string; readonly limit?: number }): Promise<readonly CommitInfo[]>;
	/** HEAD, dirtiness and a content hash over `dependsOn` (repository-relative files or directories). */
	revision(dependsOn: readonly string[]): Promise<DesignRevision>;
}

/** Library queries and the one human write the web UI needs. Implemented by `parts` + `verification`. */
export interface LibraryService {
	listParts(query?: { readonly text?: string; readonly class?: string; readonly limit?: number }): Promise<readonly (PartRecord & { readonly status: ReleaseStatus; readonly usageCount: number })[]>;
	getPart(ipn: string): Promise<{ readonly part: PartRecord; readonly items: readonly LibraryItemStatus[]; readonly usage: readonly { readonly project: string; readonly quantity: number; readonly at: string }[] } | undefined>;
	getItem(item: LibraryItemRef): Promise<{ readonly status: LibraryItemStatus; readonly evidence: readonly EvidenceRecord[]; readonly usedBy: readonly string[] } | undefined>;
	attest(input: Omit<AttestationRecord, "schema" | "id" | "type" | "contentHash" | "createdAt">): Promise<LibraryItemStatus>;
	statusReport(project: ProjectPaths): Promise<StatusReport>;
}

/** Analysis queries for the UI and the report. Implemented by `sim`. */
export interface AnalysisService {
	list(project: ProjectPaths): Promise<readonly AnalysisSummary[]>;
	runs(project: ProjectPaths, analysisId: string): Promise<readonly AnalysisRun[]>;
}
