/**
 * Transport limits. Every value is a boundary checked when a message is made or
 * read, so a damaged or hostile code fails with a named error instead of
 * exhausting memory.
 */

/**
 * Most QR codes one message may take. It is the Structured Append limit: the
 * symbol header has four bits for the position and four for the count.
 */
export const MAX_PART_COUNT = 16;

/**
 * Largest carried pairing code. Boundary: 1 <= length <= MAX_MESSAGE_LENGTH.
 *
 * The version cap binds long before this: sixteen codes of version 10 at level
 * M carry a pairing code of about 3,000 characters, against the usual 1,250 or
 * so. A longer code fails while splitting with `too-many-parts`.
 */
export const MAX_MESSAGE_LENGTH = 32 * 1024;

/** Room for the header line in front of the pairing code. */
export const MAX_HEADER_LENGTH = 2048;

export const MAX_IDENTIFIER_LENGTH = 128;

/** SHA-256 as unpadded base64url. */
export const MESSAGE_HASH_LENGTH = 43;

/**
 * Largest QR version an offer uses unless the integrator says otherwise.
 * Boundary: 1 <= version <= 40.
 *
 * Coarse codes are read from farther away and cost only a few more codes: a
 * pairing offer of about 1,250 characters is about eight at version 10. Two
 * phones that face each other read them where finer codes were never read.
 */
export const DEFAULT_OFFER_MAX_VERSION = 10;

/**
 * Largest QR version an answer uses unless the integrator says otherwise.
 *
 * The same as for an offer: an answer has to be read just as well. Where the
 * codes are turned by hand, a higher cap makes them fewer.
 */
export const DEFAULT_ANSWER_MAX_VERSION = 10;
