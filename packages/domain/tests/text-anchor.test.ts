import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  buildAnchorRef,
  sha256Hex,
  splitIntoNormalizedParagraphs,
  validateAnchor
} from "../src/text-anchor";

function nodeSha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

describe("text-anchor", () => {
  it("matches Node crypto SHA-256 across ASCII, CJK, emoji, and empty strings", () => {
    const samples = [
      "",
      "hello world",
      "波洛病倒在伦敦的时候，天气也像患了同一种病。",
      "🔍 莫格街四楼后房 — café",
      "a".repeat(1024)
    ];
    for (const s of samples) {
      expect(sha256Hex(s)).toBe(nodeSha256(s));
    }
  });

  it("splits markdown into Unicode NFC paragraphs with exact UTF-16 charCount", () => {
    // e + combining acute accent (NFD, 2 UTF-16 code units) -> NFC é (1 UTF-16 code unit)
    const nfd = "Cafe\u0301 里的证词。\r\n\r\n   第二段包含表情🔍和中文。  \n\n\n第三段";
    const paras = splitIntoNormalizedParagraphs(nfd);

    expect(paras).toHaveLength(3);
    expect(paras[0]).toEqual({
      index: 0,
      text: "Café 里的证词。",
      charCount: "Café 里的证词。".length
    });
    expect(paras[1]!.index).toBe(1);
    expect(paras[1]!.text).toBe("第二段包含表情🔍和中文。");
    // 🔍 is a surrogate pair = 2 UTF-16 code units
    expect(paras[1]!.charCount).toBe("第二段包含表情🔍和中文。".length);
    expect(paras[2]).toEqual({
      index: 2,
      text: "第三段",
      charCount: 3
    });
  });

  it("validates exact UTF-16 anchors including NFD quote normalization and rejects tampering", () => {
    const paras = splitIntoNormalizedParagraphs("Café 门锁从里面反锁。\n\n左轮手枪少了一支。");
    const anchor = buildAnchorRef({
      targetType: "chapter",
      targetId: "chapter-1",
      paragraphs: paras,
      paragraphIndex: 0,
      charStart: 0,
      charEnd: 4
    });

    expect(anchor.quoteText).toBe("Café");
    expect(validateAnchor(paras, anchor)).toEqual({ ok: true });

    // NFD quoteText still matches NFC paragraph slice
    expect(validateAnchor(paras, { ...anchor, quoteText: "Cafe\u0301" })).toEqual({ ok: true });

    // Out-of-bounds paragraph
    expect(validateAnchor(paras, { ...anchor, paragraphIndex: 5 }).ok).toBe(false);

    // Out-of-bounds charEnd
    expect(validateAnchor(paras, { ...anchor, charEnd: 999 }).ok).toBe(false);

    // Mismatched quoteText
    expect(validateAnchor(paras, { ...anchor, quoteText: "门锁从里" }).ok).toBe(false);

    // Mismatched SHA-256
    expect(validateAnchor(paras, { ...anchor, quoteSha256: "0".repeat(64) }).ok).toBe(false);
  });
});
