import type { JsonPatchOp } from "@new-novels/contracts";

export interface JsonPatchDiffSummary {
  opCount: number;
  addedPaths: string[];
  replacedPaths: string[];
  removedPaths: string[];
  touchedSections: string[];
  [key: string]: unknown;
}

export interface JsonPatchApplyResult<T> {
  nextDoc: T;
  reverseOps: JsonPatchOp[];
  diffSummary: JsonPatchDiffSummary;
}

const ALLOWED_TOP_LEVEL_SECTIONS = new Set([
  "manifest",
  "globalContext",
  "victims",
  "acts",
  "chapters",
  "agents",
  "facts",
  "clues",
  "contradictions",
  "scenes",
  "relationships",
  "actGates",
  "accusationQuestions",
  "truth"
]);

const FORBIDDEN_SEGMENTS = new Set(["__proto__", "constructor", "prototype"]);

const FORBIDDEN_EXACT_PATHS = new Set([
  "",
  "/",
  "/manifest",
  "/manifest/slug",
  "/manifest/schemaVersion"
]);

function decodeSegment(segment: string): string {
  return segment.replace(/~1/g, "/").replace(/~0/g, "~");
}

function encodeSegment(segment: string): string {
  return segment.replace(/~/g, "~0").replace(/\//g, "~1");
}

function parseAndValidatePath(path: string): string[] {
  if (!path.startsWith("/") || FORBIDDEN_EXACT_PATHS.has(path)) {
    throw new Error(`Disallowed JSON Patch path: "${path}"`);
  }

  const rawSegments = path.slice(1).split("/");
  if (rawSegments.length === 0 || rawSegments.some((s) => s.length === 0)) {
    throw new Error(`Invalid JSON Patch pointer syntax: "${path}"`);
  }

  const segments = rawSegments.map(decodeSegment);

  for (const seg of segments) {
    if (FORBIDDEN_SEGMENTS.has(seg)) {
      throw new Error(`Forbidden prototype segment in JSON Patch path: "${path}"`);
    }
  }

  const top = segments[0]!;
  if (!ALLOWED_TOP_LEVEL_SECTIONS.has(top)) {
    throw new Error(`Path "${path}" targets section "${top}" outside CasePackageV2 allowlist`);
  }

  if (top === "manifest" && (segments.length === 1 || segments[1] === "slug" || segments[1] === "schemaVersion")) {
    throw new Error(`Mutating immutable manifest field "${path}" is forbidden`);
  }

  return segments;
}

function parseArrayIndex(segment: string, length: number, allowEnd: boolean): number {
  if (segment === "-") {
    if (!allowEnd) {
      throw new Error(`Array "-" index is only allowed for "add" operations`);
    }
    return length;
  }
  if (!/^(0|[1-9][0-9]*)$/.test(segment)) {
    throw new Error(`Invalid array index "${segment}"`);
  }
  const idx = Number.parseInt(segment, 10);
  const maxAllowed = allowEnd ? length : length - 1;
  if (idx < 0 || idx > maxAllowed) {
    throw new Error(`Array index ${idx} out of bounds (length ${length})`);
  }
  return idx;
}

function resolveParent(root: unknown, segments: string[], fullPath: string): {
  parent: Record<string, unknown> | unknown[];
  key: string;
} {
  let cursor: unknown = root;
  for (let i = 0; i < segments.length - 1; i += 1) {
    const seg = segments[i]!;
    if (Array.isArray(cursor)) {
      const idx = parseArrayIndex(seg, cursor.length, false);
      cursor = cursor[idx];
    } else if (cursor !== null && typeof cursor === "object") {
      const obj = cursor as Record<string, unknown>;
      if (!(seg in obj)) {
        throw new Error(`Parent path segment "${seg}" not found for "${fullPath}"`);
      }
      cursor = obj[seg];
    } else {
      throw new Error(`Cannot traverse non-container at "${seg}" for "${fullPath}"`);
    }
  }

  if (cursor === null || typeof cursor !== "object") {
    throw new Error(`Target parent for "${fullPath}" is not an object or array`);
  }

  return {
    parent: cursor as Record<string, unknown> | unknown[],
    key: segments[segments.length - 1]!
  };
}

function buildPointer(segments: string[]): string {
  return "/" + segments.map(encodeSegment).join("/");
}

/**
 * Applies restricted RFC 6902 JSON Patch (`add` / `replace` / `remove`) immutably,
 * enforcing the CasePackageV2 path allowlist and producing exact `reverseOps` for 1-click undo.
 */
export function applyJsonPatchWithReverse<T extends Record<string, unknown>>(
  doc: T,
  ops: JsonPatchOp[]
): JsonPatchApplyResult<T> {
  const nextDoc = structuredClone(doc);
  const reverseOpsStack: JsonPatchOp[] = [];
  const addedPaths: string[] = [];
  const replacedPaths: string[] = [];
  const removedPaths: string[] = [];
  const touchedSections = new Set<string>();

  for (const op of ops) {
    const segments = parseAndValidatePath(op.path);
    touchedSections.add(segments[0]!);
    const { parent, key } = resolveParent(nextDoc, segments, op.path);

    if (op.op === "add") {
      const clonedValue = structuredClone(op.value);
      if (Array.isArray(parent)) {
        const idx = parseArrayIndex(key, parent.length, true);
        parent.splice(idx, 0, clonedValue);
        const concretePath = buildPointer([...segments.slice(0, -1), String(idx)]);
        reverseOpsStack.push({ op: "remove", path: concretePath });
        addedPaths.push(concretePath);
      } else {
        const existed = Object.prototype.hasOwnProperty.call(parent, key);
        const prevValue = existed ? structuredClone(parent[key]) : undefined;
        parent[key] = clonedValue;
        if (existed) {
          reverseOpsStack.push({ op: "replace", path: op.path, value: prevValue });
        } else {
          reverseOpsStack.push({ op: "remove", path: op.path });
        }
        addedPaths.push(op.path);
      }
    } else if (op.op === "replace") {
      const clonedValue = structuredClone(op.value);
      if (Array.isArray(parent)) {
        const idx = parseArrayIndex(key, parent.length, false);
        const prevValue = structuredClone(parent[idx]);
        parent[idx] = clonedValue;
        reverseOpsStack.push({ op: "replace", path: op.path, value: prevValue });
        replacedPaths.push(op.path);
      } else {
        if (!Object.prototype.hasOwnProperty.call(parent, key)) {
          throw new Error(`Cannot replace missing key "${op.path}"`);
        }
        const prevValue = structuredClone(parent[key]);
        parent[key] = clonedValue;
        reverseOpsStack.push({ op: "replace", path: op.path, value: prevValue });
        replacedPaths.push(op.path);
      }
    } else if (op.op === "remove") {
      if (Array.isArray(parent)) {
        const idx = parseArrayIndex(key, parent.length, false);
        const prevValue = structuredClone(parent[idx]);
        parent.splice(idx, 1);
        reverseOpsStack.push({ op: "add", path: op.path, value: prevValue });
        removedPaths.push(op.path);
      } else {
        if (!Object.prototype.hasOwnProperty.call(parent, key)) {
          throw new Error(`Cannot remove missing key "${op.path}"`);
        }
        const prevValue = structuredClone(parent[key]);
        delete parent[key];
        reverseOpsStack.push({ op: "add", path: op.path, value: prevValue });
        removedPaths.push(op.path);
      }
    }
  }

  reverseOpsStack.reverse();

  return {
    nextDoc,
    reverseOps: reverseOpsStack,
    diffSummary: {
      opCount: ops.length,
      addedPaths,
      replacedPaths,
      removedPaths,
      touchedSections: Array.from(touchedSections)
    }
  };
}
