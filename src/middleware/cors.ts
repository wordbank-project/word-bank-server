/**
 * Turns `ALLOWED_ORIGIN` into what the `cors` middleware expects. A comma-separated list
 * allows several frontends.
 *
 * @param raw - The raw `ALLOWED_ORIGIN` env var value.
 * @returns `"*"` when unset or literally `*`, otherwise an array of trimmed origins.
 */
export function parseAllowedOrigins(raw: string | undefined): string | string[] {
    if (!raw || raw.trim() === "*") {
        return "*";
    }
    return raw.split(",").map((origin: string) => origin.trim());
}
