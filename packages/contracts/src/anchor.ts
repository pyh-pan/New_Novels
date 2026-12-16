import { z } from "zod";

export const anchorTargetTypeSchema = z.enum(["chapter", "turn"]);

/**
 * Cross-platform text highlight anchor.
 * Offsets are 0-based half-open [charStart, charEnd) UTF-16 code unit indices
 * against the server's Unicode NFC-normalized paragraph string — identical
 * across Web DOM Range, iOS NSRange/String.utf16, and Android AnnotatedString.
 */
export const anchorRefSchema = z
  .object({
    targetType: anchorTargetTypeSchema,
    targetId: z.string().min(1),
    paragraphIndex: z.number().int().min(0),
    charStart: z.number().int().min(0),
    charEnd: z.number().int().min(1),
    quoteText: z.string().min(1).max(2000),
    quoteSha256: z.string().regex(/^[a-f0-9]{64}$/),
    prefixContext: z.string().max(64).default(""),
    suffixContext: z.string().max(64).default("")
  })
  .refine((v) => v.charEnd > v.charStart, {
    message: "charEnd must be greater than charStart",
    path: ["charEnd"]
  });

export type AnchorTargetType = z.infer<typeof anchorTargetTypeSchema>;
export type AnchorRef = z.infer<typeof anchorRefSchema>;

export const highlightColorSchema = z.enum(["amber", "sage", "crimson", "slate"]);
export type HighlightColor = z.infer<typeof highlightColorSchema>;
