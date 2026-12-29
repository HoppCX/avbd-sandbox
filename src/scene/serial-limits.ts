// What the page has to know about saved worlds before anybody saves or opens one. The format itself is fetched later.

/** Bytes in a file, compressed. */
export const LARGEST_FILE = 32 * 2 ** 20;

/** The file or link cannot be read. The message is a full sentence for the person who opened it. */
export class WorldFormatError extends Error {
  override readonly name = 'WorldFormatError';
}
