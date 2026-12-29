// Dev/test: deletes any words given on the command line. Works on the database file
// directly, so the server can be off. Irreversible.
//
// Usage:
//   npm run delete-word -- badword anotherword

import { deleteWords } from "../src/word/words.js";

const words = process.argv.slice(2);
if (words.length === 0) {
    console.error("Usage: npm run delete-word -- <word> [word2] [word3] ...");
    process.exit(1);
}

const deleted = deleteWords(words);
console.log(`Deleted ${deleted} word(s) from the database.`);
