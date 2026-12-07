/** The book a reader's notes are about, as sent to `/v1/analyze/book-notes`. Both optional. */

export type BookInfo = {
    /** The book's title. Without it, the notes are interpreted but not checked for accuracy. */
    title?: string;
    /** The book's author, when known. Only used alongside `title`. */
    author?: string;
};
