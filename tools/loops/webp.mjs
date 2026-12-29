// Puts still WebP pictures together into an animated one, without compressing anything again. Follows the "WebP Container Specification"
// (https://developers.google.com/speed/webp/docs/riff_container, also RFC 9649, section 2), sections "Extended File Format" and "Animation":
//
//   RIFF 'WEBP'
//     VP8X   flags and size of the canvas
//     ANIM   background colour and number of rounds
//     ANMF   for every frame: its rectangle, its duration, how it is laid over the canvas, then the chunks of its picture: [ALPH] 'VP8 ' or 'VP8L'
//
// Everything is little-endian, sizes are stored less one, and a chunk of odd length is followed by a zero that its length does not count.

const ANIMATION = 0x02, ALPHA = 0x10; // flags in VP8X
/** Flag in ANMF: the frame replaces what is under it instead of being blended with it. The other flag, to clear the rectangle afterwards, stays off. */
const REPLACE = 0x02;
/** Sizes, offsets and durations have 24 bits. */
const MOST = 2 ** 24;

/** @param {string} name @param {...Uint8Array} parts */
function chunk(name, ...parts) {
  const body = Buffer.concat(parts), head = Buffer.alloc(8);
  head.write(name, 0, 'latin1');
  head.writeUInt32LE(body.length, 4);
  return Buffer.concat([head, body, Buffer.alloc(body.length % 2)]);
}

/** Numbers of 24 bits. @param {...number} values */
function triples(...values) {
  const out = Buffer.alloc(3 * values.length);
  values.forEach((v, i) => {
    if (!Number.isInteger(v) || v < 0 || v >= MOST) throw new RangeError(`${v} does not fit into 24 bits.`);
    out.writeUIntLE(v, 3 * i, 3);
  });
  return out;
}

/** The chunks of a WebP file, or of the inside of a frame. @param {Uint8Array} bytes @returns {{ name: string, body: Buffer }[]} */
export function chunksOf(bytes, from = 12) {
  const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), out = [];
  for (let at = from; at + 8 <= data.length;) {
    const size = data.readUInt32LE(at + 4), end = at + 8 + size;
    if (end > data.length) throw new Error('The WebP data ends in the middle of a chunk.');
    out.push({ name: data.toString('latin1', at, at + 4), body: data.subarray(at + 8, end) });
    at = end + (size % 2);
  }
  return out;
}

/** What a frame needs of a still picture. Profiles and other notes stay behind. @param {Uint8Array} bytes */
export function readStill(bytes) {
  const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (data.toString('latin1', 0, 4) !== 'RIFF' || data.toString('latin1', 8, 12) !== 'WEBP') throw new Error('This is not a WebP picture.');
  const chunks = chunksOf(data), image = chunks.find((c) => c.name === 'VP8 ' || c.name === 'VP8L');
  if (!image) throw new Error('There is no still picture in this WebP file.');
  if (image.name === 'VP8L') {
    // A signature, then 14 bits each for the width and the height less one, then whether there is transparency.
    const bits = image.body.readUInt32LE(1);
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1, alpha: ((bits >>> 28) & 1) === 1, picture: chunk('VP8L', image.body) };
  }
  // A frame tag of three bytes and a start code of three, then the sizes, whose upper two bits are a scale.
  const transparency = chunks.find((c) => c.name === 'ALPH');
  return {
    width: image.body.readUInt16LE(6) & 0x3fff, height: image.body.readUInt16LE(8) & 0x3fff, alpha: transparency !== undefined,
    picture: Buffer.concat([...(transparency ? [chunk('ALPH', transparency.body)] : []), chunk('VP8 ', image.body)]),
  };
}

/**
 * @typedef {object} Frame
 * @property {Uint8Array} webp a still picture
 * @property {number} x where its left edge is on the canvas; has to be even
 * @property {number} y where its upper edge is; has to be even
 * @property {number} duration milliseconds
 */

/** An animated WebP file. @param {readonly Frame[]} frames @param {{ width: number, height: number, rounds?: number }} canvas `rounds`: 0 goes on for ever */
export function animate(frames, { width, height, rounds = 0 }) {
  if (frames.length === 0) throw new Error('An animation needs at least one frame.');
  let transparent = false;
  const body = frames.map(({ webp, x, y, duration }) => {
    const still = readStill(webp);
    if (x % 2 !== 0 || y % 2 !== 0) throw new RangeError(`A frame cannot begin at ${x}, ${y}: the format stores half of that.`);
    if (x + still.width > width || y + still.height > height) throw new RangeError('A frame reaches beyond the canvas.');
    transparent ||= still.alpha;
    return chunk('ANMF', triples(x / 2, y / 2, still.width - 1, still.height - 1, Math.round(duration)), Buffer.of(REPLACE), still.picture);
  });
  const extended = chunk('VP8X', Buffer.of(ANIMATION | (transparent ? ALPHA : 0), 0, 0, 0), triples(width - 1, height - 1));
  // The background is transparent black. Browsers do not show it.
  const control = Buffer.alloc(6);
  control.writeUInt16LE(rounds, 4);
  return chunk('RIFF', Buffer.from('WEBP', 'latin1'), extended, chunk('ANIM', control), ...body);
}
