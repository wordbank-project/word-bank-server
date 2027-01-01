/// <reference types="node" />

// Tests the word suggestions (src/word/word-list.ts), the hidden words and the log rule that
// keeps typed letters out. Uses the real lists in word-lists/.
//
// Usage:
//   npm run test-suggest

import { readFileSync } from "node:fs";

import { loggableUrl } from "../src/middleware/request-logger.js";
import { WORD_LIST_LANGUAGES, loadWordLists, suggestWords } from "../src/word/word-list.js";
import { isHiddenWord } from "./hidden-words.js";

let failures = 0;

/**
 * Logs whether `actual` equals `expected`, and counts a failure if it doesn't.
 *
 * @param label - What this check is verifying.
 * @param actual - The value from the code under test.
 * @param expected - The value it should equal.
 */
function assertEqual(label: string, actual: unknown, expected: unknown): void {
    if (JSON.stringify(actual) === JSON.stringify(expected)) {
        console.log(`success - ${label}`);
        return;
    }
    failures += 1;
    console.log(`FAIL - ${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

/** Checks the search itself: ranking, limits, and input that matches nothing. */
function checkSuggestions(): void {
    assertEqual("en: most common first", suggestWords("flo", "en", 4), ["floor", "flowers", "flower", "flow"]);
    assertEqual("nl: most common first", suggestWords("hui", "nl", 3), ["huis", "huilen", "huid"]);
    assertEqual("fr: accents", suggestWords("éph", "fr", 1), ["éphémère"]);
    assertEqual("el: Greek letters", suggestWords("σπί", "el", 1), ["σπίτι"]);
    assertEqual("a misspelling isn't suggested", suggestWords("recie", "en", 6), []);
    assertEqual("letters after the last word", suggestWords("zzzzzz", "en", 6), []);
    assertEqual("a language without a list", suggestWords("hau", "de", 6), null);

    // The fast search must give the same answer as simply reading the list from the top.
    for (const language of WORD_LIST_LANGUAGES) {
        const words = readFileSync(new URL(`../word-lists/${language}.txt`, import.meta.url), "utf8")
            .trim()
            .split("\n");
        const prefixes = [words[0], ...[10, 500, 5_000, 50_000, 150_000].map((rank) => words[rank].slice(0, 2))];
        for (const prefix of prefixes) {
            const expected = words.filter((word) => word.startsWith(prefix)).slice(0, 20);
            assertEqual(`${language}: "${prefix}" matches the list`, suggestWords(prefix, language, 20), expected);
        }
        assertEqual(
            `${language}: no hidden words in the list`,
            words.filter((word) => isHiddenWord(word, language)),
            [],
        );
        assertEqual(`${language}: no word is listed twice`, new Set(words).size, words.length);
    }
}

/** Checks that swear words are hidden, and ordinary words that look like them aren't. */
function checkHiddenWords(): void {
    const hidden: [string, string][] = [
        ["en", "motherfucker"],
        ["nl", "klootzakken"],
        ["fr", "connard"],
        ["el", "μαλάκας"],
    ];
    for (const [language, word] of hidden) {
        assertEqual(`${language}: "${word}" is hidden`, isHiddenWord(word, language), true);
    }
    const ordinary: [string, string][] = [
        ["en", "snigger"],
        ["en", "niggardly"],
        ["en", "shitake"],
        ["nl", "hoera"],
        ["fr", "salopette"],
        ["el", "αρχιδούκας"],
        ["el", "μαλάκωσε"],
        ["el", "γαμήλιο"],
    ];
    for (const [language, word] of ordinary) {
        assertEqual(`${language}: "${word}" isn't hidden`, isHiddenWord(word, language), false);
    }
}

/** Checks that the log never gets the typed letters, and still gets other queries. */
function checkLoggedUrls(): void {
    assertEqual("log: no query", loggableUrl("/v1/words/suggest?lang=en&q=flo"), "/v1/words/suggest");
    assertEqual("log: other casing", loggableUrl("/V1/Words/Suggest/?q=flo"), "/V1/Words/Suggest/");
    assertEqual("log: other routes keep theirs", loggableUrl("/v1/words?limit=5"), "/v1/words?limit=5");
}

loadWordLists();
checkSuggestions();
checkHiddenWords();
checkLoggedUrls();

if (failures > 0) {
    console.log(`\n${failures} check(s) failed`);
    process.exit(1);
}
console.log("\nAll checks passed");
