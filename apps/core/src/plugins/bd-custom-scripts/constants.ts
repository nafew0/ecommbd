export const loggerCtx = 'BdCustomScriptsPlugin';

/** Settings store key: the entries, the domains and the two switches. */
export const CUSTOM_SCRIPTS_KEY = 'bdScripts.settings';

/** One external script is fetched for at most this long, and read up to this size, to measure it. */
export const MEASURE_TIMEOUT_MS = 5_000;
export const MEASURE_MAX_BYTES = 3 * 1024 * 1024;
