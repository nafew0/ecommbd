export const loggerCtx = 'BdAddressCheckPlugin';

export const BD_ADDRESS_CHECK_OPTIONS = Symbol('BD_ADDRESS_CHECK_OPTIONS');

/** Order history entry for a confirmed suggestion or a dismissed check: who, when, before and after. */
export const ADDRESS_FIX_HISTORY_TYPE = 'BD_ADDRESS_FIX' as const;

/** OpenRouter (the AI fallback the user chose): OpenAI-style chat completions. */
export const OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1';
export const DEFAULT_ADDRESS_AI_MODEL = 'anthropic/claude-haiku-5.5';

export interface AddressAiOptions {
    /** ADDRESS_AI_API_KEY: empty or missing turns the AI fallback off. */
    apiKey?: string;
    /** ADDRESS_AI_MODEL, e.g. anthropic/claude-haiku-5.5 or openai/gpt-6-luna. */
    model?: string;
    /** ADDRESS_AI_BASE_URL (tests point it at a mock server). */
    baseUrl?: string;
    /** ADDRESS_AI_TIMEOUT_MS. */
    timeoutMs?: number;
}

export interface BdAddressCheckPluginOptions {
    ai?: AddressAiOptions;
}
