import type { AnchorRef, ChapterParagraph } from "@new-novels/contracts";

/**
 * Pure TypeScript SHA-256 (FIPS 180-4) over UTF-8 encoded text.
 * Zero Node/DOM/IO dependencies so `packages/domain` runs identically everywhere.
 */
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
]);

function encodeUtf8(str: string): Uint8Array {
  return new TextEncoder().encode(str);
}

function rotr(x: number, n: number): number {
  return (x >>> n) | (x << (32 - n));
}

export function sha256Hex(text: string): string {
  const bytes = encodeUtf8(text);
  const bitLen = bytes.length * 8;
  // Pad with 0x80, then zeros, then 64-bit big-endian bit length
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;

  const view = new DataView(padded.buffer);
  const hi = Math.floor(bitLen / 0x100000000);
  const lo = bitLen >>> 0;
  view.setUint32(paddedLen - 8, hi, false);
  view.setUint32(paddedLen - 4, lo, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const w15 = w[i - 15]!;
      const w2 = w[i - 2]!;
      const s0 = rotr(w15, 7) ^ rotr(w15, 18) ^ (w15 >>> 3);
      const s1 = rotr(w2, 17) ^ rotr(w2, 19) ^ (w2 >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i += 1) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i]! + w[i]!) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((v) => v.toString(16).padStart(8, "0"))
    .join("");
}

/**
 * Splits markdown / prose text into Unicode NFC-normalized paragraphs separated by blank lines.
 * `charCount` is exact UTF-16 code unit length (`text.length`), matching Web DOM Range,
 * iOS NSRange/String.utf16, and Android AnnotatedString.
 */
export function splitIntoNormalizedParagraphs(markdown: string): ChapterParagraph[] {
  const normalized = markdown.normalize("NFC").replace(/\r\n?/g, "\n").trim();
  if (!normalized) {
    return [];
  }

  const rawSegments = normalized.split(/\n[ \t]*\n+/);
  const paragraphs: ChapterParagraph[] = [];

  for (const segment of rawSegments) {
    const text = segment.trim().normalize("NFC");
    if (!text) continue;
    paragraphs.push({
      index: paragraphs.length,
      text,
      charCount: text.length
    });
  }

  return paragraphs;
}

export type AnchorValidationResult =
  | { ok: true }
  | { ok: false; reason: string };

/**
 * Validates a cross-platform highlight/annotation anchor against NFC-normalized paragraphs.
 * Checks paragraph bounds, [charStart, charEnd) UTF-16 bounds, exact NFC quote match, and SHA-256.
 */
export function validateAnchor(
  paragraphs: ChapterParagraph[],
  anchor: AnchorRef
): AnchorValidationResult {
  if (!Number.isInteger(anchor.paragraphIndex) || anchor.paragraphIndex < 0) {
    return { ok: false, reason: "paragraphIndex must be a non-negative integer" };
  }

  const paragraph =
    paragraphs.find((p) => p.index === anchor.paragraphIndex) ??
    paragraphs[anchor.paragraphIndex];

  if (!paragraph || paragraph.index !== anchor.paragraphIndex) {
    return {
      ok: false,
      reason: `paragraphIndex ${anchor.paragraphIndex} out of bounds (paragraph count: ${paragraphs.length})`
    };
  }

  const normalizedParagraph = paragraph.text.normalize("NFC");

  if (!Number.isInteger(anchor.charStart) || !Number.isInteger(anchor.charEnd)) {
    return { ok: false, reason: "charStart and charEnd must be integers" };
  }

  if (anchor.charStart < 0 || anchor.charEnd <= anchor.charStart) {
    return {
      ok: false,
      reason: `Invalid UTF-16 offset range [${anchor.charStart}, ${anchor.charEnd})`
    };
  }

  if (anchor.charEnd > normalizedParagraph.length) {
    return {
      ok: false,
      reason: `charEnd ${anchor.charEnd} exceeds paragraph UTF-16 length ${normalizedParagraph.length}`
    };
  }

  const actualSlice = normalizedParagraph.slice(anchor.charStart, anchor.charEnd);
  const expectedQuote = anchor.quoteText.normalize("NFC");

  if (actualSlice !== expectedQuote) {
    return {
      ok: false,
      reason: "Quote text does not match paragraph slice at [charStart, charEnd)"
    };
  }

  const actualHash = sha256Hex(actualSlice);
  if (actualHash !== anchor.quoteSha256.toLowerCase()) {
    return {
      ok: false,
      reason: "quoteSha256 mismatch against normalized quote slice"
    };
  }

  return { ok: true };
}

/**
 * Helper to construct a validated AnchorRef from normalized paragraphs and UTF-16 offsets.
 */
export function buildAnchorRef(input: {
  targetType: AnchorRef["targetType"];
  targetId: string;
  paragraphs: ChapterParagraph[];
  paragraphIndex: number;
  charStart: number;
  charEnd: number;
}): AnchorRef {
  const paragraph = input.paragraphs.find((p) => p.index === input.paragraphIndex);
  if (!paragraph) {
    throw new Error(`Paragraph ${input.paragraphIndex} not found`);
  }
  const normalized = paragraph.text.normalize("NFC");
  if (input.charStart < 0 || input.charEnd <= input.charStart || input.charEnd > normalized.length) {
    throw new Error(
      `Invalid anchor slice [${input.charStart}, ${input.charEnd}) for length ${normalized.length}`
    );
  }
  const quoteText = normalized.slice(input.charStart, input.charEnd);
  const prefixContext = normalized.slice(Math.max(0, input.charStart - 24), input.charStart);
  const suffixContext = normalized.slice(
    input.charEnd,
    Math.min(normalized.length, input.charEnd + 24)
  );
  return {
    targetType: input.targetType,
    targetId: input.targetId,
    paragraphIndex: input.paragraphIndex,
    charStart: input.charStart,
    charEnd: input.charEnd,
    quoteText,
    quoteSha256: sha256Hex(quoteText),
    prefixContext,
    suffixContext
  };
}
