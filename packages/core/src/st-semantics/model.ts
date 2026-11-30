import type { SourceSpan, StDiagnostic } from "./lexer.js";
import type { NonStSkipped, SectionKind, SourceKind, SourceUnit } from "./source-reader.js";

export type SymbolKind = SourceKind | "variable" | "field" | "enum_literal" | "task";
export type UsageKind = "declaration" | "read" | "write" | "call" | "named_argument" | "type_ref" |
  "address_of" | "task_entry" | "io_mapping";
export type UnresolvedReason = "dynamic_dispatch" | "pointer_target" | "external_library" | "conditional_pragma" |
  "unsupported_syntax" | "unknown_symbol";

export type Binding =
  | { readonly confidence: "exact_semantic" | "qualified_match"; readonly symbolId: string }
  | { readonly confidence: "ambiguous"; readonly candidateIds: readonly string[] }
  | { readonly confidence: "unresolved"; readonly reason: UnresolvedReason; readonly candidateIds?: readonly string[] };

export interface SemanticSite {
  readonly sourceFile: string;
  readonly section: SectionKind | "project_xml";
  readonly span?: SourceSpan;
  readonly objectId?: string;
}

export interface SemanticSymbol {
  readonly symbolId: string;
  readonly projectId: string;
  readonly name: string;
  readonly qualifiedName: string;
  readonly kind: SymbolKind;
  readonly ownerSymbolId?: string;
  readonly accessor?: "get" | "set";
  readonly declaredType?: string;
  readonly storage?: string;
  readonly qualifiedOnly?: boolean;
  readonly site: SemanticSite;
}

export type SemanticReference = SemanticSite & Binding & {
  readonly projectId?: string;
  readonly fromSymbolId?: string;
  readonly spelling: string;
  readonly usageKind: UsageKind;
  readonly snippet?: string;
};

export type CallEdge = SemanticReference & {
  readonly confidence: "exact_semantic";
  readonly symbolId: string;
  readonly fromSymbolId: string;
  readonly usageKind: "call" | "task_entry";
};

export interface SkippedFile {
  readonly sourceFile: string;
  readonly reason: "file_budget" | "read_error" | "parse_error";
  readonly detail?: string;
}

export type SemanticDiagnostic = SemanticSite & StDiagnostic;

export interface SemanticIndex {
  readonly snapshotId: string;
  readonly projectIds: readonly string[];
  readonly manifest: readonly { readonly canonicalPath: string; readonly fileDigestSha256: string }[];
  readonly units: readonly { readonly projectId: string; readonly unit: SourceUnit }[];
  readonly symbols: readonly SemanticSymbol[];
  readonly references: readonly SemanticReference[];
  readonly callers: ReadonlyMap<string, readonly CallEdge[]>;
  readonly callees: ReadonlyMap<string, readonly CallEdge[]>;
  readonly coverage: {
    readonly status: "complete" | "partial";
    readonly skippedFiles: readonly SkippedFile[];
    readonly nonStSkipped: readonly NonStSkipped[];
    readonly diagnostics: readonly SemanticDiagnostic[];
    readonly hasConditionalPragmas: boolean;
    readonly unresolved: readonly SemanticReference[];
  };
}

export interface ProjectXmlSite {
  readonly objectId: string;
  readonly span: SourceSpan;
  readonly snippet: string;
}

export interface ProjectBinding {
  readonly sourceFile: string;
  readonly projectIds: readonly string[];
  readonly spelling: string;
  readonly kind: "task_entry" | "io_mapping";
  readonly site?: ProjectXmlSite;
  readonly task?: { readonly key: string; readonly name: string; readonly sourceFile: string; readonly site?: ProjectXmlSite };
}
