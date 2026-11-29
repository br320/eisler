import { MAX_PARALLEL_AGENTS, ModelsServiceError } from "@eisler/contracts";
import type { ModelsService, ModelsStatus } from "@eisler/contracts";

/** The number of design agents (per-feature concept stages) working at once; read by the harness when a slot frees up. */
export interface ParallelSetting {
	value: number;
}

/**
 * The models service with the `maxParallelAgents` setting added: shown in `status()`, changed with
 * `setMaxParallelAgents` (persisted first, then applied; the harness reads it the next time a slot frees up).
 */
export function withParallelSetting(service: ModelsService, setting: ParallelSetting, persist: ((value: number) => Promise<void>) | undefined, log: (line: string) => void): ModelsService {
	const status = async (): Promise<ModelsStatus> => ({ ...(await service.status()), maxParallelAgents: setting.value });
	const wrap = <A extends unknown[]>(call: (...args: A) => Promise<ModelsStatus>) => async (...args: A): Promise<ModelsStatus> => ({ ...(await call(...args)), maxParallelAgents: setting.value });
	return {
		status,
		startLogin: (provider) => service.startLogin(provider),
		completeLogin: wrap((loginId: string, code: string) => service.completeLogin(loginId, code)),
		cancelLogin: (loginId) => service.cancelLogin(loginId),
		logout: wrap((provider: string) => service.logout(provider)),
		setRoles: wrap((roles: Parameters<ModelsService["setRoles"]>[0]) => service.setRoles(roles)),
		setMaxParallelAgents: async (value) => {
			if (!Number.isInteger(value) || value < 1 || value > MAX_PARALLEL_AGENTS) throw new ModelsServiceError("invalid", `maxParallelAgents must be an integer from 1 to ${MAX_PARALLEL_AGENTS}.`);
			if (value !== setting.value) {
				await persist?.(value);
				log(`models: design agents working at once: ${setting.value} -> ${value} (applies when a slot frees up)`);
				setting.value = value;
			}
			return status();
		},
	};
}
