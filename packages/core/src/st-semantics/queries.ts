import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { compareText } from "./index.js";
import type { SemanticIndex, SemanticReference, SemanticSymbol, SymbolKind, UnresolvedReason, UsageKind } from "./model.js";
import { hashIdentity } from "./resolver.js";
import { sourceLineSnippet } from "./source-location.js";
import type { NonStSkipped, SourceUnit } from "./source-reader.js";

export type PlcSemanticTarget =
  | { readonly symbolId: string; readonly name?: never; readonly scopeObjectId?: never }
  | { readonly name: string; readonly scopeObjectId?: string | undefined; readonly symbolId?: never };

export interface PlcFindReferencesInput {
  readonly project?: string | undefined;
  readonly target: PlcSemanticTarget;
  readonly limit?: number | undefined;
  readonly cursor?: string | undefined;
}

export interface PlcGetCallHierarchyInput extends PlcFindReferencesInput {
  readonly direction: "callers" | "callees";
}

export interface PlcSemanticSymbolSummary {
  readonly symbolId: string;
  readonly qualifiedName: string;
  readonly kind: SymbolKind;
  readonly sourceFile: string;
  readonly objectId: string;
  readonly line?: number;
  readonly column?: number;
}

export type PlcSemanticTargetResolution =
  | { readonly status: "resolved"; readonly symbol: PlcSemanticSymbolSummary }
  | { readonly status: "ambiguous"; readonly candidates: readonly PlcSemanticSymbolSummary[] }
  | { readonly status: "not_found" };

export interface PlcSemanticCoverage {
  readonly status: "complete_for_supported_subset" | "partial";
  readonly indexedObjects: number;
  readonly skippedObjects: number;
  readonly skippedReasons: readonly string[];
  readonly nonStObjects: readonly NonStSkipped[];
}

interface PlcSemanticEvidence {
  readonly sourceFile: string;
  readonly objectId: string;
  readonly section: SemanticReference["section"];
  readonly accessor?: "get" | "set";
  readonly line: number;
  readonly column: number;
  readonly fileDigestSha256: string;
  readonly snippet: string;
}

export interface PlcReferenceItem extends PlcSemanticEvidence {
  readonly binding: SemanticReference["confidence"];
  readonly usageKind: UsageKind;
  readonly spelling: string;
  readonly fromSymbolId?: string;
  readonly fromQualifiedName?: string;
  readonly candidateIds?: readonly string[];
  readonly reason?: UnresolvedReason;
}

export interface PlcCallHierarchyItem extends PlcSemanticEvidence {
  readonly binding: "exact_semantic";
  readonly edgeKind: "call" | "task_entry";
  readonly caller: PlcSemanticSymbolSummary;
  readonly callee: PlcSemanticSymbolSummary;
}

type UnresolvedCallReason = Extract<UnresolvedReason, "dynamic_dispatch" | "pointer_target" | "external_library">;

export interface PlcUnresolvedCallNote extends PlcReferenceItem {
  readonly binding: "unresolved";
  readonly usageKind: "call";
  readonly reason: UnresolvedCallReason;
}

interface PlcSemanticQueryResult<T> {
  readonly snapshotId: string;
  readonly provenance: { readonly source: "configuredProjectFile"; readonly editorState: "unknown" };
  readonly targetResolution: PlcSemanticTargetResolution;
  readonly coverage: PlcSemanticCoverage;
  readonly items: readonly T[];
  readonly total: number;
  readonly truncated: boolean;
  readonly nextCursor?: string;
}

export type PlcFindReferencesResult = PlcSemanticQueryResult<PlcReferenceItem>;

export interface PlcGetCallHierarchyResult extends PlcSemanticQueryResult<PlcCallHierarchyItem> {
  readonly direction: PlcGetCallHierarchyInput["direction"];
  readonly unresolvedNotes: readonly PlcUnresolvedCallNote[];
}

interface QueryCursor {
  readonly v: 1;
  readonly snapshotId: string;
  readonly queryHash: string;
  readonly offset: number;
}

const cursorKey = randomBytes(32);

function cursorTag({ v, snapshotId, queryHash, offset }: QueryCursor): Buffer {
  return createHmac("sha256", cursorKey).update(JSON.stringify([v, snapshotId, queryHash, offset])).digest();
}

function encodeCursor(cursor: QueryCursor): string {
  const tag = cursorTag(cursor).toString("hex");
  return Buffer.from(JSON.stringify({ ...cursor, tag })).toString("base64url");
}

function decodeCursor(cursor: string): QueryCursor {
  if (typeof cursor !== "string" || cursor.length > 512 || !/^[A-Za-z0-9_-]+$/.test(cursor)) {
    throw new Error("Malformed semantic query cursor.");
  }
  try {
    const bytes = Buffer.from(cursor, "base64url");
    if (bytes.toString("base64url") !== cursor) throw new Error();
    const value = JSON.parse(bytes.toString("utf8")) as Partial<QueryCursor & { tag: string }>;
    if (value.v === 1 && typeof value.snapshotId === "string" && /^[a-f0-9]{64}$/.test(value.snapshotId) &&
        typeof value.queryHash === "string" && /^[a-f0-9]{64}$/.test(value.queryHash) &&
        typeof value.offset === "number" && Number.isSafeInteger(value.offset) && value.offset > 0 &&
        typeof value.tag === "string" && /^[a-f0-9]{64}$/.test(value.tag) && Object.keys(value).length === 5) {
      const { v, snapshotId, queryHash, offset, tag } = value;
      const payload = { v, snapshotId, queryHash, offset };
      if (timingSafeEqual(cursorTag(payload), Buffer.from(tag, "hex"))) return payload;
    }
  } catch {
    // Invalid base64url or JSON payloads share the same public error.
  }
  throw new Error("Malformed semantic query cursor.");
}

function symbolSummary(symbol: SemanticSymbol): PlcSemanticSymbolSummary {
  const { symbolId, qualifiedName, kind, site } = symbol;
  return { symbolId, qualifiedName, kind, sourceFile: site.sourceFile, objectId: site.objectId ?? symbolId,
    ...(site.span ? { line: site.span.line, column: site.span.column } : {}) };
}

function resolveTarget(index: SemanticIndex, target: PlcSemanticTarget): SemanticSymbol[] {
  if (target && typeof target.symbolId === "string" && target.symbolId.trim() &&
      target.name === undefined && target.scopeObjectId === undefined) {
    return index.symbols.filter(symbol => symbol.symbolId === target.symbolId.trim());
  }
  if (target && typeof target.name === "string" && target.name.trim() && target.symbolId === undefined &&
      (target.scopeObjectId === undefined || typeof target.scopeObjectId === "string" && target.scopeObjectId.trim())) {
    const name = target.name.trim().toUpperCase();
    const scope = target.scopeObjectId?.trim().toUpperCase();
    const field = name.includes(".") ? "qualifiedName" : "name";
    return index.symbols.filter(symbol => (scope === undefined || symbol.site.objectId?.toUpperCase() === scope) &&
      symbol[field].toUpperCase() === name);
  }
  throw new Error("Specify exactly one target selector: symbolId, or name with an optional scopeObjectId.");
}

function compareSites(left: SemanticReference, right: SemanticReference): number {
  return compareText(left.sourceFile, right.sourceFile) || compareText(left.section, right.section) ||
    (left.span?.line ?? 1) - (right.span?.line ?? 1) || (left.span?.column ?? 1) - (right.span?.column ?? 1) ||
    compareText(left.usageKind, right.usageKind);
}

function mentions(reference: SemanticReference, symbolId: string): boolean {
  return "symbolId" in reference ? reference.symbolId === symbolId : reference.candidateIds?.includes(symbolId) === true;
}

function unresolvedCallReason(reason: UnresolvedReason): reason is UnresolvedCallReason {
  return reason === "dynamic_dispatch" || reason === "pointer_target" || reason === "external_library";
}

function coverageFor(index: SemanticIndex): PlcSemanticCoverage {
  const { status, skippedFiles, nonStSkipped, diagnostics, hasConditionalPragmas, unresolved } = index.coverage;
  const skippedReasons = new Set<string>([
    ...skippedFiles.map(file => file.reason),
    ...nonStSkipped.map(object => object.reason),
    ...diagnostics.map(diagnostic => diagnostic.reason),
    ...unresolved.map(reference => "reason" in reference ? reference.reason : reference.confidence),
  ]);
  if (hasConditionalPragmas) skippedReasons.add("conditional_pragma");
  return {
    status: status === "complete" ? "complete_for_supported_subset" : "partial",
    indexedObjects: index.units.length,
    skippedObjects: skippedFiles.length + nonStSkipped.length,
    skippedReasons: [...skippedReasons].sort(compareText),
    nonStObjects: nonStSkipped,
  };
}

function unitKey(sourceFile: string, objectId: string, qualifiedName: string): string {
  return JSON.stringify([sourceFile, objectId, qualifiedName]);
}

class QueryEvidence {
  readonly symbols: ReadonlyMap<string, SemanticSymbol>;
  private readonly digests: ReadonlyMap<string, string>;
  private readonly units: ReadonlyMap<string, SourceUnit>;

  constructor(index: SemanticIndex) {
    this.symbols = new Map(index.symbols.map(symbol => [symbol.symbolId, symbol]));
    this.digests = new Map(index.manifest.map(file => [file.canonicalPath, file.fileDigestSha256]));
    this.units = new Map(index.units.map(({ unit }) => [unitKey(unit.sourceFile, unit.objectId, unit.qualifiedName), unit]));
  }

  site(ref: SemanticReference): PlcSemanticEvidence {
    const from = this.symbols.get(ref.fromSymbolId ?? "");
    let scope = from ?? ("symbolId" in ref ? this.symbols.get(ref.symbolId) : undefined);
    while (scope && (scope.kind === "variable" || scope.kind === "field" || scope.kind === "enum_literal")) {
      scope = this.symbols.get(scope.ownerSymbolId ?? "");
    }
    const unit = scope && ref.objectId !== undefined
      ? this.units.get(unitKey(ref.sourceFile, ref.objectId, scope.qualifiedName)) : undefined;
    const line = ref.span?.line ?? 1;
    const column = ref.span?.column ?? 1;
    const source = ref.section === "project_xml" ? undefined : unit?.[ref.section]?.text;
    return {
      sourceFile: ref.sourceFile,
      objectId: ref.objectId ?? from?.symbolId ?? ref.sourceFile,
      section: ref.section,
      ...(unit?.accessor ? { accessor: unit.accessor } : {}),
      line,
      column,
      fileDigestSha256: this.digests.get(ref.sourceFile)!,
      snippet: ref.snippet ?? sourceLineSnippet(source ?? "", ref.span?.offset ?? 0, column),
    };
  }

  reference(ref: SemanticReference): PlcReferenceItem {
    const from = this.symbols.get(ref.fromSymbolId ?? "");
    return {
      ...this.site(ref),
      spelling: ref.spelling,
      binding: ref.confidence,
      usageKind: ref.usageKind,
      ...(from ? { fromSymbolId: from.symbolId, fromQualifiedName: from.qualifiedName } : {}),
      ...("candidateIds" in ref && ref.candidateIds ? { candidateIds: ref.candidateIds } : {}),
      ...("reason" in ref ? { reason: ref.reason } : {}),
    };
  }
}

function startQuery(index: SemanticIndex, input: PlcFindReferencesInput,
  tool: "plc_find_references" | "plc_get_call_hierarchy", direction?: PlcGetCallHierarchyInput["direction"]) {
  const { project, target, limit = 50, cursor } = input;
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw new Error("Limit must be an integer from 1 through 200.");
  if (project !== undefined && !project.trim()) throw new Error("PLC project selector must not be empty.");
  const continuation = cursor === undefined ? undefined : decodeCursor(cursor);
  if (continuation && continuation.snapshotId !== index.snapshotId) {
    throw new Error("Stale semantic query cursor. Restart the query against the current snapshot.");
  }
  if (!index.projectIds.length) throw new Error("No configured PLC project matches the project selector.");
  if (project === undefined && index.projectIds.length > 1) {
    throw new Error("Multiple PLC projects are bound. Set the project selector.");
  }

  const candidates = resolveTarget(index, target);
  const resolved = candidates.length === 1 ? candidates[0] : undefined;
  const targetResolution: PlcSemanticTargetResolution = resolved ? { status: "resolved", symbol: symbolSummary(resolved) }
    : candidates.length ? { status: "ambiguous", candidates: candidates.map(symbolSummary).sort((left, right) =>
      compareText(left.qualifiedName, right.qualifiedName) || compareText(left.sourceFile, right.sourceFile) ||
      (left.line ?? 0) - (right.line ?? 0) || (left.column ?? 0) - (right.column ?? 0) ||
      compareText(left.symbolId, right.symbolId)) } : { status: "not_found" };

  const queryHash = hashIdentity([tool, project?.trim().toLowerCase() ?? null, [...index.projectIds].sort(compareText),
    resolved?.symbolId, direction]);
  if (continuation && (!resolved || continuation.queryHash !== queryHash)) {
    throw new Error("Semantic query cursor belongs to a different query.");
  }

  return {
    symbolId: resolved?.symbolId,
    base: {
      snapshotId: index.snapshotId,
      provenance: { source: "configuredProjectFile", editorState: "unknown" } as const,
      targetResolution,
      coverage: coverageFor(index),
    },
    page<T, R>(items: readonly T[], format: (item: T) => R) {
      const offset = continuation?.offset ?? 0;
      const total = items.length;
      if (continuation && offset >= total) throw new Error("Malformed semantic query cursor offset.");
      const end = offset + limit;
      const truncated = end < total;
      const nextCursor = truncated ? encodeCursor({
        v: 1, snapshotId: index.snapshotId, queryHash, offset: end,
      }) : undefined;
      return { items: items.slice(offset, end).map(format), total, truncated, ...(nextCursor ? { nextCursor } : {}) };
    },
  };
}

export function findReferences(index: SemanticIndex, input: PlcFindReferencesInput): PlcFindReferencesResult {
  const query = startQuery(index, input, "plc_find_references");
  if (!query.symbolId) return { ...query.base, items: [], total: 0, truncated: false };
  const { symbolId } = query;
  const items = index.references.filter(ref => mentions(ref, symbolId)).sort(compareSites);
  const evidence = new QueryEvidence(index);
  return { ...query.base, ...query.page(items, ref => evidence.reference(ref)) };
}

export function getCallHierarchy(index: SemanticIndex, input: PlcGetCallHierarchyInput): PlcGetCallHierarchyResult {
  const { direction } = input;
  if (direction !== "callers" && direction !== "callees") throw new Error("Direction must be callers or callees.");
  const query = startQuery(index, input, "plc_get_call_hierarchy", direction);
  if (!query.symbolId) return { ...query.base, direction, items: [], total: 0, truncated: false, unresolvedNotes: [] };
  const { symbolId } = query;
  const items = [...(index[direction].get(symbolId) ?? [])].sort(compareSites);
  const evidence = new QueryEvidence(index);
  const unresolvedNotes = index.coverage.unresolved.filter(ref => ref.usageKind === "call" &&
    ref.confidence === "unresolved" && unresolvedCallReason(ref.reason) &&
    (direction === "callers" ? mentions(ref, symbolId) : ref.fromSymbolId === symbolId))
    .sort(compareSites).slice(0, 50).map(ref => evidence.reference(ref) as PlcUnresolvedCallNote);
  return {
    ...query.base,
    direction,
    ...query.page(items, edge => ({
      ...evidence.site(edge),
      binding: edge.confidence,
      edgeKind: edge.usageKind,
      caller: symbolSummary(evidence.symbols.get(edge.fromSymbolId)!),
      callee: symbolSummary(evidence.symbols.get(edge.symbolId)!),
    })),
    unresolvedNotes,
  };
}
