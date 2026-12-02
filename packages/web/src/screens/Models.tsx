import { useEffect, useState, type ReactNode } from "react";
import { AGENT_ROLES, MAX_PARALLEL_AGENTS } from "@eisler/contracts";
import type { AgentRole, ModelLogin, ModelProviderStatus, ModelThinkingLevel, ModelsStatus, RoleModel } from "@eisler/contracts";
import { api } from "../api.js";
import { LimitWaitBanner } from "../components.js";
import { Async, Badge, Button, Empty, ErrorPanel, Field, Icon, PageHeader, formatTime, useAsync } from "../ui.js";

const ROLE_LABELS: Readonly<Record<AgentRole, { name: string; does: string }>> = {
	generator: { name: "Designer", does: "Does the design work of every stage" },
	"blind-critic": { name: "Blind critic", does: "Reviews the result without seeing the designer's reasoning" },
	"design-review-critic": { name: "Design-review critic", does: "Reviews the decisions, alternatives and calculations" },
	"library-verifier": { name: "Library verifier", does: "Checks symbols, footprints and models against datasheets" },
	"report-critic": { name: "Report critic", does: "Reviews the final report" },
};
const THINKING: readonly ModelThinkingLevel[] = ["off", "low", "medium", "high"];

/** "Sign in with Claude" for Anthropic; the catalog's name for any other provider. */
const signInName = (provider: ModelProviderStatus): string => (provider.id === "anthropic" ? "Claude" : provider.name);
const subscriptionName = (provider: ModelProviderStatus): string => (provider.id === "anthropic" ? "Claude subscription" : `${provider.name} subscription`);

/** The two steps of a sign-in that is under way: open the provider's page, paste the code it shows. */
function SignInSteps({ provider, login, onDone, onCancel }: { provider: ModelProviderStatus; login: ModelLogin; onDone: (status: ModelsStatus) => void; onCancel: () => void }): ReactNode {
	const [code, setCode] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<unknown>();

	async function finish(): Promise<void> {
		setBusy(true);
		setError(undefined);
		const entered = code;
		// The code is single-use: it leaves the page as soon as it is sent.
		setCode("");
		try {
			onDone(await api.completeModelLogin(login.loginId, entered));
		} catch (failure) {
			setError(failure);
			setBusy(false);
		}
	}

	return (
		<form
			className="stack signin"
			onSubmit={(event) => {
				event.preventDefault();
				if (code.trim() !== "") void finish();
			}}
		>
			<ol className="signin__steps">
				<li>
					<a className="ev-button ev-button--primary" href={login.authUrl} target="_blank" rel="noopener noreferrer">
						<Icon name="external" /> Open the {signInName(provider)} sign-in page
					</a>
					<span className="ev-muted">It opens in a new tab. Sign in and approve access there.</span>
				</li>
				<li>
					<Field label="Paste the code the page shows" hint={`This sign-in expires at ${formatTime(login.expiresAt)}.`}>
						<input className="ev-input" name="signin-code" value={code} onChange={(event) => setCode(event.target.value)} autoComplete="off" autoCapitalize="off" spellCheck={false} placeholder="code" />
					</Field>
				</li>
			</ol>
			{error ? <ErrorPanel compact title="The sign-in did not complete" error={error} /> : null}
			<div className="row">
				<Button type="submit" variant="primary" busy={busy} disabled={code.trim() === "" || error !== undefined}>
					Finish sign-in
				</Button>
				<Button onClick={onCancel}>{error ? "Start again" : "Cancel"}</Button>
			</div>
		</form>
	);
}

function ProviderSection({ provider, onChanged }: { provider: ModelProviderStatus; onChanged: (status?: ModelsStatus) => void }): ReactNode {
	const [login, setLogin] = useState<ModelLogin>();
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<unknown>();

	async function act(action: () => Promise<void>): Promise<void> {
		setBusy(true);
		setError(undefined);
		try {
			await action();
		} catch (failure) {
			setError(failure);
		}
		setBusy(false);
	}
	const start = (): Promise<void> => act(async () => setLogin(await api.startModelLogin(provider.id)));
	const cancel = (): Promise<void> =>
		act(async () => {
			const pending = login;
			setLogin(undefined);
			// A sign-in that already ended (failed, expired) has nothing left to cancel.
			if (pending) await api.cancelModelLogin(pending.loginId).catch(() => undefined);
		});
	const signOut = (): Promise<void> => act(async () => onChanged(await api.modelLogout(provider.id)));

	const title = `provider-${provider.id}`;
	return (
		<section className="section" aria-labelledby={title}>
			<div className="section__head">
				<h2 id={title} className="section__title">
					{provider.name}
				</h2>
				{provider.configuredVia === "subscription" ? (
					<Badge tone={provider.problems.length === 0 ? "ok" : "error"} icon={provider.problems.length === 0 ? "check" : "cross"}>
						{subscriptionName(provider)}
					</Badge>
				) : provider.configuredVia === "api-key" ? (
					<Badge tone="ok" icon="check">
						API key from environment
					</Badge>
				) : (
					<Badge tone="neutral">Not signed in</Badge>
				)}
			</div>
			{provider.configuredVia === "subscription" ? (
				<p>
					Eisler uses your <strong>{subscriptionName(provider)}</strong>. The sign-in is stored on this server only and is renewed automatically.
				</p>
			) : provider.configuredVia === "api-key" ? (
				<p>
					Eisler uses an <strong>API key from the server’s environment</strong> for {provider.name}.
					{provider.canSignIn ? ` Signing in with ${signInName(provider)} replaces it with your subscription for as long as you stay signed in.` : ""}
				</p>
			) : (
				<p>{provider.canSignIn ? `Sign in to use your ${subscriptionName(provider)} for the design work. No API key is needed.` : `${provider.name} needs an API key in the server’s environment.`}</p>
			)}
			{provider.problems.length > 0 ? (
				<ul className="notice-block">
					{provider.problems.map((problem) => (
						<li key={problem}>{problem}</li>
					))}
				</ul>
			) : null}
			{error ? <ErrorPanel compact title="That did not work" error={error} /> : null}
			{login ? (
				<SignInSteps
					provider={provider}
					login={login}
					onCancel={() => void cancel()}
					onDone={(status) => {
						setLogin(undefined);
						onChanged(status);
					}}
				/>
			) : (
				<div className="row">
					{provider.canSignIn && (provider.configuredVia !== "subscription" || provider.problems.length > 0) ? (
						<Button variant="primary" busy={busy} onClick={() => void start()}>
							Sign in with {signInName(provider)}
						</Button>
					) : null}
					{provider.configuredVia === "subscription" ? (
						<Button busy={busy} onClick={() => void signOut()}>
							Sign out
						</Button>
					) : null}
				</div>
			)}
		</section>
	);
}

const modelKey = (model: { provider: string; modelId: string }): string => `${model.provider}/${model.modelId}`;

function RolesSection({ status, onChanged }: { status: ModelsStatus; onChanged: (status: ModelsStatus) => void }): ReactNode {
	const [draft, setDraft] = useState<Partial<Record<AgentRole, RoleModel>>>(status.roles);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<unknown>();
	const [saved, setSaved] = useState(false);
	useEffect(() => setDraft(status.roles), [status.roles]);

	const complete = AGENT_ROLES.every((role) => draft[role] !== undefined);
	const changed = AGENT_ROLES.some((role) => JSON.stringify(draft[role]) !== JSON.stringify(status.roles[role]));
	const providerNames = new Map(status.providers.map((provider) => [provider.id, provider.name]));
	const groups = [...new Set(status.available.map((model) => model.provider))];

	function choose(role: AgentRole, change: Partial<RoleModel>): void {
		setSaved(false);
		setDraft((current) => {
			const base = current[role] ?? status.available[0];
			if (base === undefined) return current;
			const next: RoleModel = { provider: base.provider, modelId: base.modelId, ...("thinkingLevel" in base && base.thinkingLevel ? { thinkingLevel: base.thinkingLevel } : {}), ...change };
			return { ...current, [role]: next };
		});
	}

	async function save(): Promise<void> {
		setBusy(true);
		setError(undefined);
		try {
			onChanged(await api.setModelRoles({ roles: draft }));
			setSaved(true);
		} catch (failure) {
			setError(failure);
		}
		setBusy(false);
	}

	return (
		<section className="section" aria-labelledby="role-models">
			<h2 id="role-models" className="section__title">
				Model per role
			</h2>
			{status.rolesFrom === "scripted" ? (
				<Empty title="Scripted agents">This server is the demo: its agents answer from a script, so there is no model to choose.</Empty>
			) : status.available.length === 0 ? (
				<Empty title="No models to choose from yet">Sign in above; every role then starts on the most capable model your subscription offers.</Empty>
			) : (
				<>
					<p className="ev-muted">
						{status.rolesFrom === "subscription-default"
							? "These are the defaults for your subscription: the most capable model it lists, for every role. Change any of them and save."
							: status.rolesFrom === "config"
								? "Stored in eisler.config.json. A change also reaches work already under way: each running agent uses the new model from its next request."
								: "Choose a model for every role and save."}
					</p>
					<div className="table-scroll">
						<table className="ev-table table-cards">
							<thead>
								<tr>
									<th>Role</th>
									<th>Model</th>
									<th>Thinking</th>
								</tr>
							</thead>
							<tbody>
								{AGENT_ROLES.map((role) => {
									const chosen = draft[role];
									const known = chosen !== undefined && status.available.some((model) => modelKey(model) === modelKey(chosen));
									return (
										<tr key={role}>
											<td>
												<strong>{ROLE_LABELS[role].name}</strong>
												<div className="ev-muted">{ROLE_LABELS[role].does}</div>
											</td>
											<td data-label="Model">
												<select
													className="ev-input"
													aria-label={`Model for ${ROLE_LABELS[role].name}`}
													value={chosen ? modelKey(chosen) : ""}
													onChange={(event) => {
														const model = status.available.find((candidate) => modelKey(candidate) === event.target.value);
														if (model) choose(role, { provider: model.provider, modelId: model.modelId });
													}}
												>
													{chosen === undefined ? <option value="">Choose a model</option> : null}
													{chosen !== undefined && !known ? <option value={modelKey(chosen)}>{modelKey(chosen)} (not available)</option> : null}
													{groups.map((group) => (
														<optgroup key={group} label={providerNames.get(group) ?? group}>
															{status.available
																.filter((model) => model.provider === group)
																.map((model) => (
																	<option key={modelKey(model)} value={modelKey(model)}>
																		{model.name}
																	</option>
																))}
														</optgroup>
													))}
												</select>
											</td>
											<td data-label="Thinking">
												<select
													className="ev-input"
													aria-label={`Thinking level for ${ROLE_LABELS[role].name}`}
													value={chosen?.thinkingLevel ?? ""}
													disabled={chosen === undefined}
													onChange={(event) => {
														if (chosen === undefined) return;
														const { thinkingLevel: _dropped, ...rest } = chosen;
														setSaved(false);
														setDraft((current) => ({ ...current, [role]: event.target.value === "" ? rest : { ...rest, thinkingLevel: event.target.value as ModelThinkingLevel } }));
													}}
												>
													<option value="">Model default</option>
													{THINKING.map((level) => (
														<option key={level} value={level}>
															{level}
														</option>
													))}
												</select>
											</td>
										</tr>
									);
								})}
							</tbody>
						</table>
					</div>
					{error ? <ErrorPanel compact title="The models were not saved" error={error} /> : null}
					<div className="row">
						<Button variant="primary" busy={busy} disabled={!complete || (!changed && status.rolesFrom === "config")} onClick={() => void save()}>
							Save
						</Button>
						{saved && !changed ? (
							<span className="ev-muted" role="status">
								Saved. New work uses these models.
							</span>
						) : null}
					</div>
				</>
			)}
		</section>
	);
}

/** How many feature concepts are designed at once. Critics are not counted: each design agent starts its own. */
function ParallelSection({ value, onChanged }: { value: number; onChanged: (status: ModelsStatus) => void }): ReactNode {
	const [draft, setDraft] = useState(String(value));
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<unknown>();
	useEffect(() => setDraft(String(value)), [value]);
	const parsed = Number(draft);
	const valid = Number.isInteger(parsed) && parsed >= 1 && parsed <= MAX_PARALLEL_AGENTS;

	async function save(): Promise<void> {
		setBusy(true);
		setError(undefined);
		try {
			onChanged(await api.setMaxParallelAgents({ maxParallelAgents: parsed }));
		} catch (failure) {
			setError(failure);
		}
		setBusy(false);
	}

	return (
		<section className="section" aria-labelledby="parallel-agents">
			<h2 id="parallel-agents" className="section__title">
				Design agents working at once
			</h2>
			<p className="ev-muted">
				How many features of the concept stage are designed at the same time. Every other stage runs on its own, and each design agent asks its own critics for reviews. A change
				applies the next time a feature finishes; nothing running is stopped.
			</p>
			<div className="row">
				<Field label="Design agents working at once">
					<input className="ev-input" type="number" min={1} max={MAX_PARALLEL_AGENTS} step={1} value={draft} onChange={(event) => setDraft(event.target.value)} />
				</Field>
				<Button variant="primary" busy={busy} disabled={!valid || parsed === value} onClick={() => void save()}>
					Save
				</Button>
			</div>
			{error ? <ErrorPanel compact title="The setting was not saved" error={error} /> : null}
		</section>
	);
}

/** Whether a design run can start, in one badge; shown under the title once the settings are loaded. */
function ModelStatus({ status }: { status: ModelsStatus | undefined }): ReactNode {
	if (!status) return null;
	return (
		<div className="health" aria-label="Model status">
			{status.rolesFrom === "scripted" ? (
				<Badge tone="warning" icon="alert">
					Scripted agents (demo)
				</Badge>
			) : status.runsCanStart ? (
				<Badge tone="ok" icon="check">
					Design runs can start
				</Badge>
			) : (
				<Badge tone="error" icon="cross">
					Design runs cannot start
				</Badge>
			)}
		</div>
	);
}

export default function Models(): ReactNode {
	const [version, setVersion] = useState(0);
	const [pushed, setPushed] = useState<ModelsStatus>();
	const loaded = useAsync(() => api.models(), [version]);
	// An answer to a sign-in, sign-out or save is the newest status; the next load replaces it.
	useEffect(() => setPushed(undefined), [loaded.data]);
	const changed = (status?: ModelsStatus): void => {
		if (status) setPushed(status);
		else setVersion((value) => value + 1);
	};

	return (
		<div className="page page--narrow">
			<PageHeader title="Models" lead="Which models do the design work, and how Eisler is allowed to use them." meta={<ModelStatus status={pushed ?? loaded.data} />} />
			<Async state={loaded} what="the model settings">
				{(data) => {
					const status = pushed ?? data;
					const shown = status.providers.filter((provider) => provider.canSignIn || provider.configuredVia !== null);
					return (
						<>
							<LimitWaitBanner waits={status.waiting} offerSwitch={false} />
							{!status.runsCanStart && status.rolesFrom !== "none" ? (
								<ul className="notice-block" role="alert">
									{status.problems.map((problem) => (
										<li key={problem}>{problem}</li>
									))}
								</ul>
							) : null}
							<div className="models">
								{shown.map((provider) => (
									<ProviderSection key={provider.id} provider={provider} onChanged={changed} />
								))}
								<RolesSection status={status} onChanged={changed} />
								{status.maxParallelAgents === undefined ? null : <ParallelSection value={status.maxParallelAgents} onChanged={changed} />}
							</div>
							<p className="ev-muted prose-note">
								A subscription has usage limits. When one is reached during a run, Eisler holds the request and continues when the limit resets; Live activity says so while it waits. API keys
								are still supported: set the provider’s key in the server’s environment and the roles in <code>eisler.config.json</code>.
							</p>
						</>
					);
				}}
			</Async>
		</div>
	);
}
