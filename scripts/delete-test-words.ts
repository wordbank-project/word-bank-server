// Dev/test: deletes exactly the words seed-test-words.ts adds, so it's safe to run next
// to real words. Works on the database file directly, so the server can be off.
// Irreversible.
//
// Usage:
//   npm run delete-test-words

import { deleteWords } from "../src/word/words.js";
import { SEED_WORDS } from "./seed-data.js";

const words = [...new Set(SEED_WORDS.map((entry: { word: string }) => entry.word))];
const deleted = deleteWords(words);
console.log(`Deleted ${deleted} word(s) from the database.`);
