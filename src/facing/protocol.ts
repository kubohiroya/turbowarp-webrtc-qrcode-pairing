/**
 * What two devices facing each other show, each with its camera on the screen of the other.
 * The pairing codes between them are those of `qr/`.
 */
/**
 * A device that sees another one shows this, its own number, the number of the other one, and how far it is:
 * 1 sees the other, 2 wants to start, 3 has started. After the 3 comes, as soon as a code of
 * the connection was read, which of them were (see `MARKS_EACH`). The other one then shows only what is missing.
 */
export const FACING = 'TWAH';

/**
 * Which codes were read, a bit for each, 1 if it was. Every character of ASCII, control characters
 * included, holds seven: the first code is the highest bit of the first one, and the last one is filled
 * up with 0. So one character does for up to 7 codes, two for 14, and three for the 16 a message can have.
 */
export const MARKS_EACH = 7;

/** What the devices call themselves in the pairing codes: the one that shows its codes first, and the other. */
export const PEERS = {show: 'one', read: 'two'} as const;

/**
 * Each of the codes of a connection stays this long. Face to face, the next one comes as soon as
 * the other device tells that it has read this one.
 */
export const TURN_MS = 350;

/**
 * Face to face, without news of another code read for this long, all codes go round again. What the
 * other device told may have been about an earlier message, or it may have dropped what it read.
 */
export const STALL_MS = 3000;

/**
 * The same for codes finer than the coarsest: what was not read goes on in codes one step coarser. A camera that
 * read a fine code once may do so only now and then, and waiting for it takes longer than more codes do.
 */
export const FINE_STALL_MS = 1000;

/**
 * Without a readable code for this long, connecting is given up, and both look for each other again.
 * Until then nothing that was read is dropped. A device that has read everything does not give up
 * for this reason at all: the connection needs no more codes. The other one cannot know that, so
 * this is no shorter than a connection may take.
 */
export const GIVE_UP_MS = 30_000;

/**
 * A device that has started, and sees that the other one has not, calls it for this long: it shows that it has
 * started in place of its codes. The other one wanted to start as well, but may have lost sight at that moment.
 * It starts when it reads that, unless the first one has already read something, which is about an earlier start.
 */
export const CALL_MS = 6000;

/** A device out of sight for this long may have begun anew, under another number. */
export const LOST_MS = 6000;

/**
 * How fine the codes of a connection may be, from the coarsest. The finer they are, the fewer it takes.
 * While the devices are being placed, each shows its status now and then as fine as this, filled up to
 * `length` characters, and tells which is the finest of the other device that it has read. So what the
 * cameras and screens can do at this distance shows by itself. Level L makes up for its weaker
 * correction with fewer codes; one that is not read simply stays in view.
 */
export const FINENESS = [
  {version: 10, level: 'M', length: 0},
  {version: 16, level: 'L', length: 430},
  {version: 20, level: 'L', length: 645}
] as const;

/**
 * What was found out about that is kept while the same device is out of sight for no longer than this: a blurred
 * picture changes nothing about it. If the devices were moved apart meanwhile, the codes become coarser by themselves.
 */
export const KEEP_MS = 6000;

export const FILLING = 'x';

/** Each of these codes, and the usual one between them, stays this long. */
export const PROBE_MS = 200;

/** Devices that see each other for this long start, or go on, without being told to. */
export const START_MS = 1000;

/** The side of every code on the sprite. Without it, the size would follow the number of its modules. */
export const FACING_CODE_SIDE = 360;
