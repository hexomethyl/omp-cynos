import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";

const BASE_URL = "https://api.cynos.averlon.ai/v1";
const KEY_ENV = "CYNOS_API_KEY";
const ZERO_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
// omp's effort levels, in the lowest-first order it requires.
const EFFORTS = ["minimal", "low", "medium", "high", "xhigh", "max"];

interface GatewayModelRow {
	id: string;
	name?: string;
	context_length?: number;
	max_input_tokens?: number;
	max_output_tokens?: number;
	top_provider?: { max_completion_tokens?: number };
	architecture?: { input_modalities?: string[]; output_modalities?: string[] };
	reasoning?: { supported_efforts?: string[]; default_effort?: string };
}

// Same key sources as the Cynos setup script: $CYNOS_API_KEY, else ~/.config/cynos/key.
function resolveApiKey(): string | undefined {
	const fromEnv = process.env[KEY_ENV]?.trim();
	if (fromEnv) return fromEnv;
	try {
		return readFileSync(join(homedir(), ".config", "cynos", "key"), "utf8").trim() || undefined;
	} catch {
		return undefined;
	}
}

async function listGatewayModels(apiKey: string): Promise<GatewayModelRow[]> {
	const res = await fetch(`${BASE_URL}/models`, {
		headers: { Authorization: `Bearer ${apiKey}` },
	});
	if (!res.ok) {
		throw new Error(`cynos: GET /v1/models returned ${res.status}: ${(await res.text()).slice(0, 200)}`);
	}
	const body = (await res.json()) as { data?: GatewayModelRow[] };
	return body.data ?? [];
}

const baseName = (id: string) => id.slice(id.lastIndexOf("/") + 1);

// Cynos lists its own fine-tunes with only an id and pricing. They are named after the model they
// derive from (cynos/glm-5.3-flash-ab-rl -> z-ai/glm-5.3-flash), so take the metadata from there.
function withUpstreamMetadata(row: GatewayModelRow, roster: GatewayModelRow[]): GatewayModelRow {
	if (row.architecture) return row;
	const name = baseName(row.id);
	let upstream: GatewayModelRow | undefined;
	for (const candidate of roster) {
		if (!candidate.architecture || !name.startsWith(`${baseName(candidate.id)}-`)) continue;
		if (!upstream || baseName(candidate.id).length > baseName(upstream.id).length) upstream = candidate;
	}
	return { ...upstream, name: undefined, ...row };
}

function toModel(row: GatewayModelRow) {
	const { architecture, reasoning } = row;
	const efforts = EFFORTS.filter(e => reasoning?.supported_efforts?.includes(e));
	const defaultLevel = efforts.find(e => e === reasoning?.default_effort);
	return {
		id: row.id,
		name: `${row.name ?? row.id} (Cynos)`,
		// Decision models reject chat/completions; the gateway's /decisions takes OpenAI's Decisions format (omp's judge role).
		api: architecture?.output_modalities?.includes("decisions") ? "openai-decisions" : "openai-completions",
		reasoning: reasoning !== undefined,
		// Without advertised efforts, omp's catalog policy picks the levels.
		...(efforts.length > 0 ? { thinking: { mode: "effort", efforts, ...(defaultLevel ? { defaultLevel } : {}) } } : {}),
		input: architecture?.input_modalities?.includes("image") ? ["text", "image"] : ["text"],
		cost: ZERO_COST,
		contextWindow: row.max_input_tokens ?? row.context_length ?? 128_000,
		maxTokens: row.max_output_tokens ?? row.top_provider?.max_completion_tokens ?? 32_768,
	};
}

export default function (pi: ExtensionAPI) {
	const fallbackKey = resolveApiKey();
	pi.registerProvider("cynos", {
		baseUrl: BASE_URL,
		api: "openai-completions",
		// With `oauth` present omp treats apiKey as a fallback: a key saved via /login wins.
		...(fallbackKey ? { apiKey: fallbackKey } : {}),
		async fetchDynamicModels(apiKey?: string) {
			if (!apiKey) throw new Error(`cynos: no API key; run /login cynos, set ${KEY_ENV}, or write ~/.config/cynos/key`);
			const roster = await listGatewayModels(apiKey);
			return roster.map(row => toModel(withUpstreamMetadata(row, roster)));
		},
		oauth: {
			name: "Cynos (Averlon)",
			async login(callbacks: { onPrompt: (p: { message: string; placeholder?: string; secret?: boolean }) => Promise<string> }) {
				const key = (await callbacks.onPrompt({ message: "Cynos API key", placeholder: "sk-cy-…", secret: true })).trim();
				if (!key) throw new Error("cynos: empty key");
				const res = await fetch(`${BASE_URL}/models`, { headers: { Authorization: `Bearer ${key}` } });
				if (res.status === 401 || res.status === 403) {
					throw new Error(`cynos: key rejected (${res.status}): ${(await res.text()).slice(0, 200)}`);
				}
				return key;
			},
			async refreshToken(credentials: unknown) {
				return credentials;
			},
			getApiKey(credentials: { access?: string }) {
				return credentials.access ?? "";
			},
		},
	});
}
