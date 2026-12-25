/** Binary CGM encoding helpers (ISO/IEC 8632-3). Big-endian. */

export class ByteWriter {
  private bytes: number[] = [];

  get length(): number {
    return this.bytes.length;
  }

  u8(v: number): void {
    this.bytes.push(v & 0xff);
  }

  u16(v: number): void {
    this.bytes.push((v >> 8) & 0xff, v & 0xff);
  }

  i16(v: number): void {
    this.u16(v < 0 ? v + 0x10000 : v);
  }

  i32(v: number): void {
    const n = v | 0;
    this.bytes.push((n >> 24) & 0xff, (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff);
  }

  f32(v: number): void {
    const buf = new ArrayBuffer(4);
    new DataView(buf).setFloat32(0, v, false);
    const u = new Uint8Array(buf);
    this.bytes.push(u[0], u[1], u[2], u[3]);
  }

  bytesOf(arr: ArrayLike<number>): void {
    for (let i = 0; i < arr.length; i++) this.bytes.push(arr[i] & 0xff);
  }

  toUint8Array(): Uint8Array {
    return Uint8Array.from(this.bytes);
  }
}

export class ByteReader {
  offset = 0;
  constructor(public readonly data: Uint8Array) {}

  get remaining(): number {
    return this.data.length - this.offset;
  }

  u8(): number {
    return this.data[this.offset++];
  }

  u16(): number {
    const v = (this.data[this.offset] << 8) | this.data[this.offset + 1];
    this.offset += 2;
    return v;
  }

  i16(): number {
    const v = this.u16();
    return v > 0x7fff ? v - 0x10000 : v;
  }

  i32(): number {
    const v =
      (this.data[this.offset] << 24) |
      (this.data[this.offset + 1] << 16) |
      (this.data[this.offset + 2] << 8) |
      this.data[this.offset + 3];
    this.offset += 4;
    return v;
  }

  f32(): number {
    const v = new DataView(this.data.buffer, this.data.byteOffset + this.offset, 4).getFloat32(0, false);
    this.offset += 4;
    return v;
  }

  slice(n: number): Uint8Array {
    const s = this.data.subarray(this.offset, this.offset + n);
    this.offset += n;
    return s;
  }
}

export interface CgmPrecisions {
  integer: 8 | 16 | 24 | 32;
  realMode: "float" | "fixed";
  realWhole: number;
  realFrac: number;
  vdcInteger: 16 | 32;
  vdcRealMode: "float" | "fixed";
  vdcRealWhole: number;
  vdcRealFrac: number;
  index: number;
  colour: number;
  colourIndex: number;
  vdcType: "integer" | "real";
  colourMode: "indexed" | "direct";
  colourTable: [number, number, number][];
}

export function defaultPrecisions(): CgmPrecisions {
  return {
    integer: 16,
    realMode: "fixed",
    realWhole: 16,
    realFrac: 16,
    vdcInteger: 16,
    vdcRealMode: "fixed",
    vdcRealWhole: 16,
    vdcRealFrac: 16,
    index: 16,
    colour: 8,
    colourIndex: 8,
    vdcType: "integer",
    colourMode: "indexed",
    colourTable: [
      [255, 255, 255],
      [0, 0, 0],
      [255, 0, 0],
      [0, 255, 0],
      [0, 0, 255],
    ],
  };
}

export function writeCommand(w: ByteWriter, cls: number, id: number, params: Uint8Array): void {
  const len = params.length;
  if (len < 31) {
    w.u16((cls << 12) | (id << 5) | len);
    w.bytesOf(params);
    if (len % 2 === 1) w.u8(0);
    return;
  }
  w.u16((cls << 12) | (id << 5) | 31);
  let remaining = len;
  let offset = 0;
  while (remaining > 0) {
    const chunk = Math.min(remaining, 0x7fff);
    remaining -= chunk;
    const more = remaining > 0 ? 0x8000 : 0;
    w.u16(more | chunk);
    w.bytesOf(params.subarray(offset, offset + chunk));
    if (chunk % 2 === 1) w.u8(0);
    offset += chunk;
  }
}

export function readCommand(
  r: ByteReader,
): { cls: number; id: number; params: Uint8Array } | null {
  if (r.remaining < 2) return null;
  const header = r.u16();
  const cls = (header >> 12) & 0xf;
  const id = (header >> 5) & 0x7f;
  let len = header & 0x1f;
  const chunks: Uint8Array[] = [];
  if (len === 31) {
    let more = true;
    let total = 0;
    while (more) {
      if (r.remaining < 2) break;
      const part = r.u16();
      more = (part & 0x8000) !== 0;
      const plen = part & 0x7fff;
      chunks.push(r.slice(plen));
      if (plen % 2 === 1 && r.remaining) r.u8();
      total += plen;
    }
    const params = new Uint8Array(total);
    let o = 0;
    for (const c of chunks) {
      params.set(c, o);
      o += c.length;
    }
    return { cls, id, params };
  }
  const params = r.slice(len);
  if (len % 2 === 1 && r.remaining) r.u8();
  return { cls, id, params };
}

export class ParamWriter {
  readonly w = new ByteWriter();
  constructor(private p: CgmPrecisions) {}

  integer(v: number): void {
    if (this.p.integer === 8) this.w.u8(v & 0xff);
    else if (this.p.integer === 32) this.w.i32(v);
    else this.w.i16(v);
  }

  index(v: number): void {
    if (this.p.index <= 8) this.w.u8(v & 0xff);
    else this.w.i16(v);
  }

  enumerated(v: number): void {
    this.w.i16(v);
  }

  real(v: number): void {
    writeReal(this.w, v, this.p.realMode, this.p.realWhole, this.p.realFrac);
  }

  vdc(v: number): void {
    if (this.p.vdcType === "integer") {
      if (this.p.vdcInteger === 32) this.w.i32(Math.round(v));
      else this.w.i16(Math.round(v));
    } else {
      writeReal(this.w, v, this.p.vdcRealMode, this.p.vdcRealWhole, this.p.vdcRealFrac);
    }
  }

  point(x: number, y: number): void {
    this.vdc(x);
    this.vdc(y);
  }

  colourDirect(r: number, g: number, b: number): void {
    const max = (1 << this.p.colour) - 1;
    const scale = max / 255;
    const wr = (n: number) => {
      const v = Math.round(n * scale);
      if (this.p.colour <= 8) this.w.u8(v);
      else this.w.u16(v);
    };
    wr(r);
    wr(g);
    wr(b);
  }

  colour(hex: string): void {
    const { r, g, b } = parseHex(hex);
    if (this.p.colourMode === "direct") this.colourDirect(r, g, b);
    else {
      this.w.u8(nearestIndex(this.p.colourTable, r, g, b));
    }
  }

  string(s: string): void {
    const enc = new TextEncoder().encode(s);
    if (enc.length < 255) {
      this.w.u8(enc.length);
      this.w.bytesOf(enc);
    } else {
      this.w.u8(255);
      let remaining = enc.length;
      let offset = 0;
      while (remaining > 0) {
        const chunk = Math.min(remaining, 0x7fff);
        remaining -= chunk;
        this.w.u16((remaining > 0 ? 0x8000 : 0) | chunk);
        this.w.bytesOf(enc.subarray(offset, offset + chunk));
        offset += chunk;
      }
    }
  }

  /** Length-prefixed structured data record. */
  sdr(members: { type: number; values: SdrValue[] }[]): void {
    const inner = new ParamWriter(this.p);
    inner.integer(members.length);
    for (const m of members) {
      inner.index(m.type);
      inner.integer(m.values.length);
      for (const v of m.values) writeSdrValue(inner, m.type, v);
    }
    const bytes = inner.w.toUint8Array();
    if (bytes.length < 255) {
      this.w.u8(bytes.length);
      this.w.bytesOf(bytes);
    } else {
      this.w.u8(255);
      this.w.u16(bytes.length);
      this.w.bytesOf(bytes);
      if (bytes.length % 2 === 1) this.w.u8(0);
    }
  }

  toUint8Array(): Uint8Array {
    return this.w.toUint8Array();
  }
}

export type SdrValue = string | number;

function writeSdrValue(w: ParamWriter, type: number, v: SdrValue): void {
  if (type === 13 || type === 14) w.string(String(v));
  else if (type === 5 || type === 6) w.integer(Number(v));
  else if (type === 11 || type === 4 || type === 8) w.index(Number(v));
  else if (type === 12) w.real(Number(v));
  else if (type === 16) w.vdc(Number(v));
  else w.string(String(v));
}

export class ParamReader {
  offset = 0;
  constructor(
    public readonly data: Uint8Array,
    private p: CgmPrecisions,
  ) {}

  get remaining(): number {
    return this.data.length - this.offset;
  }

  integer(): number {
    if (this.p.integer === 8) {
      const v = this.data[this.offset++];
      return v > 127 ? v - 256 : v;
    }
    if (this.p.integer === 32) {
      const v =
        (this.data[this.offset] << 24) |
        (this.data[this.offset + 1] << 16) |
        (this.data[this.offset + 2] << 8) |
        this.data[this.offset + 3];
      this.offset += 4;
      return v;
    }
    const v = (this.data[this.offset] << 8) | this.data[this.offset + 1];
    this.offset += 2;
    return v > 0x7fff ? v - 0x10000 : v;
  }

  index(): number {
    if (this.p.index <= 8) return this.data[this.offset++];
    const v = (this.data[this.offset] << 8) | this.data[this.offset + 1];
    this.offset += 2;
    return v > 0x7fff ? v - 0x10000 : v;
  }

  enumerated(): number {
    const v = (this.data[this.offset] << 8) | this.data[this.offset + 1];
    this.offset += 2;
    return v > 0x7fff ? v - 0x10000 : v;
  }

  real(): number {
    return this.readReal(this.p.realMode, this.p.realWhole, this.p.realFrac);
  }

  vdc(): number {
    if (this.p.vdcType === "integer") {
      if (this.p.vdcInteger === 32) {
        const v =
          (this.data[this.offset] << 24) |
          (this.data[this.offset + 1] << 16) |
          (this.data[this.offset + 2] << 8) |
          this.data[this.offset + 3];
        this.offset += 4;
        return v;
      }
      const v = (this.data[this.offset] << 8) | this.data[this.offset + 1];
      this.offset += 2;
      return v > 0x7fff ? v - 0x10000 : v;
    }
    return this.readReal(this.p.vdcRealMode, this.p.vdcRealWhole, this.p.vdcRealFrac);
  }

  point(): { x: number; y: number } {
    return { x: this.vdc(), y: this.vdc() };
  }

  colour(): string {
    if (this.p.colourMode === "direct") {
      const rd = () => {
        if (this.p.colour <= 8) return this.data[this.offset++];
        const v = (this.data[this.offset] << 8) | this.data[this.offset + 1];
        this.offset += 2;
        const max = (1 << this.p.colour) - 1;
        return Math.round((v / max) * 255);
      };
      return rgbHex(rd(), rd(), rd());
    }
    const ix = this.p.colourIndex <= 8 ? this.data[this.offset++] : this.index();
    const c = this.p.colourTable[ix] || [0, 0, 0];
    return rgbHex(c[0], c[1], c[2]);
  }

  string(): string {
    if (this.offset >= this.data.length) return "";
    let len = this.data[this.offset++];
    if (len === 255) {
      const bytes: number[] = [];
      let more = true;
      while (more && this.offset + 1 < this.data.length) {
        const part = (this.data[this.offset] << 8) | this.data[this.offset + 1];
        this.offset += 2;
        more = (part & 0x8000) !== 0;
        const plen = part & 0x7fff;
        for (let i = 0; i < plen; i++) bytes.push(this.data[this.offset++]);
      }
      return new TextDecoder().decode(Uint8Array.from(bytes));
    }
    const slice = this.data.subarray(this.offset, this.offset + len);
    this.offset += len;
    return new TextDecoder().decode(slice);
  }

  sdr(): { type: number; values: SdrValue[] }[] {
    if (this.offset >= this.data.length) return [];
    let len = this.data[this.offset++];
    if (len === 255) {
      len = (this.data[this.offset] << 8) | this.data[this.offset + 1];
      this.offset += 2;
    }
    const end = Math.min(this.data.length, this.offset + len);
    const inner = new ParamReader(this.data.subarray(this.offset, end), this.p);
    this.offset = end;
    const members: { type: number; values: SdrValue[] }[] = [];
    if (inner.remaining < 2) return members;
    const n = inner.integer();
    for (let i = 0; i < n && inner.remaining > 0; i++) {
      const type = inner.index();
      const count = inner.integer();
      const values: SdrValue[] = [];
      for (let j = 0; j < count; j++) values.push(readSdrValue(inner, type));
      members.push({ type, values });
    }
    return members;
  }

  private readReal(mode: "float" | "fixed", whole: number, frac: number): number {
    if (mode === "float") {
      // REAL PRECISION (0, 9, 23) is IEEE-754 binary32 in 32 bits; (0, 12, 52) is binary64.
      if (whole + frac <= 32) {
        const v = new DataView(this.data.buffer, this.data.byteOffset + this.offset, 4).getFloat32(0, false);
        this.offset += 4;
        return v;
      }
      const v = new DataView(this.data.buffer, this.data.byteOffset + this.offset, 8).getFloat64(0, false);
      this.offset += 8;
      return v;
    }
    const bits = whole + frac;
    if (bits <= 32) {
      let v =
        (this.data[this.offset] << 24) |
        (this.data[this.offset + 1] << 16) |
        (this.data[this.offset + 2] << 8) |
        this.data[this.offset + 3];
      this.offset += 4;
      v = v | 0;
      return v / 2 ** frac;
    }
    this.offset += 8;
    return 0;
  }
}

function readSdrValue(r: ParamReader, type: number): SdrValue {
  if (type === 13 || type === 14) return r.string();
  if (type === 5 || type === 6) return r.integer();
  if (type === 11 || type === 4 || type === 8) return r.index();
  if (type === 9) return r.real();
  if (type === 16) return r.vdc();
  return r.string();
}

function writeReal(
  w: ByteWriter,
  v: number,
  mode: "float" | "fixed",
  whole: number,
  frac: number,
): void {
  if (mode === "float") {
    if (whole + frac <= 32) w.f32(v);
    else {
      const buf = new ArrayBuffer(8);
      new DataView(buf).setFloat64(0, v, false);
      w.bytesOf(new Uint8Array(buf));
    }
    return;
  }
  const scaled = Math.round(v * 2 ** frac);
  if (whole + frac <= 32) w.i32(scaled);
  else {
    w.i32(0);
    w.i32(scaled);
  }
}

export function parseHex(hex: string): { r: number; g: number; b: number } {
  const h = hex.replace("#", "");
  const full = h.length === 3 ? h.split("").map((c) => c + c).join("") : h.padEnd(6, "0");
  return {
    r: parseInt(full.slice(0, 2), 16) || 0,
    g: parseInt(full.slice(2, 4), 16) || 0,
    b: parseInt(full.slice(4, 6), 16) || 0,
  };
}

export function rgbHex(r: number, g: number, b: number): string {
  const h = (n: number) => n.toString(16).padStart(2, "0");
  return `#${h(r)}${h(g)}${h(b)}`;
}

function nearestIndex(table: [number, number, number][], r: number, g: number, b: number): number {
  let best = 0;
  let bestD = Infinity;
  for (let i = 0; i < table.length; i++) {
    const d = (table[i][0] - r) ** 2 + (table[i][1] - g) ** 2 + (table[i][2] - b) ** 2;
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return best;
}

export async function maybeGunzip(data: Uint8Array): Promise<Uint8Array> {
  if (data.length >= 2 && data[0] === 0x1f && data[1] === 0x8b) {
    if (typeof DecompressionStream === "undefined") {
      throw new Error("解压 gzip CGM 需要浏览器支持 DecompressionStream。");
    }
    const copy = new Uint8Array(data.byteLength);
    copy.set(data);
    const stream = new Blob([copy]).stream().pipeThrough(new DecompressionStream("gzip"));
    const buf = await new Response(stream).arrayBuffer();
    return new Uint8Array(buf);
  }
  return data;
}
