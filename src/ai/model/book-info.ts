/**
 * The book a reader's notes or review are about, as sent to `/v1/analyze/book-notes` and
 * `/v1/analyze/book-review`. Both fields are optional.
 */

export type BookInfo = {
    /** The book's title. Without it, notes aren't checked for accuracy and a review isn't compared with others. */
    title?: string;
    /** The book's author, when known. Only used alongside `title`. */
    author?: string;
};
