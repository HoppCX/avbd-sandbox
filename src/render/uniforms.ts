// Uniform structs are declared once, here in TypeScript, and the WGSL text is generated from the declaration.
// Hand-mirrored offsets are where renderers quietly go wrong; this way there is nothing to keep in sync.

type FieldType = 'f32' | 'u32' | 'vec4f' | 'vec4u' | 'mat4x4f';
type Field = FieldType | readonly [FieldType, number];

const WORDS: Record<FieldType, number> = { f32: 1, u32: 1, vec4f: 4, vec4u: 4, mat4x4f: 16 };

export class UniformStruct<K extends string> {
  readonly words: number;
  readonly wgsl: string;
  readonly f: Float32Array<ArrayBuffer>;
  readonly u: Uint32Array<ArrayBuffer>;
  private readonly offsets: Record<K, number>;

  constructor(name: string, fields: Record<K, Field>) {
    const offsets = {} as Record<K, number>;
    const lines: string[] = [];
    let at = 0;
    for (const key of Object.keys(fields) as K[]) {
      const field = fields[key];
      const [type, count] = typeof field === 'string' ? [field, 0] : field;
      const words = WORDS[type];
      if (count > 0 && words < 4) throw new Error(`${name}.${key}: uniform arrays need a 16-byte stride`);
      const align = Math.min(words, 4);
      at = Math.ceil(at / align) * align;
      offsets[key] = at;
      at += words * Math.max(1, count);
      lines.push(`  ${key}: ${count > 0 ? `array<${type}, ${count}>` : type},`);
    }
    this.offsets = offsets;
    this.words = Math.ceil(at / 4) * 4;
    this.wgsl = `struct ${name} {\n${lines.join('\n')}\n}\n`;
    this.f = new Float32Array(this.words);
    this.u = new Uint32Array(this.f.buffer);
  }

  /** `element` counts in words from the start of the field. */
  set(key: K, values: ArrayLike<number>, element = 0): void { this.f.set(values, this.offsets[key] + element); }
  setU(key: K, values: ArrayLike<number>, element = 0): void { this.u.set(values, this.offsets[key] + element); }
}
