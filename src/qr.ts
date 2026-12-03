export type QrSegment = { mode: "byte" | "numeric"; data: string };
export type QrEcLevel = "L" | "M" | "Q" | "H";
export interface QrCode { version: number; size: number; ecLevel: QrEcLevel; modules: boolean[][]; }

// Indexed by version (index 0 unused).
const ECC_PER_BLOCK: Record<QrEcLevel, number[]> = {
  L: [0, 7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30, 28, 28, 28, 28, 30, 30, 26, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
  M: [0, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28],
  Q: [0, 13, 22, 18, 26, 18, 24, 18, 22, 20, 24, 28, 26, 24, 20, 30, 24, 28, 28, 26, 30, 28, 30, 30, 30, 30, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
  H: [0, 17, 28, 22, 16, 22, 28, 26, 26, 24, 28, 24, 28, 22, 24, 24, 30, 28, 28, 26, 28, 30, 24, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
};
const NUM_BLOCKS: Record<QrEcLevel, number[]> = {
  L: [0, 1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8, 8, 9, 9, 10, 12, 12, 12, 13, 14, 15, 16, 17, 18, 19, 19, 20, 21, 22, 24, 25],
  M: [0, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49],
  Q: [0, 1, 1, 2, 2, 4, 4, 6, 6, 8, 8, 8, 10, 12, 16, 12, 17, 16, 18, 21, 20, 23, 23, 25, 27, 29, 34, 34, 35, 38, 40, 43, 45, 48, 51, 53, 56, 59, 62, 65, 68],
  H: [0, 1, 1, 2, 4, 4, 4, 5, 6, 8, 8, 11, 11, 16, 16, 18, 16, 19, 21, 25, 25, 25, 34, 30, 32, 35, 37, 40, 42, 45, 48, 51, 54, 57, 60, 63, 66, 70, 74, 77, 81],
};
const EC_FORMAT_BITS: Record<QrEcLevel, number> = { L: 1, M: 0, Q: 3, H: 2 };

function checkVersion(version: number): void {
  if (!Number.isInteger(version) || version < 1 || version > 40) throw new Error("QR_BAD_VERSION");
}

function utf8(s: string): number[] {
  const out: number[] = [];
  for (const ch of s) {
    let c = ch.codePointAt(0)!;
    if (c >= 0xd800 && c <= 0xdfff) c = 0xfffd;
    if (c < 0x80) out.push(c);
    else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
    else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
  }
  return out;
}

function checkNumeric(data: string): void {
  if (!/^[0-9]*$/.test(data)) throw new Error("QR_BAD_NUMERIC");
}

function charCountBits(mode: QrSegment["mode"], version: number): number {
  const tier = version < 10 ? 0 : version < 27 ? 1 : 2;
  return mode === "numeric" ? [10, 12, 14][tier] : [8, 16, 16][tier];
}

function segmentPayloadBits(seg: QrSegment): number {
  if (seg.mode === "byte") return utf8(seg.data).length * 8;
  checkNumeric(seg.data);
  const n = seg.data.length;
  return Math.floor(n / 3) * 10 + [0, 4, 7][n % 3];
}

function segmentCount(seg: QrSegment): number {
  return seg.mode === "byte" ? utf8(seg.data).length : seg.data.length;
}

export function qrSegmentsBitLength(segments: QrSegment[], version: number): number {
  checkVersion(version);
  let bits = 0;
  for (const seg of segments) {
    const ccBits = charCountBits(seg.mode, version);
    if (segmentCount(seg) >= 1 << ccBits) return Infinity;
    bits += 4 + ccBits + segmentPayloadBits(seg);
  }
  return bits;
}

function rawDataModules(version: number): number {
  let result = (16 * version + 128) * version + 64;
  if (version >= 2) {
    const numAlign = Math.floor(version / 7) + 2;
    result -= (25 * numAlign - 10) * numAlign - 55;
    if (version >= 7) result -= 36;
  }
  return result;
}

function dataCodewords(version: number, ec: QrEcLevel): number {
  return Math.floor(rawDataModules(version) / 8) - ECC_PER_BLOCK[ec][version] * NUM_BLOCKS[ec][version];
}

export function qrDataCapacityBits(version: number, ecLevel: QrEcLevel): number {
  checkVersion(version);
  return dataCodewords(version, ecLevel) * 8;
}

function appendBits(bits: number[], value: number, len: number): void {
  for (let i = len - 1; i >= 0; i--) bits.push((value >>> i) & 1);
}

function encodeData(segments: QrSegment[], version: number, ec: QrEcLevel): number[] {
  const bits: number[] = [];
  for (const seg of segments) {
    appendBits(bits, seg.mode === "numeric" ? 1 : 4, 4);
    appendBits(bits, segmentCount(seg), charCountBits(seg.mode, version));
    if (seg.mode === "byte") for (const b of utf8(seg.data)) appendBits(bits, b, 8);
    else for (let i = 0; i < seg.data.length; i += 3) {
      const chunk = seg.data.slice(i, i + 3);
      appendBits(bits, parseInt(chunk, 10), chunk.length * 3 + 1);
    }
  }
  const capacity = dataCodewords(version, ec) * 8;
  appendBits(bits, 0, Math.min(4, capacity - bits.length));
  appendBits(bits, 0, (8 - (bits.length % 8)) % 8);
  for (let pad = 0xec; bits.length < capacity; pad ^= 0xec ^ 0x11) appendBits(bits, pad, 8);
  const bytes: number[] = [];
  for (let i = 0; i < bits.length; i += 8) {
    let b = 0;
    for (let j = 0; j < 8; j++) b = (b << 1) | bits[i + j];
    bytes.push(b);
  }
  return bytes;
}

function gfMul(x: number, y: number): number {
  let z = 0;
  for (let i = 7; i >= 0; i--) {
    z = (z << 1) ^ ((z >>> 7) * 0x11d);
    z ^= ((y >>> i) & 1) * x;
  }
  return z;
}

function rsDivisor(degree: number): number[] {
  const result = new Array<number>(degree).fill(0);
  result[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < degree; j++) {
      result[j] = gfMul(result[j], root);
      if (j + 1 < degree) result[j] ^= result[j + 1];
    }
    root = gfMul(root, 0x02);
  }
  return result;
}

function rsRemainder(data: number[], divisor: number[]): number[] {
  const result = new Array<number>(divisor.length).fill(0);
  for (const b of data) {
    const factor = b ^ result.shift()!;
    result.push(0);
    divisor.forEach((coef, i) => (result[i] ^= gfMul(coef, factor)));
  }
  return result;
}

function addEccAndInterleave(data: number[], version: number, ec: QrEcLevel): number[] {
  const numBlocks = NUM_BLOCKS[ec][version];
  const eccLen = ECC_PER_BLOCK[ec][version];
  const rawCodewords = Math.floor(rawDataModules(version) / 8);
  const numShort = numBlocks - (rawCodewords % numBlocks);
  const shortLen = Math.floor(rawCodewords / numBlocks);
  const divisor = rsDivisor(eccLen);
  const blocks: number[][] = [];
  for (let i = 0, k = 0; i < numBlocks; i++) {
    const dataLen = shortLen - eccLen + (i < numShort ? 0 : 1);
    const dat = data.slice(k, k + dataLen);
    k += dataLen;
    const block = dat.concat(rsRemainder(dat, divisor));
    if (i < numShort) block.splice(dat.length, 0, -1);
    blocks.push(block);
  }
  const result: number[] = [];
  for (let i = 0; i < blocks[0].length; i++) {
    for (const block of blocks) if (block[i] !== -1) result.push(block[i]);
  }
  return result;
}

function alignmentPositions(version: number): number[] {
  if (version === 1) return [];
  const numAlign = Math.floor(version / 7) + 2;
  const size = version * 4 + 17;
  const step = version === 32 ? 26 : Math.ceil((version * 4 + 4) / (numAlign * 2 - 2)) * 2;
  const result = [6];
  for (let pos = size - 7; result.length < numAlign; pos -= step) result.splice(1, 0, pos);
  return result;
}

type Grid = { size: number; dark: boolean[][]; fixed: boolean[][] };

function newGrid(size: number): Grid {
  const make = () => Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  return { size, dark: make(), fixed: make() };
}

function setFixed(g: Grid, x: number, y: number, dark: boolean): void {
  g.dark[y][x] = dark;
  g.fixed[y][x] = true;
}

function drawFinder(g: Grid, cx: number, cy: number): void {
  for (let dy = -4; dy <= 4; dy++) {
    for (let dx = -4; dx <= 4; dx++) {
      const x = cx + dx, y = cy + dy;
      if (x < 0 || y < 0 || x >= g.size || y >= g.size) continue;
      const d = Math.max(Math.abs(dx), Math.abs(dy));
      setFixed(g, x, y, d !== 2 && d !== 4);
    }
  }
}

function drawAlignment(g: Grid, cx: number, cy: number): void {
  for (let dy = -2; dy <= 2; dy++) {
    for (let dx = -2; dx <= 2; dx++) setFixed(g, cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
  }
}

function drawFormatBits(g: Grid, ec: QrEcLevel, mask: number): void {
  const data = (EC_FORMAT_BITS[ec] << 3) | mask;
  let rem = data;
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  const bits = ((data << 10) | rem) ^ 0x5412;
  const bit = (i: number) => ((bits >>> i) & 1) === 1;
  const n = g.size;
  for (let i = 0; i <= 5; i++) setFixed(g, 8, i, bit(i));
  setFixed(g, 8, 7, bit(6));
  setFixed(g, 8, 8, bit(7));
  setFixed(g, 7, 8, bit(8));
  for (let i = 9; i < 15; i++) setFixed(g, 14 - i, 8, bit(i));
  for (let i = 0; i < 8; i++) setFixed(g, n - 1 - i, 8, bit(i));
  for (let i = 8; i < 15; i++) setFixed(g, 8, n - 15 + i, bit(i));
  setFixed(g, 8, n - 8, true);
}

function drawVersionBits(g: Grid, version: number): void {
  if (version < 7) return;
  let rem = version;
  for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
  const bits = (version << 12) | rem;
  for (let i = 0; i < 18; i++) {
    const bit = ((bits >>> i) & 1) === 1;
    const a = g.size - 11 + (i % 3), b = Math.floor(i / 3);
    setFixed(g, a, b, bit);
    setFixed(g, b, a, bit);
  }
}

function drawFunctionPatterns(g: Grid, version: number, ec: QrEcLevel): void {
  const n = g.size;
  for (let i = 0; i < n; i++) {
    setFixed(g, 6, i, i % 2 === 0);
    setFixed(g, i, 6, i % 2 === 0);
  }
  drawFinder(g, 3, 3);
  drawFinder(g, n - 4, 3);
  drawFinder(g, 3, n - 4);
  const pos = alignmentPositions(version);
  const last = pos.length - 1;
  for (let i = 0; i <= last; i++) {
    for (let j = 0; j <= last; j++) {
      const corner = (i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0);
      if (!corner) drawAlignment(g, pos[i], pos[j]);
    }
  }
  drawFormatBits(g, ec, 0);
  drawVersionBits(g, version);
}

function drawCodewords(g: Grid, codewords: number[]): void {
  const n = g.size;
  let i = 0;
  for (let right = n - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < n; vert++) {
      for (let j = 0; j < 2; j++) {
        const x = right - j;
        const upward = ((right + 1) & 2) === 0;
        const y = upward ? n - 1 - vert : vert;
        if (g.fixed[y][x] || i >= codewords.length * 8) continue;
        g.dark[y][x] = ((codewords[i >>> 3] >>> (7 - (i & 7))) & 1) === 1;
        i++;
      }
    }
  }
}

const MASKS: ((x: number, y: number) => boolean)[] = [
  (x, y) => (x + y) % 2 === 0,
  (_x, y) => y % 2 === 0,
  (x) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

function applyMask(g: Grid, mask: number): void {
  const f = MASKS[mask];
  for (let y = 0; y < g.size; y++) {
    for (let x = 0; x < g.size; x++) if (!g.fixed[y][x] && f(x, y)) g.dark[y][x] = !g.dark[y][x];
  }
}

function lineRunPenalty(line: boolean[]): number {
  let penalty = 0;
  let run = 1;
  for (let i = 1; i <= line.length; i++) {
    if (i < line.length && line[i] === line[i - 1]) run++;
    else {
      if (run >= 5) penalty += run - 2;
      run = 1;
    }
  }
  return penalty;
}

function lineFinderPenalty(line: boolean[]): number {
  const pattern = [true, false, true, true, true, false, true];
  const at = (i: number) => i >= 0 && i < line.length && line[i];
  let count = 0;
  for (let i = 0; i + 7 <= line.length; i++) {
    if (!pattern.every((p, k) => line[i + k] === p)) continue;
    const lightBefore = [1, 2, 3, 4].every((k) => !at(i - k));
    const lightAfter = [0, 1, 2, 3].every((k) => !at(i + 7 + k));
    if (lightBefore || lightAfter) count++;
  }
  return count * 40;
}

function penaltyScore(m: boolean[][]): number {
  const n = m.length;
  const cols = Array.from({ length: n }, (_, x) => m.map((row) => row[x]));
  let score = 0;
  let dark = 0;
  for (const line of [...m, ...cols]) score += lineRunPenalty(line) + lineFinderPenalty(line);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      if (m[y][x]) dark++;
      if (x < n - 1 && y < n - 1 && m[y][x] === m[y][x + 1] && m[y][x] === m[y + 1][x] && m[y][x] === m[y + 1][x + 1]) score += 3;
    }
  }
  const total = n * n;
  score += (Math.ceil(Math.abs(dark * 20 - total * 10) / total) - 1) * 10;
  return score;
}

function cloneGrid(g: Grid): Grid {
  return { size: g.size, dark: g.dark.map((r) => r.slice()), fixed: g.fixed };
}

export function encodeQr(
  segments: QrSegment[],
  opts: { ecLevel?: QrEcLevel; minVersion?: number; maxVersion?: number } = {},
): QrCode {
  const ec = opts.ecLevel ?? "L";
  const minVersion = opts.minVersion ?? 1;
  const maxVersion = opts.maxVersion ?? 40;
  checkVersion(minVersion);
  checkVersion(maxVersion);
  let version = minVersion;
  while (version <= maxVersion && qrSegmentsBitLength(segments, version) > qrDataCapacityBits(version, ec)) version++;
  if (version > maxVersion) throw new Error("QR_TOO_LARGE");

  const codewords = addEccAndInterleave(encodeData(segments, version, ec), version, ec);
  const base = newGrid(version * 4 + 17);
  drawFunctionPatterns(base, version, ec);
  drawCodewords(base, codewords);

  let best: Grid | undefined;
  let bestScore = Infinity;
  for (let mask = 0; mask < 8; mask++) {
    const g = cloneGrid(base);
    applyMask(g, mask);
    drawFormatBits(g, ec, mask);
    const score = penaltyScore(g.dark);
    if (score < bestScore) {
      best = g;
      bestScore = score;
    }
  }
  return { version, size: base.size, ecLevel: ec, modules: best!.dark };
}

export function qrToSvg(qr: QrCode, opts: { border?: number } = {}): string {
  const border = opts.border ?? 4;
  const dim = qr.size + border * 2;
  const parts: string[] = [];
  qr.modules.forEach((row, y) =>
    row.forEach((dark, x) => {
      if (dark) parts.push(`M${x + border},${y + border}h1v1h-1z`);
    }),
  );
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" version="1.1" viewBox="0 0 ${dim} ${dim}" shape-rendering="crispEdges">` +
    `<rect width="100%" height="100%" fill="#ffffff"/>` +
    `<path d="${parts.join("")}" fill="#000000"/>` +
    `</svg>`
  );
}
