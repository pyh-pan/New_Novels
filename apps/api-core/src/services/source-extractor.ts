import zlib from "node:zlib";
import { AppError } from "@new-novels/ports";

export interface ExtractedSourceText {
  text: string;
  charCount: number;
  format: "txt" | "md" | "pdf";
}

function unescapePdfLiteral(raw: string): string {
  return raw
    .replace(/\\n/g, "\n")
    .replace(/\\r/g, "\r")
    .replace(/\\t/g, "\t")
    .replace(/\\\(/g, "(")
    .replace(/\\\)/g, ")")
    .replace(/\\\\/g, "\\");
}

function extractTextFromPdfContentStream(content: string): string[] {
  const parts: string[] = [];

  // Match array TJ operators: [(text) -20 (more)] TJ
  const tjArrayRe = /\[([^\]]+)\]\s*TJ/g;
  let match: RegExpExecArray | null;
  while ((match = tjArrayRe.exec(content)) !== null) {
    const body = match[1] ?? "";
    const litRe = /\(([^()\\]*(?:\\.[^()\\]*)*)\)/g;
    let lm: RegExpExecArray | null;
    let combined = "";
    while ((lm = litRe.exec(body)) !== null) {
      combined += unescapePdfLiteral(lm[1] ?? "");
    }
    if (combined.trim()) parts.push(combined);
  }

  // Match simple Tj operators: (text) Tj
  const tjSimpleRe = /\(([^()\\]*(?:\\.[^()\\]*)*)\)\s*Tj/g;
  while ((match = tjSimpleRe.exec(content)) !== null) {
    const decoded = unescapePdfLiteral(match[1] ?? "");
    if (decoded.trim()) parts.push(decoded);
  }

  return parts;
}

/**
 * Pure-JS fallback PDF text extractor for minimal runtimes (handles uncompressed and FlateDecode streams).
 */
function fallbackExtractPdfText(bytes: Buffer): string {
  const rawLatin = bytes.toString("latin1");
  const fragments: string[] = [];

  const streamRe = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
  let match: RegExpExecArray | null;
  while ((match = streamRe.exec(rawLatin)) !== null) {
    const streamRaw = Buffer.from(match[1] ?? "", "latin1");
    let decodedText: string;
    try {
      decodedText = zlib.inflateSync(streamRaw).toString("utf8");
    } catch {
      decodedText = streamRaw.toString("utf8");
    }
    fragments.push(...extractTextFromPdfContentStream(decodedText));
  }

  if (fragments.length === 0) {
    fragments.push(...extractTextFromPdfContentStream(rawLatin));
  }

  return fragments.join("\n").normalize("NFC").trim();
}

export async function extractSourceText(
  bytes: Buffer,
  filename: string,
  mimeType: string
): Promise<ExtractedSourceText> {
  const lowerName = filename.toLowerCase();
  const lowerMime = mimeType.toLowerCase();

  const isPdf = lowerName.endsWith(".pdf") || lowerMime === "application/pdf";
  const isMd =
    lowerName.endsWith(".md") ||
    lowerName.endsWith(".markdown") ||
    lowerMime === "text/markdown";
  const isTxt = lowerName.endsWith(".txt") || lowerMime.startsWith("text/plain");

  if (!isPdf && !isMd && !isTxt) {
    throw new AppError(
      "UNSUPPORTED_MEDIA_TYPE",
      415,
      "Only .txt, .md, and .pdf source files are supported"
    );
  }

  if (isPdf) {
    let text = "";
    try {
      const mod = (await import("pdf-parse")) as {
        PDFParse?: new (opts: { data: Uint8Array | Buffer }) => {
          getText: () => Promise<{ text: string }>;
          destroy: () => Promise<void>;
        };
      };
      if (mod.PDFParse) {
        const parser = new mod.PDFParse({ data: new Uint8Array(bytes) });
        try {
          const parsed = await parser.getText();
          text = (parsed.text ?? "").normalize("NFC").trim();
        } finally {
          await parser.destroy().catch(() => {});
        }
      }
    } catch {
      // Fallback for bundled CoWork runtime or simple synthetic PDFs
      text = fallbackExtractPdfText(bytes);
    }

    if (!text) {
      text = fallbackExtractPdfText(bytes);
    }
    if (!text) {
      throw new AppError(
        "INVALID_REQUEST",
        422,
        "Unable to extract readable text from uploaded PDF"
      );
    }
    return { text, charCount: text.length, format: "pdf" };
  }

  const text = bytes
    .toString("utf8")
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n")
    .normalize("NFC")
    .trim();

  if (text.length < 20) {
    throw new AppError(
      "INVALID_REQUEST",
      422,
      "Source text is too short (minimum 20 characters)"
    );
  }

  return {
    text,
    charCount: text.length,
    format: isMd ? "md" : "txt"
  };
}
