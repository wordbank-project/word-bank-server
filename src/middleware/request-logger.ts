import type { RequestHandler } from "express";

import morgan from "morgan";
import chalk from "chalk";

const WORD_BANK_BRAND_BLUE = "#208AEF";

// Routes whose query holds what someone typed.
const PRIVATE_QUERY_PATHS: string[] = ["/v1/words/suggest"];

/**
 * Leaves out the query where it holds typed text: the privacy page promises that the logs
 * contain no text people sent.
 *
 * @param url - The requested path and query.
 * @returns The part that may be logged.
 */
export function loggableUrl(url: string): string {
    const path = url.split("?")[0];
    // Express also matches other casing and a trailing slash.
    const normalizedPath = path.toLowerCase().replace(/\/+$/, "");
    return PRIVATE_QUERY_PATHS.includes(normalizedPath) ? path : url;
}

/**
 * Colors a response status code the way morgan's own "dev" format does:
 * green for success, cyan for redirects, yellow for client errors, red for
 * server errors.
 *
 * @param status - The status code token's raw string value.
 * @returns The status code, wrapped in the matching color.
 */
function colorStatus(status: string): string {
    const code = Number(status);
    if (code >= 500) {
        return chalk.red(status);
    }
    if (code >= 400) {
        return chalk.yellow(status);
    }
    if (code >= 300) {
        return chalk.cyan(status);
    }
    return chalk.green(status);
}

/**
 * Builds the morgan middleware that logs every request as
 * "METHOD baseUrl/path STATUS N ms", with the method/path in the Word Bank
 * brand blue and the status colored by outcome.
 *
 * @param baseUrl - The API's base URL, prefixed onto the logged path.
 * @returns The morgan middleware to pass to `app.use()`.
 */
export function createRequestLogger(baseUrl: string): RequestHandler {
    return morgan((tokens, req, res) => {
        return [
            chalk.hex(WORD_BANK_BRAND_BLUE)(
                `${tokens.method(req, res)} ${baseUrl}${loggableUrl(tokens.url(req, res) ?? "")}`,
            ),
            colorStatus(tokens.status(req, res) ?? ""),
            `${tokens["response-time"](req, res)} ms`,
        ].join(" ");
    });
}

/**
 * Logs the server's listening URL in the Word Bank brand blue, matching the
 * request logger's coloring.
 *
 * @param url - The URL the server is listening on.
 */
export function logListening(url: string): void {
    console.log(chalk.hex(WORD_BANK_BRAND_BLUE)(`Server listening on: ${url}`));
}
