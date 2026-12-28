// The alphabet of saved worlds: bytes, numbers of variable length and tables of things that occur more than once.

/** The file or link cannot be read. The message is a full sentence for the person who opened it. */
export class WorldFormatError extends Error {
  override readonly name = 'WorldFormatError';
}

const damaged = (cause: string): never => { throw new WorldFormatError('This world is damaged and cannot be opened.', { cause }); };

export class Writer {
  private bytes = new Uint8Array(256);
  private view = new DataView(this.bytes.buffer);
  private at = 0;

  private room(n: number): number {
    const at = this.at;
    this.at += n;
    if (this.at > this.bytes.length) {
      const larger = new Uint8Array(Math.max(this.at, this.bytes.length * 2));
      larger.set(this.bytes);
      this.bytes = larger;
      this.view = new DataView(larger.buffer);
    }
    return at;
  }

  // The view may be a new one after room().
  u8(x: number): void { const at = this.room(1); this.view.setUint8(at, x); }
  u16(x: number): void { const at = this.room(2); this.view.setUint16(at, x, true); }
  i16(x: number): void { const at = this.room(2); this.view.setInt16(at, x, true); }
  f64(x: number): void { const at = this.room(8); this.view.setFloat64(at, x, true); }
  f32(...values: readonly number[]): void {
    let at = this.room(4 * values.length);
    for (const x of values) { this.view.setFloat32(at, x, true); at += 4; }
  }

  /** A whole number from 0 to 2^53, seven bits at a time, the lowest first. */
  count(x: number): void {
    for (; x >= 128; x = Math.floor(x / 128)) this.u8((x % 128) + 128);
    this.u8(x);
  }

  /** A whole number of either sign: 0, -1, 1, -2, 2 ... are stored as 0, 1, 2, 3, 4 ... */
  signed(x: number): void { this.count(x < 0 ? -2 * x - 1 : 2 * x); }

  text(s: string): void {
    const utf8 = new TextEncoder().encode(s);
    this.count(utf8.length);
    this.append(utf8);
  }

  append(other: Uint8Array): void {
    const at = this.room(other.length);
    this.bytes.set(other, at);
  }

  /** What has been written since the last call. */
  take(): Uint8Array<ArrayBuffer> {
    const out = this.bytes.slice(0, this.at);
    this.at = 0;
    return out;
  }
}

/** Reads what Writer wrote. Whatever is not as it should be ends in a WorldFormatError. */
export class Reader {
  private readonly view: DataView;
  private at = 0;

  constructor(private readonly bytes: Uint8Array) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  get left(): number { return this.bytes.length - this.at; }

  private take(n: number): number {
    if (n > this.left) damaged('it ends too early');
    const at = this.at;
    this.at += n;
    return at;
  }

  u8(): number { return this.view.getUint8(this.take(1)); }
  u16(): number { return this.view.getUint16(this.take(2), true); }
  i16(): number { return this.view.getInt16(this.take(2), true); }

  /** A number from `lo` to `hi`. */
  f32(lo: number, hi: number, what: string): number { return within(this.view.getFloat32(this.take(4), true), lo, hi, what); }
  f64(lo: number, hi: number, what: string): number { return within(this.view.getFloat64(this.take(8), true), lo, hi, what); }

  /** At most `max`. */
  count(max: number, what: string): number {
    let x = 0;
    for (let unit = 1; ; unit *= 128) {
      const byte = this.u8();
      x += (byte % 128) * unit;
      if (byte < 128) return within(x, 0, max, what);
      if (unit > max) damaged(`${what} is out of range`);
    }
  }

  signed(max: number, what: string): number {
    const x = this.count(2 * max + 1, what);
    return x % 2 === 0 ? x / 2 : -(x + 1) / 2;
  }

  /**
   * The length of a list, of which every entry takes at least one byte. So nothing is ever allocated for entries that cannot be there. Lists that
   * are too long for this page get a message of their own.
   */
  length(max: number, what: string): number {
    const n = this.count(Number.MAX_SAFE_INTEGER, what);
    if (n > max) throw new WorldFormatError(`This world is too large: it has ${n.toLocaleString('en')} ${what}, and ${max.toLocaleString('en')} is the most that can be opened.`);
    if (n > this.left) damaged(`there is no room for ${n} ${what}`);
    return n;
  }

  text(max: number, what: string): string {
    const n = this.count(max, what);
    const at = this.take(n);
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(this.bytes.subarray(at, at + n));
    } catch {
      return damaged(`${what} is not text`);
    }
  }

  /** One of the entries of a table. */
  entry<T>(table: readonly T[], what: string): T {
    const i = this.count(table.length - 1, what);
    return table[i]!;
  }

  check(sound: boolean, what: string): void { if (!sound) damaged(what); }
}

function within(x: number, lo: number, hi: number, what: string): number {
  // Written so that NaN fails.
  return x >= lo && x <= hi ? x : damaged(`${what} is out of range`);
}

/** Things that occur more than once, each stored once. Two are the same if their bytes are. */
export class Table {
  private readonly known = new Map<string, number>();
  private readonly entries = new Writer();
  private readonly scratch = new Writer();

  /** The index of what `write` writes. */
  add(write: (w: Writer) => void): number {
    write(this.scratch);
    const bytes = this.scratch.take();
    let key = '';
    for (const b of bytes) key += String.fromCharCode(b);
    let index = this.known.get(key);
    if (index === undefined) {
      this.known.set(key, (index = this.known.size));
      this.entries.append(bytes);
    }
    return index;
  }

  writeTo(w: Writer): void {
    w.count(this.known.size);
    w.append(this.entries.take());
  }
}
