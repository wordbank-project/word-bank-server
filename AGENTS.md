# word-bank-server

## Purpose

A tiny Express + TypeScript + Node's built-in `node:sqlite` service that collects individual words added
by users in the Word Bank app and serves an aggregated list back to the marketing site's
floating-words background animation. It also hosts four Groq-backed endpoints:
`/v1/suggestions` (typewriter placeholder words/books, plus example sentences for the app's
Analyze screen), `/v1/analyze/sentences` (plain-language sentence explanation),
`/v1/analyze/book-notes` (the meaning behind a reader's own notes about a book) and
`/v1/analyze/book-review` (how a reader's review compares with the book's general reception). It stores
nothing but the bare word, a frequency count, and optional
public dictionary metadata (definition, part of speech, phonetic) — no user id, no book id,
no private notes. Book notes and reviews sent for analysis are only held in the in-memory reply cache,
never written to disk.

## Source files

| File | What it's for |
|------|----------------|
| [`src/word/words.ts`](src/word/words.ts) | SQLite schema/migration, `sanitizeWord`/`sanitizeText`/`sanitizeOptionalText` validators, `upsertWord`/`getWords`/`countWords`. `deleteWords` also lives here but is never exposed over HTTP — see "Deleting a word" below. |
| [`src/word/word-list.ts`](src/word/word-list.ts) | `loadWordLists` (at startup) and `suggestWords`: the most common words with a prefix, by binary search in the lists from `word-lists/`. All four together use about 95 MB of memory. |
| [`src/ai/llm.ts`](src/ai/llm.ts) | The one function (`completeChat`) that calls Groq's OpenAI-compatible chat-completions endpoint, retrying once via Cerebras on a Groq `429` (if that retry fails too, Groq's `429` is rethrown so callers still see "rate limited"). `hasLlmKeyConfigured()` gates every AI code path. |
| [`src/ai/model/complete-options.ts`](src/ai/model/complete-options.ts) | `CompleteOptions` — the `json`/`maxTokens`/`timeoutMs` overrides `completeChat` accepts. |
| [`src/suggestion/suggestions.ts`](src/suggestion/suggestions.ts) | Builds the `/v1/suggestions` response: one prompt per list (`wordsPrompt`/`booksPrompt`/`sentencesPrompt`, fired together via `Promise.all` in `getSuggestionPair`), tolerant JSON-array extraction (`extractJsonArray`), `parseSuggestionList` validation for words/sentences (per `SuggestionKind`), and `parseBookList` for the structured `{ title, author, year }` book list. |
| [`src/ai/sentence.ts`](src/ai/sentence.ts) | Builds the `/v1/analyze/sentences` response: one prompt, one live call to `completeChat`, no parsing needed since the reply is plain text. The prompt asks for a single paragraph with only inline **bold**/*italic*, since the app collapses this reply's line breaks. |
| [`src/ai/book.ts`](src/ai/book.ts) | Builds the `/v1/analyze/book-notes` and `/v1/analyze/book-review` responses. `notesPromptLines` explains the themes/significance and, when the title is given, points out mistakes or skipped events. `reviewPromptLines` compares the reader's opinion with the book's general reception, from the model's training only, so it forbids quotes, ratings and numbers. Caching and the other rules are shared: spoiler-free, never past the latest event in the text, and **bold**, *italic* and `- ` bullets allowed, since the app keeps this reply's line breaks. |
| [`src/ai/model/book-info.ts`](src/ai/model/book-info.ts) | `BookInfo` — the optional `{ title, author }` sent with book notes and reviews. |
| [`src/middleware/rate-limit.ts`](src/middleware/rate-limit.ts) | Builds `sentenceRateLimiter`/`wordsRateLimiter`/`suggestRateLimiter`/`bookNotesRateLimiter`/`bookReviewRateLimiter`, one `express-rate-limit` instance per limited route. Each keys requests off Cloudflare's tamper-proof `Cf-Connecting-Ip` header when present, falling back to `req.ip` otherwise — see "Rate limiting" below for why. In-memory only — resets on restart. |
| [`src/middleware/cors.ts`](src/middleware/cors.ts) | `parseAllowedOrigins` — turns the `ALLOWED_ORIGIN` env var into what the `cors` middleware expects. |
| [`src/middleware/request-logger.ts`](src/middleware/request-logger.ts) | morgan + chalk request-logging middleware, colored in the Word Bank brand blue (`#208AEF`, the site/app's `--accent` token); status codes colored by outcome. `loggableUrl` leaves out the query of `/v1/words/suggest`: the privacy page promises that no text people sent is logged. Add any new route that gets typed text in its query to `PRIVATE_QUERY_PATHS`. |
| [`src/index.ts`](src/index.ts) | Express app: middleware, routes. |
| [`src/word/word-meta.ts`](src/word/word-meta.ts), [`src/word/feed-word.ts`](src/word/feed-word.ts), [`src/suggestion/suggestion-kind.ts`](src/suggestion/suggestion-kind.ts), [`src/suggestion/suggestion-pair.ts`](src/suggestion/suggestion-pair.ts) | Plain `type` aliases shared across the files above. |
| `scripts/seed-test-words.ts` / `scripts/delete-test-words.ts` / `scripts/delete-word.ts` | Dev convenience: POST a fixed word list to a running server, remove exactly that list again (`scripts/seed-data.ts`), or delete arbitrary word(s) by name — all three talk to the DB directly where possible, no HTTP needed for the latter two. |
| `scripts/build-word-lists.ts` / `scripts/hidden-words.ts` | Rebuild `word-lists/` from the dictionary database and FrequencyWords, without the hidden swear words and slurs. Only needed for a new language or dictionary import. |
| `scripts/test-suggest.ts` | Tests the suggestions, the hidden words and the log rule. |
| `scripts/backup_production_db.sh` | Backs up the live `words.db` to `~/Backups/word-bank/` over ssh: a `VACUUM INTO` copy inside the container (a plain file copy misses the WAL and comes out empty), then an integrity and word-count check before keeping it. |
| `scripts/deploy_production_server.sh` | Deploys committed + pushed code to production: lint/build, `backup_production_db.sh`, linux/amd64 image over ssh (`docker save \| docker load`), recreates the container, then checks `/v1`, that all three analyze routes exist (400 on an empty body, no AI quota), that words are suggested in every language and that no words went missing. Rolls back to `word-bank-server:previous` on any failure; `--rollback` does it by hand. |
| `scripts/test-rate-limit.ts` | Integration test for both rate limiters: spins up a throwaway Express app on an ephemeral port with the real limiters wired in and drives it with real `fetch()` calls, including a check that `Cf-Connecting-Ip` takes priority over `X-Forwarded-For`. |

## Endpoints

| Method | Path | Body / Query | Response |
|--------|------|---------------|-----------|
| GET | `/v1` | — | `{ success: true, title: "Word Bank Server REST API" }` health check |
| POST | `/v1/words` | `{ word, definition?, partOfSpeech?, phonetic? }` | `200 { success: true }` / `400 { success: false, error }` / `429 { success: false, error }` / `500 { success: false }` |
| GET | `/v1/words` | `limit` (default 100, clamped 1..500), `order` (`top` \| `recent`, default `recent`), `includeTotal` (`true` to add the total) | `200 [{ word, count, definition, partOfSpeech, phonetic }]`, or with `includeTotal=true`: `200 { totalCount, words: [...] }` (`totalCount` = distinct words saved, independent of `limit`) |
| GET | `/v1/words/suggest` | `q` (the typed letters), `lang` (default `en`), `limit` (default 6, clamped 1..20) | `200 { words: string[] }`, most common first / `400 { success: false, error }` / `404 { success: false, error }` for a language without a word list / `429 { success: false, error }` |
| GET | `/v1/suggestions` | `lang` (default `en`, must match `^[a-z]{2,3}$`) | `200 { words: string[], books: { title: string, author: string, year: string }[], sentences: string[] }` (empty arrays when `GROQ_API_KEY` is unset or on any failure) |
| POST | `/v1/analyze/sentences` (also `/v1/analyze`, its old name: **keep it** while the v1.0.0-beta.1 Android app is in use) | `lang` query param (default `en`, same regex), body `{ text }` (`<= 300` chars via `sanitizeText`) | `200 { meaning: string \| null }` / `400 { success: false, error }` / `429 { success: false, error }` |
| POST | `/v1/analyze/book-notes` | `lang` query param (default `en`, same regex), body `{ notes, title?, author? }` (`notes` `<= 2000` chars via `sanitizeText`; `title`/`author` `<= 200` chars via `sanitizeOptionalText`) | `200 { meaning: string \| null }` / `400 { success: false, error }` / `429 { success: false, error }` |
| POST | `/v1/analyze/book-review` | `lang` query param (default `en`, same regex), body `{ review, title?, author? }` (`review` `<= 2000` chars via `sanitizeText`; `title`/`author` `<= 200` chars via `sanitizeOptionalText`) | `200 { meaning: string \| null }` / `400 { success: false, error }` / `429 { success: false, error }` |

There is deliberately **no DELETE endpoint** — see "Deleting a word" below.

`/v1/analyze/sentences`, `/v1/analyze/book-notes`, `/v1/analyze/book-review` and `/v1/words` are each rate limited per IP
via independent 60s-window limiters built on [`express-rate-limit`](https://www.npmjs.com/package/express-rate-limit)
(`SENTENCES_PER_MINUTE`, default 10; `BOOK_NOTES_PER_MINUTE`, default 10; `BOOK_REVIEW_PER_MINUTE`, default 10; `WORDS_PER_MINUTE`,
default 30; all in-memory, resets on restart) — see [`src/middleware/rate-limit.ts`](src/middleware/rate-limit.ts). Each limiter
is applied as route middleware (`app.post("/v1/words", wordsRateLimiter, ...)`), not a manual
in-handler check, so an over-limit request never reaches the route handler at all.

All limiters key requests off Cloudflare's `Cf-Connecting-Ip` header when present — set by
Cloudflare's edge, never influenced by anything the client sends — falling back to `req.ip`
only when it's absent (local dev, no Cloudflare in front). Plain `req.ip` alone isn't
trustworthy behind Cloudflare Tunnel: `cloudflared` has a confirmed open bug
([cloudflared#1426](https://github.com/cloudflare/cloudflared/issues/1426)) where a
client-supplied `X-Forwarded-For` gets appended to, not replaced, which would otherwise let a
client fake a fresh IP — and a fresh rate-limit budget — on every request.
`app.set("trust proxy", 1)` in `index.ts` is defense-in-depth for the same reason, scoped to
exactly one hop instead of trusting an unlimited chain.

Both analyze endpoints need rate limiting because they cost Groq quota per call and have no auth;
`/v1/words` because it's the one endpoint anyone can script spam onto the public word wall.
All AI endpoints cache in memory. `/v1/suggestions` caches per language
(`SUGGESTIONS_CACHE_TTL_MS`, see `suggestions.ts`) — added because Groq's free tier is gated
mainly by tokens-per-minute, and one `/v1/suggestions` request fires three parallel completions
at once. `/v1/analyze/sentences` caches per `(language, sentence)` pair, capped at
`ANALYZE_CACHE_MAX_ENTRIES` entries with the oldest evicted first, **no TTL** — unlike
suggestions, a sentence's explanation doesn't go stale, and repeats are more likely than
"arbitrary user text" suggests: the app's suggested-sentence picker feeds from
`/v1/suggestions`' cached `sentences` list, so many users can pick the same sentence within
that cache's window (see `sentence.ts`). `/v1/analyze/book-notes` caches per
`(language, title, author, notes)`, capped at `BOOK_NOTES_CACHE_MAX_ENTRIES`, also no TTL —
repeats are rarer (notes are personal), but it makes a retried request free.
`/v1/analyze/book-review` does the same in its own cache (`BOOK_REVIEW_CACHE_MAX_ENTRIES`). On top of the caches, 
`llm.ts`'s `completeChat` retries once via Cerebras
(`CEREBRAS_API_KEY`) whenever Groq specifically returns a `429` — a second, independent
free-tier quota for exactly the requests the cache didn't prevent. If the Cerebras retry fails
too (e.g. a `402` once its free quota is used up), Groq's original `429` is rethrown, so clients
still get "rate limited" rather than an unrelated error. Optional: unset, the endpoints behave
exactly as if this didn't exist.

All AI routes also send an `X-Cache: HIT`/`MISS` response header, via `isSuggestionPairCached`
(`suggestions.ts`), `isAnalysisCached` (`sentence.ts`) and `isBookTextCached` (`book.ts`) — each just peeks the relevant cache
(`.has(...)`) without consuming or mutating it, so a browser can confirm cache behavior
directly in DevTools instead of having to compare request timings by hand. Worth knowing:
since no cache is scoped per caller, an `X-Cache: HIT` on `/v1/analyze/sentences` tells any client
that *someone* already submitted that exact `(language, sentence)` pair before — a minor,
low-severity cross-caller signal (no identity or count attached, and it requires guessing the
exact sentence text) that already existed implicitly via response timing; the header just
makes it exact instead of noisy.

`sanitizeWord` (`src/word/words.ts`) accepts a word only if: it's a string; non-empty and `<= 60`
chars after `trim().toLowerCase()`; doesn't look like a URL/email (`://`, `http`, `@`); and
matches `^[\p{L}\p{M}][\p{L}\p{M} '-]*$` (Unicode letter/mark start, then letters, marks,
spaces, hyphens, apostrophes). `sanitizeText` is the looser sibling used for optional
dictionary metadata and free text. `sanitizeOptionalText` wraps it for fields the caller may
leave out: missing, `null` or blank gives `undefined` (not given), anything else invalid gives
`null` (a `400`).

## Deleting a word

There's no HTTP route for this — deleting a word is a rare, operator-only action, so it's
kept out of the server entirely rather than adding an authenticated destructive endpoint for
something used maybe once in a while:

- **Locally**: `npm run delete-word -- <word> [word2] ...` (talks to the DB file directly,
  server doesn't need to be running).
- **In production**: a `docker exec` one-liner against the running container — see
  `deployment.md`'s "Deleting a bad word" section.

## Code style

- **Guard clauses, not nested conditionals.** Validate/reject early and return, rather than
  nesting the "happy path" inside `if`/`else`. See `sanitizeWord` in
  [`src/word/words.ts`](src/word/words.ts) for the canonical shape: one `if (...) { return null; }` per
  rule, all at the same indentation level.
- **Every `if`/`for`/`while` body is braced**, even single-statement ones — no one-liners
  like `if (x) return null;`. This is enforced by ESLint's `curly: ["error", "all"]` rule
  in [`eslint.config.js`](eslint.config.js); run `npm run lint` before committing.
- **A [TSDoc](https://tsdoc.org/) comment on every exported function**, shared with `word-bank-app`
  and `word-bank-site`. Other functions get one when there is something to explain.
  `npm run lint` checks that exported functions have a comment, that every `@param` names
  a real parameter, and that there are no types in braces or unknown tags (`jsdoc/*`).
  - Summary of one or two sentences; on one line if that's all there is.
  - `@param name - Description.` and `@returns Description.`, without types in braces, when
    they add something the name and type don't say. No `@returns` for `void`.
  - `@remarks` for what a caller must know beyond that: 4 lines at most.
  - No blank `*` line before the closing `*/`.
  - **Route handlers** in `index.ts`: skip `res`, name the responses in `@remarks`, and end with
    an `@example` request in a fenced block.
  - `//` comments say *why*, in about 4 lines. Longer background goes in a `.md` file.
  ```ts
  /**
   * Checks whether an explanation for this sentence is already cached.
   *
   * @param sentence - The sentence being explained.
   * @param language - The ISO 639 language code the explanation is in.
   * @returns `true` if a cached explanation exists for this exact pair.
   */
  ```
- Prefer small, single-purpose modules over one large file — `llm.ts` only knows how to
  call the model; `words.ts` only knows SQLite; `suggestions.ts` composes the two.

## Environment variables

| Var | Default | Purpose |
|-----|---------|---------|
| `PORT` | `4000` | Port to listen on. `wiktapi.dev` occupies `3000` when co-hosted (see `deployment.md`). |
| `ALLOWED_ORIGIN` | `*` | CORS allowed origin(s) — comma-separated for multiple (e.g. site + app dev server). |
| `DB_PATH` | `./data/words.db` | SQLite file location (parent dir auto-created). |
| `GROQ_API_KEY` | *(unset)* | Enables `/v1/suggestions` and all `/v1/analyze/*` routes. Free at [console.groq.com](https://console.groq.com). |
| `SUGGESTIONS_MODEL` | `openai/gpt-oss-120b` | Groq model used by every AI endpoint. |
| `CEREBRAS_API_KEY` | *(unset)* | Optional fallback: retries once via Cerebras when Groq returns a `429`. Free at [cloud.cerebras.ai](https://cloud.cerebras.ai). Leave unset to keep today's behavior (a Groq `429` surfaces as-is). |
| `CEREBRAS_MODEL` | `gpt-oss-120b` | Cerebras model used for the fallback retry. Cerebras's free-tier catalog shifts over time — verify this is still available before relying on it. |
| `SENTENCES_PER_MINUTE` | `10` | Per-IP `/v1/analyze/sentences` requests per minute before `429`. |
| `BOOK_NOTES_PER_MINUTE` | `10` | Per-IP `/v1/analyze/book-notes` requests per minute before `429` (its own budget). |
| `BOOK_REVIEW_PER_MINUTE` | `10` | Per-IP `/v1/analyze/book-review` requests per minute before `429` (its own budget). |
| `WORDS_PER_MINUTE` | `30` | Per-IP `/v1/words` requests per minute before `429`. |
| `SUGGEST_PER_MINUTE` | `120` | Per-IP `/v1/words/suggest` requests per minute before `429`. |
| `SUGGESTIONS_CACHE_TTL_MS` | `900000` (15 min) | How long a `/v1/suggestions` result is cached in memory per language before the next request calls Groq live again. |
| `ANALYZE_CACHE_MAX_ENTRIES` | `500` | Max `(language, sentence)` pairs `/v1/analyze/sentences` keeps cached at once — no TTL, so this entry count (oldest evicted first) is what bounds memory instead. |
| `BOOK_NOTES_CACHE_MAX_ENTRIES` | `500` | Max `(language, title, author, notes)` combinations `/v1/analyze/book-notes` keeps cached at once — no TTL, oldest evicted first. |
| `BOOK_REVIEW_CACHE_MAX_ENTRIES` | `500` | Max `(language, title, author, review)` combinations `/v1/analyze/book-review` keeps cached at once — no TTL, oldest evicted first. |

## Run / build

```bash
npm install
npm run dev              # tsx watch src/index.ts (hot reload, auto-loads .env if present)
npm run lint              # eslint .
npm run build             # tsc -> dist/
npm start                 # node dist/index.js (auto-loads .env if present)
npm run seed-test-words        # POST a batch of test words to a running server
npm run delete-test-words      # remove exactly that seeded batch
npm run delete-word -- <word> [word2] ...   # delete arbitrary word(s), no server needed
npm run test-rate-limit   # integration test: real Express app + real fetch() calls, no server needed
npm run test-suggest      # tests the word suggestions, no server needed
npm run build-word-lists  # rebuild word-lists/
```

Note: `ALLOWED_ORIGIN`/CORS restricts which *browser* pages can call this API — it does not
block direct access via Postman, `curl`, or scripts, which never enforce CORS at all. The
rate limiters above are the actual abuse control for non-browser callers.
