import type { AnchorTargetType, HighlightColor, TextHighlightDto } from "@new-novels/contracts";

export interface DraftSelectionAnchor {
  targetType: AnchorTargetType;
  targetId: string;
  paragraphIndex: number;
  charStart: number;
  charEnd: number;
  quoteText: string;
  prefixContext: string;
  suffixContext: string;
  sourceLabel: string;
  rect: {
    top: number;
    bottom: number;
    left: number;
    right: number;
    width: number;
    height: number;
  };
}

export interface TextSegment {
  start: number;
  end: number;
  text: string;
  highlights: TextHighlightDto[];
  primaryColor: HighlightColor | null;
}

function findAnchorContainer(node: Node | null): HTMLElement | null {
  let curr: Node | null = node;
  while (curr) {
    if (curr.nodeType === 1) {
      const el = curr as HTMLElement;
      if (
        el.hasAttribute("data-anchor-target-type") &&
        el.hasAttribute("data-anchor-target-id") &&
        el.hasAttribute("data-paragraph-index")
      ) {
        return el;
      }
    }
    curr = curr.parentNode;
  }
  return null;
}

function getOffsetWithinElement(container: HTMLElement, targetNode: Node, targetOffset: number): number {
  const range = document.createRange();
  range.selectNodeContents(container);
  try {
    range.setEnd(targetNode, targetOffset);
  } catch {
    return 0;
  }
  return range.toString().normalize("NFC").length;
}

/**
 * Extracts a cross-platform UTF-16 NFC selection anchor [charStart, charEnd)
 * from either a story paragraph or an agent dialogue bubble.
 */
export function computeSelectionAnchor(
  selection: Selection | null,
  rootEl: HTMLElement | null
): DraftSelectionAnchor | null {
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
    return null;
  }
  const range = selection.getRangeAt(0);
  const startContainer = findAnchorContainer(range.startContainer);
  if (!startContainer) return null;
  if (rootEl && !rootEl.contains(startContainer)) return null;

  const targetTypeRaw = startContainer.getAttribute("data-anchor-target-type");
  const targetId = startContainer.getAttribute("data-anchor-target-id");
  const paragraphIndexRaw = startContainer.getAttribute("data-paragraph-index");
  if ((targetTypeRaw !== "chapter" && targetTypeRaw !== "turn") || !targetId || paragraphIndexRaw === null) {
    return null;
  }
  const paragraphIndex = Number(paragraphIndexRaw);
  if (!Number.isInteger(paragraphIndex) || paragraphIndex < 0) return null;

  const fullText = (startContainer.textContent ?? "").normalize("NFC");
  if (!fullText) return null;

  const endContainer = findAnchorContainer(range.endContainer);
  let rawStart = getOffsetWithinElement(startContainer, range.startContainer, range.startOffset);
  let rawEnd =
    endContainer === startContainer
      ? getOffsetWithinElement(startContainer, range.endContainer, range.endOffset)
      : fullText.length;

  if (rawEnd < rawStart) {
    const tmp = rawStart;
    rawStart = rawEnd;
    rawEnd = tmp;
  }

  rawStart = Math.max(0, Math.min(rawStart, fullText.length));
  rawEnd = Math.max(0, Math.min(rawEnd, fullText.length));

  // Trim leading/trailing whitespace while keeping exact UTF-16 bounds aligned
  while (rawStart < rawEnd && /\s/.test(fullText[rawStart] ?? "")) {
    rawStart += 1;
  }
  while (rawEnd > rawStart && /\s/.test(fullText[rawEnd - 1] ?? "")) {
    rawEnd -= 1;
  }

  if (rawEnd <= rawStart) return null;
  const quoteText = fullText.slice(rawStart, rawEnd).slice(0, 2000);
  const charEnd = rawStart + quoteText.length;
  if (charEnd <= rawStart) return null;

  const prefixContext = fullText.slice(Math.max(0, rawStart - 48), rawStart);
  const suffixContext = fullText.slice(charEnd, Math.min(fullText.length, charEnd + 48));
  const sourceLabel = startContainer.getAttribute("data-anchor-source-label") ?? "文本批注";

  const rawRect = range.getBoundingClientRect();
  const rect =
    rawRect.width === 0 && rawRect.height === 0
      ? startContainer.getBoundingClientRect()
      : rawRect;

  return {
    targetType: targetTypeRaw,
    targetId,
    paragraphIndex,
    charStart: rawStart,
    charEnd,
    quoteText,
    prefixContext,
    suffixContext,
    sourceLabel,
    rect: {
      top: rect.top,
      bottom: rect.bottom,
      left: rect.left,
      right: rect.right,
      width: rect.width,
      height: rect.height
    }
  };
}

/**
 * Pure declarative segmentation of NFC paragraph text against active highlights.
 * Zero DOM Range mutation; supports overlapping highlights cleanly on story & dialogue.
 */
export function segmentTextWithHighlights(
  rawText: string,
  highlights: readonly TextHighlightDto[]
): TextSegment[] {
  const text = rawText.normalize("NFC");
  if (!text) return [];

  const active = highlights
    .filter((h) => !h.deletedAt && h.anchor.charEnd > h.anchor.charStart)
    .map((h) => ({
      dto: h,
      start: Math.max(0, Math.min(h.anchor.charStart, text.length)),
      end: Math.max(0, Math.min(h.anchor.charEnd, text.length))
    }))
    .filter((h) => h.end > h.start);

  if (active.length === 0) {
    return [{ start: 0, end: text.length, text, highlights: [], primaryColor: null }];
  }

  const boundarySet = new Set<number>([0, text.length]);
  for (const h of active) {
    boundarySet.add(h.start);
    boundarySet.add(h.end);
  }
  const boundaries = Array.from(boundarySet).sort((a, b) => a - b);

  const segments: TextSegment[] = [];
  for (let i = 0; i < boundaries.length - 1; i += 1) {
    const segStart = boundaries[i]!;
    const segEnd = boundaries[i + 1]!;
    if (segEnd <= segStart) continue;
    const covering = active
      .filter((h) => h.start <= segStart && h.end >= segEnd)
      .map((h) => h.dto);
    const primary = covering[covering.length - 1] ?? null;
    segments.push({
      start: segStart,
      end: segEnd,
      text: text.slice(segStart, segEnd),
      highlights: covering,
      primaryColor: primary ? primary.color : null
    });
  }
  return segments;
}

/**
 * Split assistant reply text into Unicode NFC paragraphs matching server indexing.
 */
export function splitNfcParagraphs(text: string): Array<{ index: number; text: string; charCount: number }> {
  const normalized = text.normalize("NFC").replace(/\r\n/g, "\n");
  const rawParts = normalized
    .split(/\n{2,}|\n/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  if (rawParts.length === 0 && normalized.trim()) {
    const single = normalized.trim();
    return [{ index: 0, text: single, charCount: single.length }];
  }
  return rawParts.map((part, index) => ({
    index,
    text: part,
    charCount: part.length
  }));
}
