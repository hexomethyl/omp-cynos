import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";

const BASE_URL = "https://api.cynos.averlon.ai/v1";
const MODEL_ID = "cynos/deepseek-v4.1-flash-1214-abliterated-rl";
const KEY_ENV = "CYNOS_API_KEY";
const ZERO_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

interface GatewayModelRow {
	id: string;
	context_length?: number;
	max_output_tokens?: number;
	max_completion_tokens?: number;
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

function deepseekRow(row: GatewayModelRow) {
	const id = row.id;
	const isV4 = /v4/i.test(id);
	const reasoning = /v4|r1|reasoner|thinking|v3\.[12]/i.test(id);
	const positive = (n: unknown) => (typeof n === "number" && n > 0 ? n : undefined);
	return {
		id,
		name: `${id} (Cynos)`,
		api: "openai-completions",
		reasoning,
		input: ["text"],
		cost: ZERO_COST,
		contextWindow: positive(row.context_length) ?? (isV4 ? 1_000_000 : 128_000),
		maxTokens: positive(row.max_output_tokens) ?? positive(row.max_completion_tokens) ?? (isV4 ? 384_000 : 32_768),
		tokenizer: "deepseek-v3",
	};
}

export default function (pi: ExtensionAPI) {
	const fallbackKey = resolveApiKey();
	pi.registerProvider("cynos", {
		baseUrl: BASE_URL,
		api: "openai-completions",
		// With `oauth` present omp treats apiKey as a fallback: a key saved via /login wins.
		...(fallbackKey ? { apiKey: fallbackKey } : {}),
		models: [
			deepseekRow({ id: MODEL_ID }),
			{
				id: "z-ai/glm-5.3",
				name: "GLM-5.3 (Cynos)",
				api: "openai-completions",
				reasoning: true,
				input: ["text"],
				cost: ZERO_COST,
				contextWindow: 1_000_000,
				maxTokens: 131_072,
				tokenizer: "glm5",
			},
		],
		async fetchDynamicModels(apiKey?: string) {
			if (!apiKey) throw new Error(`cynos: no API key; run /login cynos, set ${KEY_ENV}, or write ~/.config/cynos/key`);
			const rows = await listGatewayModels(apiKey);
			return rows.filter(r => /deepseek/i.test(r.id)).map(deepseekRow);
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
