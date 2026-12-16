import { useEffect, useState } from "react";

export type BookJacketTheme =
  | "prussian-manor"
  | "victorian-moss"
  | "oxblood-gothic"
  | "umber-diary"
  | "slate-noir";

const JACKET_THEMES: readonly BookJacketTheme[] = [
  "prussian-manor",
  "victorian-moss",
  "oxblood-gothic",
  "umber-diary",
  "slate-noir"
];

const CANONICAL_SLUG_THEMES: Record<string, BookJacketTheme> = {
  "hunters-lodge": "prussian-manor",
  "speckled-band": "victorian-moss",
  "rue-morgue": "oxblood-gothic",
  "anne-rodway": "umber-diary",
  "purloined-letter": "slate-noir"
};

function stableHash(input: string): number {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/**
 * Deterministically maps a case's slug and tags to one of the 5 archival
 * Cloth + Gold Foil cover themes.
 */
export function resolveJacketTheme(
  slug: string,
  tags?: readonly string[]
): BookJacketTheme {
  const normalizedSlug = slug.trim().toLowerCase();
  const direct = CANONICAL_SLUG_THEMES[normalizedSlug];
  if (direct) return direct;

  const joinedTags = (tags ?? []).join(" ").toLowerCase();
  const combined = `${normalizedSlug} ${joinedTags}`;

  if (combined.includes("hunter") || combined.includes("lodge") || combined.includes("波洛")) {
    return "prussian-manor";
  }
  if (combined.includes("speckled") || combined.includes("holmes") || combined.includes("福尔摩斯")) {
    return "victorian-moss";
  }
  if (combined.includes("morgue") || combined.includes("gothic") || combined.includes("哥特")) {
    return "oxblood-gothic";
  }
  if (combined.includes("rodway") || combined.includes("diary") || combined.includes("日记")) {
    return "umber-diary";
  }
  if (combined.includes("purloined") || combined.includes("noir") || combined.includes("心理")) {
    return "slate-noir";
  }

  const seed = `${normalizedSlug}|${(tags ?? []).join(",")}`;
  const index = stableHash(seed) % JACKET_THEMES.length;
  return JACKET_THEMES[index] ?? "prussian-manor";
}

export interface BookJacketProps {
  title: string;
  sourceTitle?: string | null;
  sourceAuthor?: string | null;
  slug: string;
  tags?: readonly string[];
  actsCount: number;
  editionLabel?: string;
  coverUrl?: string | null;
  compact?: boolean;
  className?: string;
}

export function BookJacket({
  title,
  sourceTitle,
  sourceAuthor,
  slug,
  tags,
  actsCount,
  editionLabel = "案卷档案",
  coverUrl,
  compact = false,
  className = ""
}: BookJacketProps) {
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [coverUrl]);

  const theme = resolveJacketTheme(slug, tags);
  const showCoverImage = Boolean(coverUrl) && !imgFailed;
  const compactCls = compact ? "is-compact" : "";

  if (showCoverImage && coverUrl) {
    return (
      <div
        className={`book-jacket book-jacket-cover theme-${theme} ${compactCls} ${className}`.trim()}
      >
        <img
          className="book-jacket-img"
          src={coverUrl}
          alt={title}
          loading="lazy"
          onError={() => setImgFailed(true)}
        />
      </div>
    );
  }

  return (
    <div className={`book-jacket theme-${theme} ${compactCls} ${className}`.trim()}>
      <div className="jacket-grain" aria-hidden="true" />
      <div className="jacket-top">
        <span>{editionLabel}</span>
        <span className="tnum">{actsCount} 幕</span>
      </div>
      <div className="jacket-center">
        <div className="jacket-foil-rule" aria-hidden="true" />
        <h3 className="jacket-title">{title}</h3>
        {sourceTitle ? <p className="jacket-source">{sourceTitle}</p> : null}
      </div>
      <div className="jacket-bottom">
        <span>{sourceAuthor || "交互推理小说"}</span>
      </div>
    </div>
  );
}
