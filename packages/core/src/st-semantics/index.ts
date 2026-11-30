import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { extname } from "node:path";
import { parseDeclarations, type ParsedUnit } from "./declarations.js";
import type { Binding, CallEdge, ProjectBinding, SemanticIndex, SemanticReference, SemanticSymbol, SkippedFile } from "./model.js";
import { hashIdentity, ProjectResolver } from "./resolver.js";
import { decodeProjectXml, readSourceUnits, type NonStSkipped } from "./source-reader.js";

export type * from "./model.js";
export type { SourceUnit, SourceSection, SourceKind, SectionKind, NonStSkipped } from "./source-reader.js";
export type { StToken, StDiagnostic, SourceSpan } from "./lexer.js";

export interface CachedFile<T> {
  readonly canonicalPath: string;
  readonly fileDigestSha256: string;
  readonly metadata?: T;
  readonly parsedUnits: readonly ParsedUnit[];
  readonly nonStSkipped: readonly NonStSkipped[];
  readonly issue?: SkippedFile;
}

export interface SemanticProject<T> {
  readonly projectId: string;
  readonly files: readonly CachedFile<T>[];
}

export class SemanticIndexCache<T> {
  private readonly parsed = new Map<string, CachedFile<T>>();
  private previous: { key: string; index: SemanticIndex } | undefined;

  constructor(private readonly limit: number) {}

  read(canonicalPath: string, isSourceObject: boolean, parseMetadata: (xml: string) => T): CachedFile<T> {
    let bytes: Buffer;
    try {
      bytes = readFileSync(canonicalPath);
    } catch (error) {
      return { canonicalPath, fileDigestSha256: "", parsedUnits: [], nonStSkipped: [],
        issue: { sourceFile: canonicalPath, reason: "read_error", detail: String(error) } };
    }

    const fileDigestSha256 = createHash("sha256").update(bytes).digest("hex");
    const identity = { canonicalPath, fileDigestSha256 };
    let result = this.parsed.get(canonicalPath);
    if (result?.fileDigestSha256 !== fileDigestSha256) {
      try {
        const extension = extname(canonicalPath).toLowerCase();
        const xml = extension === ".sln" ? "" : decodeProjectXml(bytes);
        if (isSourceObject) {
          const source = readSourceUnits(xml, canonicalPath, fileDigestSha256);
          const detail = source.unsupportedObjects.length ? "Unsupported source objects: " + source.unsupportedObjects.join(", ")
            : source.units.length || extension === ".tcio" ? undefined : "No supported TwinCAT source object";
          result = { ...identity, parsedUnits: source.units.map(parseDeclarations), nonStSkipped: source.nonStSkipped,
            ...(extension === ".tcio" && !source.units.length ? { metadata: parseMetadata(xml) } : {}),
            ...(detail ? { issue: { sourceFile: canonicalPath, reason: "parse_error", detail } } : {}) };
        } else {
          result = { ...identity, parsedUnits: [], nonStSkipped: [], metadata: parseMetadata(xml) };
        }
      } catch (error) {
        result = { ...identity, parsedUnits: [], nonStSkipped: [],
          issue: { sourceFile: canonicalPath, reason: "parse_error", detail: String(error) } };
      }
    }

    this.parsed.delete(canonicalPath);
    this.parsed.set(canonicalPath, result);
    if (this.parsed.size > this.limit) this.parsed.delete(this.parsed.keys().next().value!);
    return result;
  }

  build(
    projects: readonly SemanticProject<T>[],
    files: readonly CachedFile<T>[],
    bindings: readonly ProjectBinding[],
    missedFiles: readonly SkippedFile[],
  ): SemanticIndex {
    const manifest = files.filter(file => file.fileDigestSha256)
      .map(({ canonicalPath, fileDigestSha256 }) => ({ canonicalPath, fileDigestSha256 }))
      .sort((left, right) => compareText(left.canonicalPath, right.canonicalPath));
    const skippedFiles = [...missedFiles, ...files.flatMap(file => file.issue ? [file.issue] : [])];
    const snapshotId = hashIdentity([manifest, skippedFiles.map(file => [file.sourceFile, file.reason])]);
    const key = hashIdentity([snapshotId, projects.map(project => [project.projectId, project.files.map(file => file.canonicalPath)]),
      bindings, skippedFiles]);
    if (this.previous?.key === key) return this.previous.index;

    const units = projects.flatMap(project => project.files.flatMap(file =>
      file.parsedUnits.map(({ unit }) => ({ projectId: project.projectId, unit }))));
    const resolvers = new Map(projects.map(project => [project.projectId,
      new ProjectResolver(project.projectId, project.files.flatMap(file => file.parsedUnits))]));
    const symbols: SemanticSymbol[] = [];
    const references: SemanticReference[] = [];
    const diagnostics = [...resolvers.values()].flatMap(resolver => resolver.diagnostics);
    for (const resolver of resolvers.values()) {
      symbols.push(...resolver.symbols);
      references.push(...resolver.references);
    }

    const taskSymbols = new Map<string, SemanticSymbol>();
    for (const saved of bindings) {
      const site = { sourceFile: saved.sourceFile, section: "project_xml", ...saved.site } as const;
      const resolution = mergeProjectTargets(saved.projectIds.flatMap(id => {
        const resolver = resolvers.get(id);
        return resolver ? [resolver.projectTarget(saved.spelling, saved.kind)] : [];
      }));
      let fromSymbolId: string | undefined;
      if (saved.task) {
        const projectId = saved.projectIds.length === 1 ? saved.projectIds[0]! : saved.task.key;
        fromSymbolId = hashIdentity([projectId, "task", saved.task.key]);
        if (!taskSymbols.has(fromSymbolId)) {
          const { snippet: _snippet, ...taskSite } = saved.task.site ?? {};
          taskSymbols.set(fromSymbolId, { site: { sourceFile: saved.task.sourceFile, section: "project_xml", ...taskSite },
            symbolId: fromSymbolId, projectId, kind: "task",
            name: saved.task.name, qualifiedName: saved.task.name });
        }
      }
      references.push({ ...site, spelling: saved.spelling, usageKind: saved.kind, ...(fromSymbolId ? { fromSymbolId } : {}),
        ...resolution });
    }
    symbols.push(...taskSymbols.values());

    const callers = new Map<string, CallEdge[]>();
    const callees = new Map<string, CallEdge[]>();
    for (const reference of references) {
      if (!isCallEdge(reference)) continue;
      addEdge(callers, reference.symbolId, reference);
      addEdge(callees, reference.fromSymbolId, reference);
    }

    const nonStSkipped = files.flatMap(file => file.nonStSkipped);
    const hasConditionalPragmas = units.some(({ unit }) =>
      unit.declaration?.hasConditionalPragmas || unit.implementation?.hasConditionalPragmas);
    const unresolved = references.filter(reference => reference.confidence !== "exact_semantic");
    const index: SemanticIndex = {
      snapshotId, projectIds: projects.map(project => project.projectId), manifest, units, symbols, references, callers, callees,
      coverage: {
        status: skippedFiles.length || nonStSkipped.length || diagnostics.length || unresolved.length || hasConditionalPragmas
          ? "partial" : "complete",
        skippedFiles, nonStSkipped, diagnostics, hasConditionalPragmas, unresolved,
      },
    };
    this.previous = { key, index };
    return index;
  }
}

function mergeProjectTargets(results: readonly Binding[]): Binding {
  const candidateIds = [...new Set(results.flatMap(result =>
    "symbolId" in result ? [result.symbolId] : result.candidateIds ?? []))];
  const unresolved = results.find(result => result.confidence === "unresolved" &&
    (result.reason !== "unknown_symbol" || result.candidateIds?.length));
  if (unresolved?.confidence === "unresolved") return { ...unresolved, ...(candidateIds.length ? { candidateIds } : {}) };
  if (candidateIds.length > 1) return { confidence: "ambiguous", candidateIds };
  if (candidateIds.length === 1) return { confidence: "exact_semantic", symbolId: candidateIds[0]! };
  return { confidence: "unresolved", reason: "unknown_symbol" };
}

export function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function isCallEdge(reference: SemanticReference): reference is CallEdge {
  return reference.confidence === "exact_semantic" && reference.fromSymbolId !== undefined &&
    (reference.usageKind === "call" || reference.usageKind === "task_entry");
}

function addEdge(map: Map<string, CallEdge[]>, id: string, edge: CallEdge): void {
  const edges = map.get(id) ?? [];
  edges.push(edge);
  map.set(id, edges);
}
