import { createHash } from "node:crypto";
import {
  existsSync,
  readFileSync,
  realpathSync,
  readdirSync,
  statSync,
} from "node:fs";
import {
  basename,
  dirname,
  extname,
  isAbsolute,
  join,
  normalize,
  relative,
  sep,
} from "node:path";

import { XMLParser } from "fast-xml-parser";
import {
  compareText,
  SemanticIndexCache,
  type CachedFile,
  type ProjectBinding,
  type ProjectXmlSite,
  type SemanticIndex,
  type SemanticProject,
  type SkippedFile,
} from "./st-semantics/index.js";

import { findReferences, getCallHierarchy, type PlcFindReferencesInput, type PlcFindReferencesResult,
  type PlcGetCallHierarchyInput, type PlcGetCallHierarchyResult } from "./st-semantics/queries.js";
import { sourceLineSnippet } from "./st-semantics/source-location.js";

export type * from "./st-semantics/index.js";

import type {
  EngineeringBackendConfig,
  EngineeringConfig,
  EngineeringProjectFileConfig,
  EngineeringProjectTypeConfig,
} from "./config.js";

export type EngineeringBackendSource =
  | "configuredProjectFiles"
  | "solutionReference";

export interface EngineeringCapabilityFlags {
  readonly runtimeOnly: boolean;
  readonly engineeringRead: boolean;
  readonly engineeringWrite: boolean;
}

export interface EngineeringBackendCapability {
  readonly backend: EngineeringBackendConfig;
  readonly available: boolean;
  readonly capabilities: EngineeringCapabilityFlags;
  readonly reason?: string;
}

export interface EngineeringWorkbenchSummary {
  readonly id: string;
  readonly name: string;
  readonly backend: EngineeringBackendConfig;
  readonly available: boolean;
  readonly capabilities: EngineeringCapabilityFlags;
  readonly projectCount: number;
}

export interface EngineeringProjectSummary {
  readonly id: string;
  readonly name: string;
  readonly path: string;
  readonly type: EngineeringProjectTypeConfig;
  readonly exists: boolean;
  readonly source: EngineeringBackendSource;
  readonly workbenchId: string;
  readonly resourceUri?: string | undefined;
  readonly folderUri?: string | undefined;
}

export interface EngineeringProjectState {
  readonly project: EngineeringProjectSummary;
  readonly backend: EngineeringBackendConfig;
  readonly capabilities: EngineeringCapabilityFlags;
  readonly activeConnection: {
    readonly available: boolean;
    readonly source: "none" | "configuredProjectFiles";
    readonly reason?: string;
  };
}

export interface EngineeringListWorkbenchesResult {
  readonly backendCapabilities: EngineeringBackendCapability[];
  readonly workbenches: EngineeringWorkbenchSummary[];
  readonly count: number;
}

export interface EngineeringListProjectsInput {
  readonly workbenchId?: string | undefined;
  readonly type?: EngineeringProjectTypeConfig | undefined;
}

export interface EngineeringListProjectsResult {
  readonly backendCapabilities: EngineeringBackendCapability[];
  readonly projects: EngineeringProjectSummary[];
  readonly count: number;
}

export interface EngineeringProjectStateInput {
  readonly project?: string | undefined;
}

export interface EngineeringProjectStateResult {
  readonly backendCapabilities: EngineeringBackendCapability[];
  readonly projects: EngineeringProjectState[];
  readonly count: number;
}

export type EngineeringTreeItemType =
  | "project"
  | "systemManager"
  | "io"
  | "device"
  | "box"
  | "terminal"
  | "task"
  | "xmlElement"
  | "unknown";

export interface EngineeringTreeItemSummary {
  readonly id: string;
  readonly resourceUri?: string | undefined;
  readonly path: string;
  readonly name: string;
  readonly type: EngineeringTreeItemType;
  readonly xmlElement: string;
  readonly sourceFile: string;
  readonly project: EngineeringProjectSummary;
  readonly comment?: string | undefined;
  readonly childCount: number;
}

export interface EngineeringTreeItemDescription
  extends EngineeringTreeItemSummary {
  readonly settings: Record<string, string | number | boolean>;
  readonly children: EngineeringTreeItemSummary[];
}

export interface EngineeringTreeReadInput {
  readonly path: string;
  readonly project?: string | undefined;
}

export interface EngineeringTreeReadResult {
  readonly item: EngineeringTreeItemDescription;
}

export interface EngineeringTreeSearchInput {
  readonly query?: string | undefined;
  readonly name?: string | undefined;
  readonly type?: EngineeringTreeItemType | undefined;
  readonly comment?: string | undefined;
  readonly project?: string | undefined;
  readonly limit?: number | undefined;
}

export interface EngineeringTreeSearchResult {
  readonly items: EngineeringTreeItemSummary[];
  readonly count: number;
  readonly truncated: boolean;
}

export interface EngineeringTreeDescribeItemInput
  extends EngineeringTreeReadInput {}

export interface EngineeringTreeDescribeItemResult {
  readonly item: EngineeringTreeItemDescription;
}

export interface EngineeringIoTerminalSummary extends EngineeringTreeItemSummary {}

export interface EngineeringIoDeviceSummary extends EngineeringTreeItemSummary {
  readonly boxes: EngineeringTreeItemSummary[];
  readonly terminals: EngineeringIoTerminalSummary[];
  readonly boxCount: number;
  readonly terminalCount: number;
}

export interface EngineeringIoListTopologyInput {
  readonly project?: string | undefined;
}

export interface EngineeringIoListTopologyResult {
  readonly devices: EngineeringIoDeviceSummary[];
  readonly count: number;
}

export interface EngineeringIoDescribeDeviceInput {
  readonly device: string;
  readonly project?: string | undefined;
}

export interface EngineeringIoDescribeDeviceResult {
  readonly device: EngineeringIoDeviceSummary;
}

export interface EngineeringIoDescribeTerminalInput {
  readonly terminal: string;
  readonly project?: string | undefined;
}

export interface EngineeringIoDescribeTerminalResult {
  readonly terminal: EngineeringTreeItemDescription & {
    readonly channels: Array<EngineeringTreeItemDescription & {
      readonly entries: EngineeringTreeItemDescription[];
    }>;
  };
}

export interface EngineeringPlcListTasksInput {
  readonly project?: string | undefined;
}

export interface EngineeringPlcTaskInstance {
  readonly name?: string | undefined;
  readonly plcProjectFile?: string | undefined;
  readonly taskPouOid?: string | undefined;
  readonly sourceFile: string;
}

export interface EngineeringPlcTaskSummary {
  readonly name: string;
  readonly priority?: number | undefined;
  readonly cycleTimeUs?: number | undefined;
  readonly cycleTimeMs?: number | undefined;
  readonly autoStart?: boolean | undefined;
  readonly disabled?: boolean | undefined;
  readonly port?: number | undefined;
  readonly contextId?: string | undefined;
  readonly comment?: string | undefined;
  readonly pouCalls: string[];
  readonly pouCallsTruncated?: true;
  readonly instances: EngineeringPlcTaskInstance[];
  readonly instancesTruncated?: true;
  readonly sourceFiles: string[];
  readonly project: EngineeringProjectSummary;
}

export interface EngineeringPlcListTasksResult {
  readonly tasks: EngineeringPlcTaskSummary[];
  readonly count: number;
  readonly truncated: boolean;
  readonly provenance: typeof SAVED_PROJECT_PROVENANCE;
}

export interface EngineeringTcListIoLinksInput {
  readonly project?: string | undefined;
  readonly symbol?: string | undefined;
  readonly device?: string | undefined;
  readonly direction?: "all" | "input" | "output" | undefined;
  readonly limit?: number | undefined;
}

export interface EngineeringIoLink {
  readonly ownerA?: string | undefined;
  readonly ownerB?: string | undefined;
  readonly varA: string;
  readonly varB: string;
  readonly plcVariable?: string | undefined;
  readonly ioChannel?: string | undefined;
  readonly direction: "input" | "output" | "unknown";
  readonly sourceFile: string;
}

export interface EngineeringTcListIoLinksResult {
  readonly links: EngineeringIoLink[];
  readonly total: number;
  readonly limit: number;
  readonly truncated: boolean;
  readonly provenance: typeof SAVED_PROJECT_PROVENANCE;
}

export type EngineeringPlcObjectKind =
  | "program"
  | "functionBlock"
  | "function"
  | "gvl"
  | "dut"
  | "interface"
  | "method"
  | "action"
  | "property"
  | "unknown";

export interface EngineeringPlcPouSummary {
  readonly id: string;
  readonly resourceUri?: string | undefined;
  readonly name: string;
  readonly qualifiedName: string;
  readonly kind: EngineeringPlcObjectKind;
  readonly path: string;
  readonly sourceFile: string;
  /** File-backed snapshot; the live editor buffer has not been inspected. */
  readonly provenance: {
    readonly source: "configuredProjectFile";
    readonly editorState: "unknown";
    /** Digest of the exact source-file bytes read, not of the display sections. */
    readonly fileDigestSha256: string;
    readonly textRepresentation: "normalizedSections";
  };
  readonly project: EngineeringProjectSummary;
}

export interface EngineeringPlcPouContent extends EngineeringPlcPouSummary {
  readonly declaration: string;
  readonly implementation: string;
  readonly rawText: string;
}

export interface EngineeringPlcListPousInput {
  readonly project?: string | undefined;
  readonly kind?: EngineeringPlcObjectKind | undefined;
}

export interface EngineeringPlcListPousResult {
  readonly pous: EngineeringPlcPouSummary[];
  readonly count: number;
}

export interface EngineeringPlcReadPouInput {
  readonly pou: string;
  readonly project?: string | undefined;
}

export interface EngineeringPlcReadPouResult {
  readonly pou: EngineeringPlcPouContent;
}

export interface EngineeringPlcSearchCodeInput {
  readonly query: string;
  readonly project?: string | undefined;
  readonly kind?: EngineeringPlcObjectKind | undefined;
  readonly limit?: number | undefined;
}

export interface EngineeringPlcCodeSearchMatch {
  readonly pou: EngineeringPlcPouSummary;
  readonly section: "declaration" | "implementation" | "raw";
  readonly line: number;
  readonly snippet: string;
}

export interface EngineeringPlcSearchCodeResult {
  readonly matches: EngineeringPlcCodeSearchMatch[];
  readonly count: number;
  readonly truncated: boolean;
}

export interface EngineeringPlcDescribePouInput
  extends EngineeringPlcReadPouInput {}

export interface EngineeringPlcDescribePouResult {
  readonly pou: EngineeringPlcPouSummary;
  readonly declarationLineCount: number;
  readonly implementationLineCount: number;
  readonly declarationPreview: string;
  readonly implementationPreview: string;
}

export interface EngineeringPlcLibrarySummary {
  readonly id: string;
  readonly resourceUri?: string | undefined;
  readonly sourceFileUri?: string | undefined;
  readonly name: string;
  readonly sourceFile: string;
  readonly project: EngineeringProjectSummary;
  readonly version?: string | undefined;
  readonly namespace?: string | undefined;
}

export interface EngineeringPlcListLibrariesInput {
  readonly project?: string | undefined;
}

export interface EngineeringPlcListLibrariesResult {
  readonly libraries: EngineeringPlcLibrarySummary[];
  readonly count: number;
}

export interface EngineeringPlcDescribeLibraryInput {
  readonly library: string;
  readonly project?: string | undefined;
}

export interface EngineeringPlcDescribeLibraryResult {
  readonly library: EngineeringPlcLibrarySummary;
}

export type EngineeringHmiArtifactKind =
  | "view"
  | "control"
  | "userControl"
  | "content"
  | "unknown";

export interface EngineeringHmiProjectSummary {
  readonly project: EngineeringProjectSummary;
  readonly artifactCount: number;
  readonly routerPort?: number | undefined;
  readonly serverPort?: number | undefined;
  readonly previewAvailable: boolean;
  readonly previewReason?: string | undefined;
}

export interface EngineeringHmiArtifactSummary {
  readonly id: string;
  readonly resourceUri: string;
  readonly name: string;
  readonly kind: EngineeringHmiArtifactKind;
  readonly path: string;
  readonly sourceFile: string;
  readonly project: EngineeringProjectSummary;
}

export interface EngineeringHmiStateInput {
  readonly project?: string | undefined;
}

export interface EngineeringHmiStateResult {
  readonly backendCapabilities: EngineeringBackendCapability[];
  readonly projects: EngineeringHmiProjectSummary[];
  readonly count: number;
  readonly activeConnection: {
    readonly available: boolean;
    readonly source: "none" | "configuredProjectFiles";
    readonly reason?: string | undefined;
  };
}

export interface EngineeringHmiListProjectsInput {
  readonly project?: string | undefined;
}

export interface EngineeringHmiListProjectsResult {
  readonly projects: EngineeringHmiProjectSummary[];
  readonly count: number;
}

export interface EngineeringHmiPreviewInfoInput {
  readonly project?: string | undefined;
}

export interface EngineeringHmiPreviewInfoResult {
  readonly available: boolean;
  readonly project?: EngineeringProjectSummary | undefined;
  readonly routerPort?: number | undefined;
  readonly serverPort?: number | undefined;
  readonly url?: string | undefined;
  readonly reason?: string | undefined;
}

export interface EngineeringHmiListControlsInput {
  readonly project?: string | undefined;
  readonly kind?: EngineeringHmiArtifactKind | undefined;
  readonly limit?: number | undefined;
}

export interface EngineeringHmiListControlsResult {
  readonly controls: EngineeringHmiArtifactSummary[];
  readonly count: number;
  readonly truncated: boolean;
  readonly available: boolean;
  readonly reason?: string | undefined;
}

export type EngineeringBuildScope = "twinCatProject" | "plcProject";
export type EngineeringBuildStatus =
  | "succeeded"
  | "failed"
  | "unavailable"
  | "skipped";
export type EngineeringIssueSeverity = "error" | "warning" | "info";
export type EngineeringOutputChannel = "build" | "engineering";

export interface EngineeringBuildInput {
  readonly project?: string | undefined;
  readonly target?: string | undefined;
  readonly timeoutMs?: number | undefined;
}

export interface EngineeringBuildSafetyBoundary {
  readonly activateConfiguration: false;
  readonly download: false;
  readonly login: false;
  readonly run: false;
  readonly stop: false;
}

export interface EngineeringIssue {
  readonly id: string;
  readonly uri: string;
  readonly severity: EngineeringIssueSeverity;
  readonly message: string;
  readonly project?: EngineeringProjectSummary | undefined;
  readonly source: "engineeringBackend" | "compiler" | "parser";
  readonly code?: string | undefined;
  readonly file?: string | undefined;
  readonly line?: number | undefined;
  readonly column?: number | undefined;
}

export interface EngineeringBuildResult {
  readonly scope: EngineeringBuildScope;
  readonly status: EngineeringBuildStatus;
  readonly available: boolean;
  readonly backend: EngineeringBackendConfig;
  readonly project?: EngineeringProjectSummary | undefined;
  readonly target?: string | undefined;
  readonly startedAt: string;
  readonly completedAt: string;
  readonly durationMs: number;
  readonly safetyBoundary: EngineeringBuildSafetyBoundary;
  readonly reason?: string | undefined;
  readonly errors: EngineeringIssue[];
  readonly warnings: EngineeringIssue[];
  readonly output: {
    readonly channel: EngineeringOutputChannel;
    readonly text: string;
    readonly truncated: boolean;
  };
}

export interface EngineeringBuildAndGetErrorsInput extends EngineeringBuildInput {
  readonly limit?: number | undefined;
}

export interface EngineeringBuildAndGetErrorsResult {
  readonly build: EngineeringBuildResult;
  readonly errors: EngineeringIssue[];
  readonly warnings: EngineeringIssue[];
  readonly count: number;
  readonly truncated: boolean;
}

export interface EngineeringErrorListInput {
  readonly project?: string | undefined;
  readonly severity?: EngineeringIssueSeverity | readonly EngineeringIssueSeverity[] | undefined;
  readonly limit?: number | undefined;
}

export interface EngineeringErrorListResult {
  readonly available: boolean;
  readonly backend: EngineeringBackendConfig;
  readonly errors: EngineeringIssue[];
  readonly warnings: EngineeringIssue[];
  readonly issues: EngineeringIssue[];
  readonly count: number;
  readonly truncated: boolean;
  readonly reason?: string | undefined;
}

export interface EngineeringErrorContextInput {
  readonly error?: string | undefined;
  readonly file?: string | undefined;
  readonly line?: number | undefined;
  readonly project?: string | undefined;
  readonly contextLines?: number | undefined;
}

export interface EngineeringErrorContextResult {
  readonly available: boolean;
  readonly backend: EngineeringBackendConfig;
  readonly issue?: EngineeringIssue | undefined;
  readonly file?: string | undefined;
  readonly line?: number | undefined;
  readonly context?: {
    readonly startLine: number;
    readonly endLine: number;
    readonly text: string;
  } | undefined;
  readonly provenance?: { readonly source: "configuredProjectFile"; readonly editorState: "unknown" } | undefined;
  readonly reason?: string | undefined;
}

export interface EngineeringOutputReadInput {
  readonly project?: string | undefined;
  readonly channel?: EngineeringOutputChannel | undefined;
  readonly contains?: string | undefined;
  readonly limitBytes?: number | undefined;
  readonly tailLines?: number | undefined;
}

export interface EngineeringOutputReadResult {
  readonly available: boolean;
  readonly backend: EngineeringBackendConfig;
  readonly channel: EngineeringOutputChannel;
  readonly text: string;
  readonly bytesRead: number;
  readonly truncated: boolean;
  readonly reason?: string | undefined;
}

export type EngineeringResourceScheme =
  | "plcc"
  | "plcpp"
  | "err"
  | "io"
  | "tcfile"
  | "tcfolder";

export type EngineeringResourceKind =
  | "plcObject"
  | "plcPlusPlusObject"
  | "engineeringIssue"
  | "ioItem"
  | "file"
  | "folder";

export interface EngineeringResourceReadInput {
  readonly uri: string;
  readonly limitBytes?: number | undefined;
  readonly contextLines?: number | undefined;
}

export interface EngineeringResourceReadResult {
  readonly uri: string;
  readonly scheme: EngineeringResourceScheme;
  readonly kind: EngineeringResourceKind;
  readonly available: boolean;
  readonly contentType?: string | undefined;
  readonly text?: string | undefined;
  readonly data?: unknown;
  readonly bytesRead?: number | undefined;
  readonly truncated: boolean;
  readonly reason?: string | undefined;
}

interface SolutionProjectReference {
  readonly name: string;
  readonly path: string;
}

interface InternalTreeItem {
  readonly id: string;
  readonly path: string;
  readonly name: string;
  readonly type: EngineeringTreeItemType;
  readonly xmlElement: string;
  readonly sourceFile: string;
  readonly project: EngineeringProjectSummary;
  readonly settings: Record<string, string | number | boolean>;
  readonly childIds: string[];
  readonly parentId?: string | undefined;
  readonly comment?: string | undefined;
}

interface TreeIndex {
  readonly items: Map<string, InternalTreeItem>;
  readonly byPath: Map<string, InternalTreeItem>;
}

const WORKBENCH_ID = "configured-project-files";
const MAX_REFERENCED_PROJECT_FILES = 200;
const DEFAULT_TREE_SEARCH_LIMIT = 50;
const MAX_TREE_SEARCH_LIMIT = 250;
const SAVED_PROJECT_PROVENANCE = { source: "configuredProjectFile", editorState: "unknown" } as const;
const MAX_PROJECT_XML_FILES = 512;
const MAX_SEMANTIC_FILES = 2_048;
const MAX_TASKS = 200;
const MAX_TASK_CALLS = 100;
const MAX_TASK_INSTANCES = 100;
const XML_REFERENCE_EXTENSIONS = new Set([
  ".xti",
  ".xml",
  ".tcio",
  ".xtp",
  ".tctto",
]);
const PLC_OBJECT_EXTENSIONS = new Set([".tcpou", ".tcgvl", ".tcdut", ".tcio"]);
const HMI_ARTIFACT_EXTENSIONS = new Set([
  ".view",
  ".control",
  ".usercontrol",
  ".content",
  ".html",
]);
const DEFAULT_CODE_SEARCH_LIMIT = 50;
const MAX_CODE_SEARCH_LIMIT = 250;
const CODE_PREVIEW_LINE_COUNT = 12;
const DEFAULT_HMI_ARTIFACT_LIMIT = 50;
const MAX_HMI_ARTIFACT_LIMIT = 250;
const DEFAULT_ENGINEERING_ISSUE_LIMIT = 50;
const MAX_ENGINEERING_ISSUE_LIMIT = 250;
const DEFAULT_ENGINEERING_CONTEXT_LINES = 3;
const MAX_ENGINEERING_CONTEXT_LINES = 20;
const DEFAULT_ENGINEERING_OUTPUT_LIMIT_BYTES = 65_536;
const MAX_ENGINEERING_OUTPUT_LIMIT_BYTES = 1_048_576;
const DEFAULT_RESOURCE_LIMIT_BYTES = 65_536;
const MAX_RESOURCE_LIMIT_BYTES = 1_048_576;
const MAX_FOLDER_RESOURCE_ENTRIES = 250;
const BUILD_SAFETY_BOUNDARY: EngineeringBuildSafetyBoundary = {
  activateConfiguration: false,
  download: false,
  login: false,
  run: false,
  stop: false,
};
const CONFIGURED_BACKEND_BUILD_UNAVAILABLE_REASON =
  "The configured project-file backend has no live XAE/Visual Studio Automation Interface connection, so it cannot run TwinCAT builds or read compiler error lists.";
const projectXmlOptions = {
  ignoreAttributes: false,
  attributeNamePrefix: "@",
  textNodeName: "#text",
  trimValues: true,
};
const xmlParser = new XMLParser(projectXmlOptions);
const semanticXmlParser = new XMLParser({ ...projectXmlOptions, captureMetaData: true });
const xmlNodeMetadata = XMLParser.getMetaDataSymbol() as symbol;
const semanticXmlSources = new WeakMap<Record<string, unknown>, { text: string; lineStarts: number[] }>();

function semanticXmlSite(file: ProjectXmlFile, element: Record<string, unknown>): ProjectXmlSite | undefined {
  const source = semanticXmlSources.get(file.xml);
  const offset = (element as { [xmlNodeMetadata]?: { startIndex?: number } })[xmlNodeMetadata]?.startIndex;
  if (!source || offset === undefined) return undefined;
  const { text, lineStarts } = source;
  let low = 0;
  let high = lineStarts.length;
  while (high - low > 1) {
    const middle = Math.floor((low + high) / 2);
    if (lineStarts[middle]! <= offset) low = middle;
    else high = middle;
  }
  const column = offset - lineStarts[low]! + 1;
  return {
    objectId: xmlSetting(element, "Id", "ObjectId", "OTCID", "Oid") ?? "xml:" + offset,
    span: { offset, length: 1, line: low + 1, column },
    snippet: sourceLineSnippet(text, offset, column),
  };
}

function capabilities(
  runtimeOnly: boolean,
  engineeringRead: boolean,
  engineeringWrite = false,
): EngineeringCapabilityFlags {
  return {
    runtimeOnly,
    engineeringRead,
    engineeringWrite,
  };
}

function inferProjectType(path: string): EngineeringProjectTypeConfig {
  switch (extname(path).toLowerCase()) {
    case ".sln":
      return "solution";
    case ".tsproj":
    case ".xti":
      return "sysManager";
    case ".plcproj":
    case ".tctto":
      return "plc";
    case ".hmiproj":
    case ".hmi":
      return "hmi";
    default:
      return "unknown";
  }
}

function projectName(path: string): string {
  const extension = extname(path);
  return extension.length === 0
    ? basename(path)
    : basename(path, extension);
}

function normalizeProjectPath(path: string, basePath?: string): string {
  if (isAbsolute(path)) {
    return normalize(path);
  }

  return normalize(join(basePath ?? process.cwd(), ...path.split(/[\\/]+/)));
}

function isSameOrInsideDirectory(path: string, directory: string): boolean {
  const relativePath = relative(normalize(directory), normalize(path));
  return (
    relativePath.length === 0 ||
    (relativePath !== ".." && !relativePath.startsWith(".." + sep) && !isAbsolute(relativePath))
  );
}

function containedFile(path: string, root: string): string | undefined {
  if (!isSameOrInsideDirectory(path, root)) return undefined;
  try {
    const canonicalPath = realpathSync.native(path);
    const canonicalRoot = realpathSync.native(root);
    if (isSameOrInsideDirectory(canonicalPath, canonicalRoot) && statSync(canonicalPath).isFile()) {
      return canonicalPath;
    }
  } catch {
    // Missing and unreadable references are skipped.
  }
  return undefined;
}

function encodedQuery(params: Record<string, string>): string {
  return new URLSearchParams(params).toString();
}

function tcFileUri(path: string): string {
  return `tcfile://file?${encodedQuery({ path: normalize(path) })}`;
}

function tcFolderUri(path: string): string {
  return `tcfolder://folder?${encodedQuery({ path: normalize(path) })}`;
}

function plccPouUri(project: EngineeringProjectSummary, qualifiedName: string): string {
  return `plcc://pou?${encodedQuery({
    project: project.id,
    name: qualifiedName,
  })}`;
}

function ioItemUri(project: EngineeringProjectSummary, treePath: string): string {
  return `io://item?${encodedQuery({
    project: project.id,
    path: treePath,
  })}`;
}

function limitBytes(value: string, maxBytes: number): {
  readonly text: string;
  readonly bytesRead: number;
  readonly truncated: boolean;
} {
  const bytes = Buffer.from(value, "utf8");
  if (bytes.length <= maxBytes) {
    return {
      text: value,
      bytesRead: bytes.length,
      truncated: false,
    };
  }

  return {
    text: bytes.subarray(0, maxBytes).toString("utf8"),
    bytesRead: maxBytes,
    truncated: true,
  };
}

function parseEngineeringResourceUri(uri: string): {
  readonly scheme: EngineeringResourceScheme;
  readonly kind: EngineeringResourceKind;
  readonly params: URLSearchParams;
} {
  let parsed: URL;
  try {
    parsed = new URL(uri);
  } catch {
    throw new Error(`Engineering resource URI "${uri}" is not a valid URI.`);
  }

  const scheme = parsed.protocol.slice(0, -1);

  switch (scheme) {
    case "plcc":
      return { scheme, kind: "plcObject", params: parsed.searchParams };
    case "plcpp":
      return { scheme, kind: "plcPlusPlusObject", params: parsed.searchParams };
    case "err":
      return { scheme, kind: "engineeringIssue", params: parsed.searchParams };
    case "io":
      return { scheme, kind: "ioItem", params: parsed.searchParams };
    case "tcfile":
      return { scheme, kind: "file", params: parsed.searchParams };
    case "tcfolder":
      return { scheme, kind: "folder", params: parsed.searchParams };
    default:
      throw new Error(`Engineering resource URI scheme "${scheme}" is not supported.`);
  }
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [value];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function scalarValue(value: unknown): string | number | boolean | undefined {
  if (
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return value;
  }

  if (isRecord(value)) {
    const text = value["#text"];
    if (
      typeof text === "string" ||
      typeof text === "number" ||
      typeof text === "boolean"
    ) {
      return text;
    }
  }

  return undefined;
}

function settingValueAsString(value: string | number | boolean): string {
  return String(value).trim();
}

function collectSettings(
  element: Record<string, unknown>,
): Record<string, string | number | boolean> {
  const settings: Record<string, string | number | boolean> = {};

  for (const [key, value] of Object.entries(element)) {
    if (key === "#text") {
      continue;
    }

    const scalar = scalarValue(value);
    if (scalar === undefined) {
      continue;
    }

    const normalizedKey = key.startsWith("@") ? key.slice(1) : key;
    if (normalizedKey.length > 0) {
      settings[normalizedKey] = scalar;
    }
  }

  return settings;
}

function childElementEntries(
  element: Record<string, unknown>,
): Array<readonly [string, unknown]> {
  return Object.entries(element).filter(([key, value]) => {
    if (key.startsWith("@") || key === "#text") {
      return false;
    }

    return isRecord(value) || Array.isArray(value);
  });
}

function stringSetting(
  settings: Record<string, string | number | boolean>,
  ...keys: string[]
): string | undefined {
  for (const key of keys) {
    const value = settings[key];
    if (value !== undefined) {
      const text = settingValueAsString(value);
      if (text.length > 0) {
        return text;
      }
    }
  }

  return undefined;
}

function firstChildScalar(
  element: Record<string, unknown>,
  ...keys: string[]
): string | undefined {
  for (const key of keys) {
    const value = scalarValue(element[key]);
    if (value !== undefined) {
      const text = settingValueAsString(value);
      if (text.length > 0) {
        return text;
      }
    }
  }

  return undefined;
}

function displayName(
  elementName: string,
  element: Record<string, unknown>,
  fallbackIndex: number,
): string {
  const settings = collectSettings(element);
  return (
    stringSetting(
      settings,
      "Name",
      "name",
      "Include",
      "Path",
      "File",
      "Id",
      "Type",
    ) ??
    firstChildScalar(element, "Name", "name", "Comment", "Description") ??
    `${elementName}[${fallbackIndex + 1}]`
  );
}

function commentText(
  element: Record<string, unknown>,
  settings: Record<string, string | number | boolean>,
): string | undefined {
  return (
    stringSetting(settings, "Comment", "comment", "Description", "description") ??
    firstChildScalar(element, "Comment", "Description", "DescriptionText")
  );
}

function* xmlChildren(container: Record<string, unknown>, name: string): Generator<Record<string, unknown>> {
  for (const child of asArray(container[name])) {
    if (isRecord(child)) yield child;
  }
}

function xmlSetting(element: Record<string, unknown>, ...names: string[]): string | undefined {
  for (const name of names) {
    const text = firstChildScalar(element, "@" + name, name);
    if (text !== undefined) return text;
  }
  return undefined;
}

function classifyTreeItem(
  elementName: string,
  name: string,
  settings: Record<string, string | number | boolean>,
  element: Record<string, unknown>,
): EngineeringTreeItemType {
  if (elementName === "Device") return "device";
  if (elementName === "Task") return "task";
  const haystack = [
    elementName,
    name,
    stringSetting(settings, "Type", "SubType", "Class", "ClassName") ?? "",
    elementName === "Box" && isRecord(element.EtherCAT) ? xmlSetting(element.EtherCAT, "Type", "Desc") ?? "" : "",
  ]
    .join(" ")
    .toLowerCase();

  if (
    elementName === "Terminal" ||
    (elementName === "Box" && /terminal|(^|[^a-z0-9])(el|kl|ej|ep)\d{4}([^a-z0-9]|$)/i.test(haystack))
  ) {
    return "terminal";
  }

  if (
    elementName !== "Box" &&
    (haystack.includes("ethercat master") ||
      haystack.includes("i/o device") ||
      haystack.includes("io device") ||
      elementName.toLowerCase().endsWith("device"))
  ) {
    return "device";
  }

  if (
    elementName === "Box" ||
    /(?:box|slave|module)$/i.test(elementName)
  ) {
    return "box";
  }

  if (haystack.includes("task")) {
    return "task";
  }

  if (haystack.includes("i/o") || haystack.includes("io")) {
    return "io";
  }

  if (haystack.includes("project")) {
    return "project";
  }

  return "xmlElement";
}

function pathSegment(
  elementName: string,
  name: string,
  siblingIndex: number,
): string {
  const safeName = name.replaceAll("/", "_").trim();
  const base = safeName.length > 0 ? `${elementName}:${safeName}` : elementName;
  return siblingIndex === 0 ? base : `${base}[${siblingIndex + 1}]`;
}

function isXmlReference(path: string): boolean {
  return XML_REFERENCE_EXTENSIONS.has(extname(path).toLowerCase());
}

interface ProjectXmlFile {
  readonly path: string;
  readonly canonicalPath: string;
  readonly xml: Record<string, unknown>;
}

function referencePath(
  value: string,
  sourceFile: string,
  projectFile: string,
  root: string,
  elementName: string,
  includeMissing = false,
  findContainedFile = containedFile,
): string | undefined {
  const dir = dirname(sourceFile);
  const projectDir = dirname(projectFile);
  const candidates = [normalizeProjectPath(value, dir)];
  if (extname(value).toLowerCase() === ".xti" && !/[\\/]/.test(value)) {
    // XAE stores split items in _Config and nests their children in a folder
    // with the same name as the referring XTI file.
    if (extname(sourceFile).toLowerCase() === ".xti") {
      candidates.unshift(normalizeProjectPath(value, join(dir, projectName(sourceFile))));
    }
    const configFolder = elementName === "Device" || elementName === "Box" ? "IO"
      : elementName === "Project" ? "PLC"
      : elementName === "Task" ? "RT"
      : undefined;
    if (configFolder) candidates.push(normalizeProjectPath(value, join(projectDir, "_Config", configFolder)));
  }
  if (extname(value).toLowerCase() === ".plcproj" && dir !== projectDir) {
    candidates.unshift(normalizeProjectPath(value, projectDir));
  }
  return candidates.find(path => findContainedFile(path, root) !== undefined) ?? (includeMissing ? candidates[0] : undefined);
}

function* projectFileReferences(
  file: Pick<ProjectXmlFile, "path" | "xml">,
  projectFile: string,
  root: string,
  predicate: (path: string, elementName: string) => boolean,
  includeMissing = false,
  findContainedFile = containedFile,
  trackPlcOwner = false,
): Generator<{ path: string; plcOwner: SavedPlcOwner }> {
  function* visit(element: Record<string, unknown>, name: string, inheritedPlc: SavedPlcOwner):
    Generator<{ path: string; plcOwner: SavedPlcOwner }> {
    const owner = trackPlcOwner ? savedPlcOwner(element, name, file.path, projectFile, root, findContainedFile) : undefined;
    const plcOwner = owner === undefined ? inheritedPlc : owner;
    for (const [key, value] of Object.entries(element)) {
      if (key.startsWith("@") && typeof value === "string" && predicate(value, name)) {
        const path = referencePath(value, file.path, projectFile, root, name, includeMissing, findContainedFile);
        if (path !== undefined) yield { path, plcOwner };
      }
    }
    for (const [name] of childElementEntries(element)) {
      for (const child of xmlChildren(element, name)) yield* visit(child, name, plcOwner);
    }
  }
  yield* visit(file.xml, "", undefined);
}

function collectFileReferences(
  file: Pick<ProjectXmlFile, "path" | "xml">,
  projectFile: string,
  root: string,
  predicate: (path: string) => boolean = isXmlReference,
  limit = MAX_REFERENCED_PROJECT_FILES,
): Set<string> {
  const references = new Set<string>();
  for (const { path: reference } of projectFileReferences(file, projectFile, root, predicate)) {
    references.add(reference);
    if (references.size >= limit) break;
  }
  return references;
}

function parseProjectXml(path: string, canonicalPath: string): ProjectXmlFile | undefined {
  const xml: unknown = xmlParser.parse(readFileSync(canonicalPath, "utf8"));
  return isRecord(xml) ? { path, canonicalPath, xml } : undefined;
}

function readProjectXml(path: string, root: string, visited: Set<string>): ProjectXmlFile | undefined {
  const canonicalPath = containedFile(path, root);
  if (canonicalPath === undefined || visited.has(canonicalPath)) return undefined;
  visited.add(canonicalPath);
  return parseProjectXml(path, canonicalPath);
}

interface ProjectXmlBudget {
  remaining: number;
  truncated: boolean;
}

function* walkProjectXml(
  projectFile: string,
  root: string,
  predicate: (path: string) => boolean,
  budget: ProjectXmlBudget,
  onReference?: (source: ProjectXmlFile, path: string, canonicalPath: string) => void,
): Generator<ProjectXmlFile> {
  const visited = new Set<string>();
  function* visit(path: string, source?: ProjectXmlFile): Generator<ProjectXmlFile> {
    const canonicalPath = containedFile(path, root);
    if (canonicalPath === undefined) return;
    if (source) onReference?.(source, path, canonicalPath);
    if (visited.has(canonicalPath)) return;
    if (budget.remaining === 0) {
      budget.truncated = true;
      return;
    }
    visited.add(canonicalPath);
    budget.remaining--;
    const file = parseProjectXml(path, canonicalPath);
    if (!file) return;

    yield file;
    for (const { path: reference } of projectFileReferences(file, projectFile, root, predicate)) {
      yield* visit(reference, file);
      if (budget.truncated) return;
    }
  }
  yield* visit(projectFile);
}

function* xmlDescendants(
  container: Record<string, unknown>,
): Generator<{ name: string; element: Record<string, unknown> }> {
  for (const [name] of childElementEntries(container)) {
    for (const element of xmlChildren(container, name)) {
      yield { name, element };
      yield* xmlDescendants(element);
    }
  }
}

function numericSetting(element: Record<string, unknown>, ...names: string[]): number | undefined {
  const value = xmlSetting(element, ...names);
  if (value === undefined) return undefined;
  const number = Number(value.replace(/^#x/i, "0x"));
  return Number.isFinite(number) ? number : undefined;
}

function booleanSetting(element: Record<string, unknown>, name: string): boolean | undefined {
  switch (xmlSetting(element, name)?.toLowerCase()) {
    case "true":
    case "1": return true;
    case "false":
    case "0": return false;
    default: return undefined;
  }
}

interface TaskDefinition {
  readonly summary: EngineeringPlcTaskSummary & { instancesTruncated?: true };
  readonly plc: boolean;
  readonly plcProjectFile?: string | undefined;
  readonly oid?: string | undefined;
}

function savedTask(
  element: Record<string, unknown>,
  file: ProjectXmlFile,
  project: EngineeringProjectSummary,
  plcProjectFile?: string,
): TaskDefinition | undefined {
  const plc = /\.(tctto|plcproj)$/i.test(file.path);
  const savedName = xmlSetting(element, "Name");
  if ((savedName === undefined || savedName === "__FILENAME__") && !/\.(xti|tctto)$/i.test(file.path)) return undefined;
  const name = !savedName || savedName === "__FILENAME__" ? projectName(file.path) : savedName;
  const ns = numericSetting(element, "CycleTimeNs");
  const ms = numericSetting(element, "CycleTimeMs");
  const cycle = numericSetting(element, "CycleTime");
  // System Manager saves 100 ns ticks. TcTTO saves microseconds.
  const cycleTimeUs = ns !== undefined ? ns / 1000 : ms !== undefined ? ms * 1000
    : cycle === undefined ? undefined : plc ? cycle : cycle / 10;
  const pouCalls: string[] = [];
  let pouCallsTruncated = false;
  for (const { name, element: call } of xmlDescendants(element)) {
    if (name !== "PouCall") continue;
    const program = xmlSetting(call, "Name");
    if (program === undefined) continue;
    if (pouCalls.length === MAX_TASK_CALLS) {
      pouCallsTruncated = true;
      break;
    }
    pouCalls.push(program);
  }
  return { plc, plcProjectFile, oid: xmlSetting(element, "OTCID", "Oid", "ObjectId", "Id"), summary: {
    name,
    priority: numericSetting(element, "Priority", "Prio"),
    cycleTimeUs,
    cycleTimeMs: cycleTimeUs === undefined ? undefined : cycleTimeUs / 1000,
    autoStart: booleanSetting(element, "AutoStart"),
    disabled: booleanSetting(element, "Disable"),
    port: numericSetting(element, "Port", "AmsPort"),
    contextId: xmlSetting(element, "ContextId", "Id"),
    comment: xmlSetting(element, "Comment"),
    pouCalls,
    ...(pouCallsTruncated ? { pouCallsTruncated: true } : {}),
    instances: [],
    sourceFiles: [file.path],
    project,
  } };
}

// Undefined inherits the surrounding scope. Null is an explicit owner that cannot be read.
type SavedPlcOwner = string | null | undefined;

function savedPlcOwner(element: Record<string, unknown>, name: string, source: string,
  projectFile: string, root: string, findContainedFile = containedFile): SavedPlcOwner {
  if (name !== "Project" && name !== "Instance" && name !== "Task" && name !== "TaskPouOid") return undefined;
  const reference = xmlSetting(element, "PlcProjectFile", "PrjFilePath");
  if (reference === undefined || (name === "Project" && !/\.plcproj$/i.test(reference))) return undefined;
  const path = referencePath(reference, source, projectFile, root, name, false, findContainedFile);
  return (path && findContainedFile(path, root)) ?? null;
}

interface TaskAssignment {
  readonly sourceElement: Record<string, unknown>;
  readonly plcOwner: SavedPlcOwner;
  readonly instance: EngineeringPlcTaskInstance;
  readonly programName?: string | undefined;
  readonly taskName?: string | undefined;
  readonly priority?: number | undefined;
}

function* taskAssignments(
  file: ProjectXmlFile,
  projectFile: string,
  root: string,
  fileOwner: SavedPlcOwner = /\.plcproj$/i.test(file.path) ? file.canonicalPath : undefined,
): Generator<TaskAssignment> {
  function* visit(element: Record<string, unknown>, name: string, inheritedPlc: SavedPlcOwner): Generator<TaskAssignment> {
    const owner = savedPlcOwner(element, name, file.path, projectFile, root);
    const plc = owner === undefined ? inheritedPlc : owner;
    if (isRecord(element.TaskPouOids)) {
      const contexts = isRecord(element.Contexts) ? [...xmlChildren(element.Contexts, "Context")] : [];
      for (const row of xmlChildren(element.TaskPouOids, "TaskPouOid")) {
        const priority = numericSetting(row, "Prio", "Priority");
        const matchingContexts = priority === undefined ? [] : contexts.filter(
          context => numericSetting(context, "Priority", "Prio") === priority,
        );
        const rowOwner = savedPlcOwner(row, "TaskPouOid", file.path, projectFile, root);
        const plcOwner = rowOwner === undefined ? plc : rowOwner;
        const rowProgram = xmlSetting(row, "PouName", "ProgramName");
        yield {
          sourceElement: rowProgram === undefined ? element : row,
          plcOwner,
          priority,
          programName: rowProgram ?? xmlSetting(element, "PouName", "ProgramName"),
          taskName: xmlSetting(row, "TaskName", "Name") ??
            (matchingContexts.length === 1 ? xmlSetting(matchingContexts[0]!, "Name") : undefined),
          instance: {
            name: name === "Instance" ? xmlSetting(element, "Name") : undefined,
            plcProjectFile: plcOwner ?? undefined,
            taskPouOid: xmlSetting(row, "OTCID", "Oid", "ObjectId"),
            sourceFile: file.path,
          },
        };
      }
    }
    for (const [childName] of childElementEntries(element)) {
      if (childName === "TaskPouOids" || childName === "Contexts") continue;
      for (const child of xmlChildren(element, childName)) yield* visit(child, childName, plc);
    }
  }
  yield* visit(file.xml, "", fileOwner);
}

function taskId(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const id = value.toLowerCase().replace(/^#x/, "0x");
  return /^(?:0x[0-9a-f]+|\d+)$/.test(id) ? String(Number(id)) : id;
}

function associateTaskInstances(definitions: TaskDefinition[], assignments: Iterable<TaskAssignment>): void {
  for (const { instance, taskName, priority } of assignments) {
    const match = definitions.filter(({ plc, plcProjectFile }) =>
      !plc || !instance.plcProjectFile || !plcProjectFile || instance.plcProjectFile === plcProjectFile,
    );
    const oid = taskId(instance.taskPouOid);
    const byOid = oid === undefined ? [] : match.filter(task => taskId(task.oid) === oid);
    const candidates = byOid.length ? byOid : match.filter(({ summary }) =>
      (taskName !== undefined || priority !== undefined) &&
      (taskName === undefined || summary.name.toLowerCase() === taskName.toLowerCase()) &&
      (priority === undefined || summary.priority === priority),
    );
    const system = candidates.filter(candidate => !candidate.plc);
    const unique = system.length ? system : candidates;
    if (unique.length !== 1) continue;
    const summary = unique[0]!.summary;
    const { instances, sourceFiles } = summary;
    if (instances.length === MAX_TASK_INSTANCES) {
      summary.instancesTruncated = true;
      continue;
    }
    instances.push(instance);
    if (!sourceFiles.includes(instance.sourceFile)) sourceFiles.push(instance.sourceFile);
  }
}

function mergeTaskDefinitions(definitions: TaskDefinition[]): EngineeringPlcTaskSummary[] {
  const system = definitions.filter(task => !task.plc);
  const remaining = new Set(definitions.filter(task => task.plc));
  const matches = new Map<TaskDefinition, TaskDefinition[]>();
  for (const plc of remaining) {
    const candidates = system.filter(({ summary }) =>
      summary.name.toLowerCase() === plc.summary.name.toLowerCase() &&
      (summary.priority === undefined || plc.summary.priority === undefined || summary.priority === plc.summary.priority),
    );
    const associated = candidates.filter(({ summary }) => plc.plcProjectFile &&
      summary.instances.some(instance => instance.plcProjectFile === plc.plcProjectFile),
    );
    const unique = associated.length ? associated : candidates.filter(({ summary }) =>
      !plc.plcProjectFile || !summary.instances.some(instance => instance.plcProjectFile),
    );
    if (unique.length === 1) {
      const target = unique[0]!;
      const group = matches.get(target) ?? [];
      group.push(plc);
      matches.set(target, group);
    }
  }
  const merged = system.map<EngineeringPlcTaskSummary>(task => {
    const group = matches.get(task);
    const saved = task.summary;
    if (group?.length !== 1) return saved;
    const plc = group[0]!;
    remaining.delete(plc);
    const fields = Object.fromEntries(Object.entries(saved).filter(([, value]) => value !== undefined));
    const instances = [...saved.instances, ...plc.summary.instances];
    const instancesTruncated = saved.instancesTruncated || plc.summary.instancesTruncated ||
      instances.length > MAX_TASK_INSTANCES;
    return {
      ...plc.summary,
      ...fields,
      pouCalls: plc.summary.pouCalls.length ? plc.summary.pouCalls : saved.pouCalls,
      sourceFiles: [...new Set([...saved.sourceFiles, ...plc.summary.sourceFiles])],
      instances: instances.slice(0, MAX_TASK_INSTANCES),
      ...(instancesTruncated ? { instancesTruncated: true } : {}),
    };
  });
  return [...merged, ...Array.from(remaining, task => task.summary)];
}

function ownerName(value: unknown): string | undefined {
  if (isRecord(value)) return xmlSetting(value, "Name", "Path") ?? firstChildScalar(value, "#text");
  return typeof value === "string" ? value.trim() || undefined : undefined;
}

function ioLink(
  element: Record<string, unknown>,
  sourceFile: string,
  { symbol, device }: Pick<EngineeringTcListIoLinksInput, "symbol" | "device">,
  ownerA?: string,
  ownerB?: string,
): EngineeringIoLink | undefined {
  const varA = xmlSetting(element, "VarA");
  const varB = xmlSetting(element, "VarB");
  if (!varA || !varB) return undefined;
  ownerA = ownerName(element.OwnerA) ?? xmlSetting(element, "OwnerA") ?? ownerA;
  ownerB = ownerName(element.OwnerB) ?? xmlSetting(element, "OwnerB") ?? ownerB;

  const sides = [{ owner: ownerA, variable: varA }, { owner: ownerB, variable: varB }].map(({ owner, variable }) => {
    const namespace = /^(TIPC|TIID)(?:\^|$)/i;
    const segments = variable.split("^").concat(owner?.split("^") ?? []);
    const taskIo = segments.map(segment => /(?:^|\s)(Inputs|Outputs)$/i.exec(segment)?.[1]).find(Boolean);
    const kind = (namespace.exec(variable) ?? namespace.exec(owner ?? ""))?.[1]?.toUpperCase();
    return { owner, variable, taskIo, plc: kind === "TIPC" || (kind !== "TIID" && taskIo !== undefined), io: kind === "TIID" };
  });
  const plcSides = sides.filter(side => side.plc);
  const plc = plcSides.length === 1 ? plcSides[0] : undefined;
  const ioSides = sides.filter(side => side.io);
  const plcVariable = plc?.variable.split("^").at(-1);
  const matchesSymbol = plcSides.length === 0 && ioSides.length === 0
    ? matchesText(varA, symbol) || matchesText(varB, symbol)
    : matchesText(plcVariable, symbol) || matchesText(plc?.variable, symbol);
  if (!matchesSymbol) return undefined;

  const channels = ioSides.map(({ owner, variable }) =>
    /^TIID\^/i.test(variable) || !owner || owner === variable ? variable : `${owner}^${variable}`);
  if (!matchesText(undefined, device) && !channels.some(channel => matchesText(channel, device))) return undefined;

  const direction = plc?.taskIo?.toLowerCase();
  return {
    ownerA, ownerB, varA, varB,
    plcVariable,
    ioChannel: channels.length === 1 ? channels[0] : undefined,
    direction: direction === "inputs" ? "input" : direction === "outputs" ? "output" : "unknown",
    sourceFile,
  };
}

function* ioLinks(
  file: ProjectXmlFile,
  filters: Pick<EngineeringTcListIoLinksInput, "symbol" | "device">,
): Generator<{ link: EngineeringIoLink; element: Record<string, unknown> }> {
  function* visit(
    element: Record<string, unknown>,
    name: string,
    active: boolean,
    ownerA?: string,
    ownerB?: string,
  ): Generator<{ link: EngineeringIoLink; element: Record<string, unknown> }> {
    active ||= ["Mappings", "MappingInfo", "VarLinks"].includes(name);
    if (name === "OwnerA") ownerA = ownerName(element);
    if (name === "OwnerB") ownerB = ownerName(element);
    if (active && (name === "Link" || name === "VarLink")) {
      const link = ioLink(element, file.path, filters, ownerA, ownerB);
      if (link) yield { link, element };
    }
    const localA = ownerName(element.OwnerA) ?? xmlSetting(element, "OwnerA");
    const localB = ownerName(element.OwnerB) ?? xmlSetting(element, "OwnerB");
    for (const [childName] of childElementEntries(element)) {
      for (const child of xmlChildren(element, childName)) {
        yield* visit(child, childName, active, localA ?? ownerA,
          localB ?? (childName === "OwnerA" ? undefined : ownerB));
      }
    }
  }
  yield* visit(file.xml, "", false);
}

function isPlcObjectReference(path: string): boolean {
  return PLC_OBJECT_EXTENSIONS.has(extname(path).toLowerCase());
}

function collectAttributeReferences(
  value: unknown,
  basePath: string,
  predicate: (path: string) => boolean,
  references = new Set<string>(),
): Set<string> {
  if (Array.isArray(value)) {
    for (const entry of value) {
      collectAttributeReferences(entry, basePath, predicate, references);
    }
    return references;
  }

  if (!isRecord(value)) {
    return references;
  }

  for (const [key, entryValue] of Object.entries(value)) {
    if (key.startsWith("@") && typeof entryValue === "string") {
      const path = normalizeProjectPath(entryValue, basePath);
      if (predicate(entryValue) && existsSync(path)) {
        references.add(path);
      }
      continue;
    }

    collectAttributeReferences(entryValue, basePath, predicate, references);
  }

  return references;
}

function collectPlcObjectReferences(
  projectXml: unknown,
  projectPath: string,
  root: string,
): string[] {
  if (!isRecord(projectXml)) return [];
  return [...collectFileReferences({ path: projectPath, xml: projectXml }, projectPath, root, isPlcObjectReference, Infinity)]
    .sort((left, right) => left.localeCompare(right));
}

function isHmiArtifactReference(path: string): boolean {
  return HMI_ARTIFACT_EXTENSIONS.has(extname(path).toLowerCase());
}

function collectHmiArtifactReferences(
  projectXml: unknown,
  projectPath: string,
): string[] {
  return [
    ...collectAttributeReferences(
      projectXml,
      dirname(projectPath),
      isHmiArtifactReference,
    ),
  ].sort((left, right) => left.localeCompare(right));
}

function collectTextValues(value: unknown, texts: string[] = []): string[] {
  const scalar = scalarValue(value);
  if (scalar !== undefined) {
    const text = settingValueAsString(scalar);
    if (text.length > 0) {
      texts.push(text);
    }
    return texts;
  }

  if (Array.isArray(value)) {
    for (const entry of value) {
      collectTextValues(entry, texts);
    }
    return texts;
  }

  if (isRecord(value)) {
    for (const [key, entryValue] of Object.entries(value)) {
      if (key.startsWith("@")) {
        continue;
      }

      collectTextValues(entryValue, texts);
    }
  }

  return texts;
}

function findFirstElement(
  value: unknown,
  elementNames: readonly string[],
): Record<string, unknown> | undefined {
  if (Array.isArray(value)) {
    for (const entry of value) {
      const found = findFirstElement(entry, elementNames);
      if (found !== undefined) {
        return found;
      }
    }
    return undefined;
  }

  if (!isRecord(value)) {
    return undefined;
  }

  for (const [key, entryValue] of Object.entries(value)) {
    if (elementNames.includes(key) && isRecord(entryValue)) {
      return entryValue;
    }

    if (elementNames.includes(key) && Array.isArray(entryValue)) {
      const first = entryValue.find(isRecord);
      if (first !== undefined) {
        return first;
      }
    }

    const found = findFirstElement(entryValue, elementNames);
    if (found !== undefined) {
      return found;
    }
  }

  return undefined;
}

function findElementTexts(
  value: unknown,
  elementNames: readonly string[],
  texts: string[] = [],
): string[] {
  if (Array.isArray(value)) {
    for (const entry of value) {
      findElementTexts(entry, elementNames, texts);
    }
    return texts;
  }

  if (!isRecord(value)) {
    return texts;
  }

  for (const [key, entryValue] of Object.entries(value)) {
    if (elementNames.includes(key)) {
      texts.push(...collectTextValues(entryValue));
      continue;
    }

    if (!key.startsWith("@")) {
      findElementTexts(entryValue, elementNames, texts);
    }
  }

  return texts;
}

function findSectionTexts(
  value: unknown,
  elementNames: readonly string[],
  excludedObjectNames: readonly string[] = ["Method", "Action", "Property"],
  texts: string[] = [],
): string[] {
  if (Array.isArray(value)) {
    for (const entry of value) {
      findSectionTexts(entry, elementNames, excludedObjectNames, texts);
    }
    return texts;
  }

  if (!isRecord(value)) {
    return texts;
  }

  for (const [key, entryValue] of Object.entries(value)) {
    if (excludedObjectNames.includes(key)) {
      continue;
    }

    if (elementNames.includes(key)) {
      texts.push(...collectTextValues(entryValue));
      continue;
    }

    if (!key.startsWith("@")) {
      findSectionTexts(entryValue, elementNames, excludedObjectNames, texts);
    }
  }

  return texts;
}

function firstObjectElementName(parsed: unknown): string | undefined {
  if (!isRecord(parsed)) {
    return undefined;
  }

  const root = parsed.TcPlcObject;
  const source = isRecord(root) ? root : parsed;
  const preferred = ["POU", "GVL", "DUT", "Itf", "Interface", "Method", "Action", "Property"];

  for (const key of preferred) {
    if (key in source) {
      return key;
    }
  }

  return Object.keys(source).find((key) => !key.startsWith("@"));
}

function classifyPlcObject(
  path: string,
  objectElementName: string | undefined,
  objectElement: Record<string, unknown> | undefined,
  declaration = "",
): EngineeringPlcObjectKind {
  const extension = extname(path).toLowerCase();
  const settings = objectElement === undefined ? {} : collectSettings(objectElement);
  const objectType = stringSetting(settings, "SpecialFunc", "PouType", "Type");
  const rootElement = objectElementName?.toLowerCase() ?? "";
  const haystack = [extension, rootElement, objectType ?? "", declaration, path]
    .join(" ")
    .toLowerCase();

  if (rootElement === "method") {
    return "method";
  }

  if (rootElement === "action") {
    return "action";
  }

  if (rootElement === "property") {
    return "property";
  }

  if (/\bfunction_block\b/.test(haystack)) {
    return "functionBlock";
  }

  if (/\bprogram\b/.test(haystack)) {
    return "program";
  }

  if (/\bfunction\b/.test(haystack)) {
    return "function";
  }

  if (extension === ".tcgvl" || rootElement === "gvl") {
    return "gvl";
  }

  if (extension === ".tcdut" || rootElement === "dut") {
    return "dut";
  }

  if (rootElement === "itf" || rootElement === "interface") {
    return "interface";
  }

  return "unknown";
}

function plcObjectName(
  path: string,
  objectElement: Record<string, unknown> | undefined,
): string {
  if (objectElement !== undefined) {
    const settings = collectSettings(objectElement);
    const name = stringSetting(settings, "Name", "name");
    if (name !== undefined) {
      return name;
    }
  }

  return projectName(path);
}

function classifyHmiArtifact(path: string): EngineeringHmiArtifactKind {
  switch (extname(path).toLowerCase()) {
    case ".view":
      return "view";
    case ".control":
      return "control";
    case ".usercontrol":
      return "userControl";
    case ".content":
    case ".html":
      return "content";
    default:
      return "unknown";
  }
}

function artifactName(path: string): string {
  const extension = extname(path);
  return extension.length === 0 ? basename(path) : basename(path, extension);
}

function findNumericSetting(
  value: unknown,
  keys: readonly string[],
): number | undefined {
  if (Array.isArray(value)) {
    for (const entry of value) {
      const found = findNumericSetting(entry, keys);
      if (found !== undefined) {
        return found;
      }
    }
    return undefined;
  }

  if (!isRecord(value)) {
    return undefined;
  }

  const settings = collectSettings(value);
  for (const key of keys) {
    const value = settings[key];
    if (typeof value === "number" && Number.isInteger(value)) {
      return value;
    }

    if (typeof value === "string") {
      const parsed = Number(value.trim());
      if (Number.isInteger(parsed)) {
        return parsed;
      }
    }
  }

  for (const key of keys) {
    const scalar = firstChildScalar(value, key);
    if (scalar !== undefined) {
      const parsed = Number(scalar.trim());
      if (Number.isInteger(parsed)) {
        return parsed;
      }
    }
  }

  for (const [key, entryValue] of Object.entries(value)) {
    if (key.startsWith("@")) {
      continue;
    }

    const found = findNumericSetting(entryValue, keys);
    if (found !== undefined) {
      return found;
    }
  }

  return undefined;
}

interface PlcObjectElementEntry {
  readonly elementName: string;
  readonly element: Record<string, unknown>;
  readonly ownerName?: string | undefined;
}

function plcObjectSource(parsed: unknown): Record<string, unknown> | undefined {
  if (!isRecord(parsed)) {
    return undefined;
  }

  const root = parsed.TcPlcObject;
  return isRecord(root) ? root : parsed;
}

function collectEmbeddedPlcObjectElements(
  value: unknown,
  ownerName: string,
  entries: PlcObjectElementEntry[],
): void {
  if (Array.isArray(value)) {
    for (const entry of value) {
      collectEmbeddedPlcObjectElements(entry, ownerName, entries);
    }
    return;
  }

  if (!isRecord(value)) {
    return;
  }

  for (const [key, entryValue] of Object.entries(value)) {
    if (key.startsWith("@") || key === "#text") {
      continue;
    }

    if (["Method", "Action", "Property"].includes(key)) {
      for (const entry of asArray(entryValue)) {
        if (isRecord(entry)) {
          entries.push({
            elementName: key,
            element: entry,
            ownerName,
          });
        }
      }
      continue;
    }

    collectEmbeddedPlcObjectElements(entryValue, ownerName, entries);
  }
}

function collectPlcObjectElements(parsed: unknown): PlcObjectElementEntry[] {
  const source = plcObjectSource(parsed);
  if (source === undefined) {
    return [];
  }

  const entries: PlcObjectElementEntry[] = [];
  const topLevelNames = ["POU", "GVL", "DUT", "Itf", "Interface", "Method", "Action", "Property"];

  for (const elementName of topLevelNames) {
    const value = source[elementName];
    if (value === undefined) {
      continue;
    }

    for (const element of asArray(value)) {
      if (!isRecord(element)) {
        continue;
      }

      entries.push({ elementName, element });

      if (["POU", "Itf", "Interface"].includes(elementName)) {
        collectEmbeddedPlcObjectElements(
          element,
          plcObjectName("", element),
          entries,
        );
      }
    }
  }

  return entries;
}

function lineCount(text: string): number {
  if (text.trim().length === 0) {
    return 0;
  }

  return text.split(/\r?\n/).length;
}

function previewText(text: string): string {
  return text
    .split(/\r?\n/)
    .slice(0, CODE_PREVIEW_LINE_COUNT)
    .join("\n")
    .trim();
}

function findLibraryReferences(
  value: unknown,
  project: EngineeringProjectSummary,
  sourceFile: string,
  libraries = new Map<string, EngineeringPlcLibrarySummary>(),
): Map<string, EngineeringPlcLibrarySummary> {
  if (Array.isArray(value)) {
    for (const entry of value) {
      findLibraryReferences(entry, project, sourceFile, libraries);
    }
    return libraries;
  }

  if (!isRecord(value)) {
    return libraries;
  }

  for (const [key, entryValue] of Object.entries(value)) {
    if (!isRecord(entryValue) && !Array.isArray(entryValue)) {
      continue;
    }

    for (const entry of asArray(entryValue)) {
      if (!isRecord(entry)) {
        continue;
      }

      const settings = collectSettings(entry);
      const include = stringSetting(settings, "Include", "Name", "Library", "Placeholder");
      const normalizedKey = key.toLowerCase();

      if (
        include !== undefined &&
        (normalizedKey.includes("library") ||
          normalizedKey.includes("placeholder") ||
          normalizedKey === "reference" ||
          normalizedKey === "placeholderreference")
      ) {
        const version = stringSetting(settings, "Version", "DefaultResolution");
        const namespace = stringSetting(settings, "Namespace", "NamespaceName");
        const id = `${project.id}:library:${include.toLowerCase()}`;
        libraries.set(id, {
          id,
          sourceFileUri: tcFileUri(sourceFile),
          name: include,
          sourceFile,
          project,
          ...(version === undefined ? {} : { version }),
          ...(namespace === undefined ? {} : { namespace }),
        });
      }

      findLibraryReferences(entry, project, sourceFile, libraries);
    }
  }

  return libraries;
}

function matchesText(value: string | undefined, query: string | undefined): boolean {
  if (query === undefined || query.trim().length === 0) {
    return true;
  }

  return value?.toLowerCase().includes(query.trim().toLowerCase()) ?? false;
}

function parseSolutionReferences(file: string, solutionDirectory: string): SolutionProjectReference[] {
  const content = readFileSync(file, "utf8");
  const references: SolutionProjectReference[] = [];
  const projectLinePattern =
    /^Project\("\{[^}]+\}"\)\s*=\s*"([^"]+)",\s*"([^"]+)",\s*"\{[^}]+\}"/;

  for (const line of content.split(/\r?\n/)) {
    const match = projectLinePattern.exec(line.trim());
    if (match === null) {
      continue;
    }

    const [, name, relativePath] = match;
    if (name === undefined || relativePath === undefined) {
      continue;
    }

    const type = inferProjectType(relativePath);
    if (type === "unknown" || type === "solution") {
      continue;
    }

    const path = normalizeProjectPath(relativePath, solutionDirectory);
    if (isSameOrInsideDirectory(path, solutionDirectory)) references.push({ name, path });
  }

  return references;
}

function isEnabledConfiguredBackend(config: EngineeringConfig): boolean {
  return (
    config.enabled &&
    config.backend === "configuredProjectFiles" &&
    config.projectFiles.length > 0
  );
}

function isSemanticSourceFile(path: string): boolean {
  return isPlcObjectReference(path) || /\.tcitf$/i.test(path);
}

function isSemanticFileReference(path: string): boolean {
  return isSemanticSourceFile(path) || isXmlReference(path) || /\.plcproj$/i.test(path);
}

function savedSemanticBindings(
  files: readonly ProjectXmlFile[],
  projectIds: readonly string[],
  byPlcPath: ReadonlyMap<string, string>,
  projectRoot: string,
  root: string,
  indexedPlcTasks?: ReadonlyMap<string, string | null>,
  externalPlcOwners?: ReadonlyMap<string, string | null>,
): ProjectBinding[] {
  const bindings: ProjectBinding[] = [];
  const tasks: (NonNullable<ProjectBinding["task"]> & {
    oid: string | undefined;
    priority: number | undefined;
    plc: SavedPlcOwner;
  })[] = [];
  const aliases = new Map<string, Set<string>>();
  const addAlias = (name: string | undefined, path: string): void => {
    if (!name) return;
    const key = name.toLowerCase();
    const paths = aliases.get(key) ?? new Set<string>();
    paths.add(path);
    aliases.set(key, paths);
  };
  const scoped = (path: SavedPlcOwner): readonly string[] => {
    if (path === undefined) return projectIds;
    if (path === null) return [];
    const id = byPlcPath.get(path);
    return id ? [id] : [];
  };
  const fileOwner = (file: ProjectXmlFile): SavedPlcOwner => {
    if (/\.plcproj$/i.test(file.path)) return file.canonicalPath;
    const owner = externalPlcOwners?.get(file.canonicalPath);
    return owner === undefined ? indexedPlcTasks?.get(file.canonicalPath) : owner;
  };
  for (const path of byPlcPath.keys()) addAlias(projectName(path), path);

  for (const file of files) {
    let ordinal = 0;
    function visit(element: Record<string, unknown>, name: string, inheritedPlc?: SavedPlcOwner): void {
      const owner = savedPlcOwner(element, name, file.path, projectRoot, root);
      const plc = owner === undefined ? inheritedPlc : owner;
      if (name === "Project" && owner) {
        addAlias(projectName(owner), owner);
        addAlias(xmlSetting(element, "Name"), owner);
      }
      if (plc && name === "Instance") addAlias(xmlSetting(element, "Name"), plc);
      if (name === "Task") {
        const savedName = xmlSetting(element, "Name");
        const oid = taskId(xmlSetting(element, "OTCID", "Oid", "ObjectId", "Id"));
        const taskSite = semanticXmlSite(file, element);
        const task = { name: savedName && savedName !== "__FILENAME__" ? savedName : projectName(file.path),
          key: JSON.stringify([file.canonicalPath, ordinal++]), sourceFile: file.canonicalPath,
          ...(taskSite ? { site: taskSite } : {}), oid, plc, priority: numericSetting(element, "Priority", "Prio") };
        tasks.push(task);
        // PLC-owned PouCalls already bind in the owning PLC's scope. Keep the task for instance assignments.
        if (indexedPlcTasks?.has(file.canonicalPath)) return;
        for (const call of xmlDescendants(element)) {
          if (call.name !== "PouCall") continue;
          const spelling = xmlSetting(call.element, "Name");
          const site = semanticXmlSite(file, call.element);
          if (spelling) bindings.push({ kind: "task_entry", spelling, task, projectIds: scoped(plc),
            sourceFile: file.canonicalPath, ...(site ? { site } : {}) });
        }
        return;
      }
      for (const [childName] of childElementEntries(element)) {
        for (const child of xmlChildren(element, childName)) visit(child, childName, plc);
      }
    }
    visit(file.xml, "", fileOwner(file));
  }

  for (const file of files) {
    // Instance names alone identify PLC instances. Only saved program names
    // establish task-entry edges through a System Manager assignment.
    for (const assignment of taskAssignments(file, projectRoot, root, fileOwner(file))) {
      if (!assignment.programName) continue;
      const oid = taskId(assignment.instance.taskPouOid);
      const named = assignment.taskName?.toLowerCase();
      const byOid = oid === undefined ? [] : tasks.filter(task => task.oid === oid);
      const candidates = byOid.length ? byOid : tasks.filter(task =>
        (named !== undefined || assignment.priority !== undefined) &&
        (named === undefined || task.name.toLowerCase() === named) &&
        (assignment.priority === undefined || task.priority === assignment.priority));
      const task = candidates.length === 1 ? candidates[0] : undefined;
      const owner = assignment.plcOwner === undefined ? task?.plc : assignment.plcOwner;
      const compatible = task && (task.plc === undefined || assignment.plcOwner === undefined || task.plc === assignment.plcOwner);
      const site = semanticXmlSite(file, assignment.sourceElement);
      bindings.push({ kind: "task_entry", spelling: assignment.programName, ...(task ? { task } : {}),
        projectIds: compatible ? scoped(owner) : [], sourceFile: file.canonicalPath, ...(site ? { site } : {}) });
    }
    for (const { link, element } of ioLinks(file, {})) {
      const spelling = link.plcVariable;
      if (!spelling) continue;
      const plcEndpoint = [link.varA, link.ownerA, link.varB, link.ownerB].find(endpoint => /^TIPC\^/i.test(endpoint ?? ""));
      const segments = plcEndpoint?.split("^") ?? [];
      const qualifier = segments[1];
      const linkScopes = !qualifier || qualifier === spelling || /(?:^|\s)(?:Inputs|Outputs)$/i.test(qualifier)
        ? projectIds : [...(aliases.get(qualifier.toLowerCase()) ?? [])].flatMap(path => scoped(path));
      const site = semanticXmlSite(file, element);
      bindings.push({ kind: "io_mapping", spelling, projectIds: linkScopes, sourceFile: file.canonicalPath,
        ...(site ? { site } : {}) });
    }
  }
  return bindings;
}

export class EngineeringService {
  private readonly semanticCache = new SemanticIndexCache<Record<string, unknown>>(MAX_SEMANTIC_FILES);
  private readonly projectRoots = new WeakMap<EngineeringProjectSummary, string>();
  private readonly owningSolutions = new WeakMap<EngineeringProjectSummary, Set<string>>();

  constructor(readonly config: EngineeringConfig) {}

  listBackendCapabilities(): EngineeringBackendCapability[] {
    const configuredAvailable = isEnabledConfiguredBackend(this.config);
    const configuredReason = configuredAvailable
      ? undefined
      : this.config.enabled
        ? "Configure engineering.projectFiles to enable read-only project context."
        : "Engineering context is disabled by configuration.";

    return [
      {
        backend: "configuredProjectFiles",
        available: configuredAvailable,
        capabilities: capabilities(!configuredAvailable, configuredAvailable),
        ...(configuredReason === undefined ? {} : { reason: configuredReason }),
      },
      {
        backend: "automationInterface",
        available: false,
        capabilities: capabilities(false, false),
        reason: "Automation Interface support is planned but not implemented.",
      },
      {
        backend: "dte",
        available: false,
        capabilities: capabilities(false, false),
        reason: "Visual Studio DTE support is planned but not implemented.",
      },
      {
        backend: "tcXaeShell",
        available: false,
        capabilities: capabilities(false, false),
        reason: "TcXaeShell live-context support is planned but not implemented.",
      },
      {
        backend: "gasWebSocket",
        available: false,
        capabilities: capabilities(false, false),
        reason: "GAS/WebSocket support is experimental and not implemented.",
      },
    ];
  }

  listWorkbenches(): EngineeringListWorkbenchesResult {
    const projects = this.discoverProjects();
    const available = isEnabledConfiguredBackend(this.config);
    const workbenches = available
      ? [
          {
            id: WORKBENCH_ID,
            name: this.config.workbenchName ?? "Configured project files",
            backend: this.config.backend,
            available,
            capabilities: capabilities(false, true),
            projectCount: projects.length,
          },
        ]
      : [];

    return {
      backendCapabilities: this.listBackendCapabilities(),
      workbenches,
      count: workbenches.length,
    };
  }

  listProjects(
    input: EngineeringListProjectsInput = {},
  ): EngineeringListProjectsResult {
    const projects = this.discoverProjects().filter((project) => {
      if (
        input.workbenchId !== undefined &&
        project.workbenchId !== input.workbenchId
      ) {
        return false;
      }

      return input.type === undefined || project.type === input.type;
    });

    return {
      backendCapabilities: this.listBackendCapabilities(),
      projects,
      count: projects.length,
    };
  }

  projectState(
    input: EngineeringProjectStateInput = {},
  ): EngineeringProjectStateResult {
    const normalizedProject = input.project?.trim().toLowerCase();
    const projects = this.discoverProjects()
      .filter((project) => {
        if (normalizedProject === undefined || normalizedProject.length === 0) {
          return true;
        }

        return (
          project.id.toLowerCase() === normalizedProject ||
          project.name.toLowerCase() === normalizedProject ||
          project.path.toLowerCase() === normalizedProject
        );
      })
      .map((project) => ({
        project,
        backend: this.config.backend,
        capabilities: capabilities(false, true),
        activeConnection: {
          available: false,
          source: "none" as const,
          reason:
            "The configured project-file backend is read-only and has no live XAE connection.",
        },
      }));

    return {
      backendCapabilities: this.listBackendCapabilities(),
      projects,
      count: projects.length,
    };
  }

  treeRead(input: EngineeringTreeReadInput): EngineeringTreeReadResult {
    const item = this.findTreeItem(input.path, input.project);
    return {
      item: this.describeInternalTreeItem(item, this.buildTreeIndex(input.project)),
    };
  }

  treeSearch(input: EngineeringTreeSearchInput = {}): EngineeringTreeSearchResult {
    const index = this.buildTreeIndex(input.project);
    const limit = Math.min(
      Math.max(input.limit ?? DEFAULT_TREE_SEARCH_LIMIT, 1),
      MAX_TREE_SEARCH_LIMIT,
    );
    const query = input.query?.trim().toLowerCase();
    const name = input.name?.trim().toLowerCase();
    const comment = input.comment?.trim().toLowerCase();
    const matches: EngineeringTreeItemSummary[] = [];

    for (const item of index.items.values()) {
      if (input.type !== undefined && item.type !== input.type) {
        continue;
      }

      if (name !== undefined && !item.name.toLowerCase().includes(name)) {
        continue;
      }

      if (
        comment !== undefined &&
        !(item.comment?.toLowerCase().includes(comment) ?? false)
      ) {
        continue;
      }

      if (
        query !== undefined &&
        ![
          item.name,
          item.path,
          item.type,
          item.xmlElement,
          item.comment ?? "",
        ].some((value) => value.toLowerCase().includes(query))
      ) {
        continue;
      }

      matches.push(this.toTreeItemSummary(item));
      if (matches.length > limit) {
        break;
      }
    }

    return {
      items: matches.slice(0, limit),
      count: Math.min(matches.length, limit),
      truncated: matches.length > limit,
    };
  }

  treeDescribeItem(
    input: EngineeringTreeDescribeItemInput,
  ): EngineeringTreeDescribeItemResult {
    return this.treeRead(input);
  }

  ioListTopology(
    input: EngineeringIoListTopologyInput = {},
  ): EngineeringIoListTopologyResult {
    const index = this.buildTreeIndex(input.project);
    const devices = [...index.items.values()]
      .filter((item) => item.type === "device")
      .map((device) => this.toIoDeviceSummary(device, index));

    return {
      devices,
      count: devices.length,
    };
  }

  ioDescribeDevice(
    input: EngineeringIoDescribeDeviceInput,
  ): EngineeringIoDescribeDeviceResult {
    const index = this.buildTreeIndex(input.project);
    const device = this.findTopologyItem(index, input.device, "device");
    return {
      device: this.toIoDeviceSummary(device, index),
    };
  }

  ioDescribeTerminal(
    input: EngineeringIoDescribeTerminalInput,
  ): EngineeringIoDescribeTerminalResult {
    const index = this.buildTreeIndex(input.project);
    const terminal = this.findTopologyItem(index, input.terminal, "terminal");
    return {
      terminal: {
        ...this.describeInternalTreeItem(terminal, index),
        channels: this.descendantItems(terminal, index)
          .filter(item => item.xmlElement === "Channel" || item.xmlElement === "Pdo" || item.xmlElement === "Var")
          .map(item => ({
            ...this.describeInternalTreeItem(item, index),
            entries: item.childIds.flatMap(id => {
              const child = index.items.get(id);
              return child?.xmlElement === "Entry" ? [this.describeInternalTreeItem(child, index)] : [];
            }),
          })),
      },
    };
  }

  plcSemanticIndex(input: { readonly project?: string | undefined } = {}): SemanticIndex {
    const discovered = this.discoverProjects().sort((left, right) => compareText(left.path, right.path));
    const matches = new Set(this.filterProjects(input.project, undefined, discovered));
    const solutions = new Set(discovered.filter(project => matches.has(project) && project.type === "solution")
      .map(project => containedFile(project.path, this.projectRoot(project))).filter(path => path !== undefined));
    const selected = (project: EngineeringProjectSummary): boolean => matches.has(project) ||
      [...(this.owningSolutions.get(project) ?? [])].some(path => solutions.has(path));
    const plcProjects = discovered.filter(project => extname(project.path).toLowerCase() === ".plcproj");
    const systems = discovered.filter(project => project.type === "sysManager");
    const explicitPlcs = plcProjects.filter(selected);
    // Share containment checks within this traversal and revalidate on the next query.
    const checkedPaths = new Map<string, string | null>();
    const findContainedFile = (path: string, root: string): string | undefined => {
      const key = JSON.stringify([root, path]);
      const cached = checkedPaths.get(key);
      if (cached !== undefined) return cached ?? undefined;
      const canonicalPath = containedFile(path, root);
      checkedPaths.set(key, canonicalPath ?? null);
      return canonicalPath;
    };
    const files = new Map<string, CachedFile<Record<string, unknown>>>();
    const skipped = new Map<string, SkippedFile>();
    const loadFile = (canonicalPath: string, path: string): CachedFile<Record<string, unknown>> =>
      this.semanticCache.read(canonicalPath, isSemanticSourceFile(path), xml => {
        if (xml === "") return {};
        const text = xml.replace(/\r\n?/g, "\n");
        const parsed: unknown = semanticXmlParser.parse(text);
        if (!isRecord(parsed)) throw new Error("Expected an XML document");
        const lineStarts = [0];
        for (let offset = text.indexOf("\n"); offset !== -1; offset = text.indexOf("\n", offset + 1)) {
          lineStarts.push(offset + 1);
        }
        semanticXmlSources.set(parsed, { text, lineStarts });
        return parsed;
      });
    const read = (path: string, root: string): CachedFile<Record<string, unknown>> | undefined => {
      const canonicalPath = findContainedFile(path, root);
      if (!canonicalPath) {
        skipped.set(path, { sourceFile: path, reason: "read_error", detail: "Missing, unreadable or outside the project root" });
        return undefined;
      }
      const prior = files.get(canonicalPath);
      if (prior) return prior;
      if (files.size >= MAX_SEMANTIC_FILES) {
        skipped.set(path, { sourceFile: path, reason: "file_budget" });
        return undefined;
      }
      const file = loadFile(canonicalPath, path);
      files.set(canonicalPath, file);
      return file;
    };
    const walk = (start: string, root: string, externalPlcOwners?: Map<string, string | null>): Map<string, string> => {
      const system = externalPlcOwners !== undefined;
      const visited = new Map<string, string>();
      function visit(path: string, plcOwner?: SavedPlcOwner): void {
        const file = read(path, root);
        if (!file) return;
        const visitedPath = visited.get(file.canonicalPath);
        if (visitedPath !== undefined) {
          const previous = externalPlcOwners?.get(file.canonicalPath);
          if (visitedPath === start || plcOwner === undefined || previous === plcOwner || previous === null) return;
          // Revisit when more ownership evidence arrives. Conflicting explicit owners cannot bind a definite edge.
          if (previous !== undefined) plcOwner = null;
        } else {
          visited.set(file.canonicalPath, path);
        }
        if (plcOwner !== undefined) externalPlcOwners?.set(file.canonicalPath, plcOwner);
        if (!file.metadata || (system && /\.plcproj$/i.test(path))) return;
        const include = system ? isSemanticFileReference : (reference: string): boolean =>
          isSemanticSourceFile(reference) || /\.tctto$/i.test(reference);
        const refs = projectFileReferences({ path, xml: file.metadata }, start, root, include, true, findContainedFile, system);
        for (const { path: reference, plcOwner: localOwner } of refs) {
          visit(reference, localOwner === undefined ? plcOwner : localOwner);
          if (skipped.get(reference)?.reason === "file_budget") break;
        }
      }
      visit(start);
      return visited;
    };

    const scopes = new Map<string, SemanticProject<Record<string, unknown>>>();
    const scopeByPath = new Map<string, string>();
    const included = new Set<string>();
    const indexedPlcTasks = new Map<string, string | null>();
    const bindings: ProjectBinding[] = [];
    const addPlc = (path: string, root: string): string | undefined => {
      const canonical = containedFile(path, root);
      if (!canonical) {
        read(path, root);
        return undefined;
      }
      const previous = scopeByPath.get(canonical);
      if (previous) return previous;
      const configured = plcProjects.find(project => containedFile(project.path, this.projectRoot(project)) === canonical);
      const projectId = configured?.id ?? `configuredProjectFiles:${canonical.toLowerCase()}`;
      const scoped = walk(path, root);
      const projectFiles = [...scoped.keys()].sort(compareText).map(file => files.get(file)!);
      scopeByPath.set(canonical, projectId);
      scopes.set(projectId, { projectId, files: projectFiles });
      for (const file of projectFiles) included.add(file.canonicalPath);
      const metadata = projectFiles.flatMap(file => file.metadata && /\.(tctto|plcproj)$/i.test(file.canonicalPath)
        ? [{ path: scoped.get(file.canonicalPath)!, canonicalPath: file.canonicalPath, xml: file.metadata }] : []);
      for (const file of metadata) {
        if (!/\.tctto$/i.test(file.path)) continue;
        indexedPlcTasks.set(file.canonicalPath, indexedPlcTasks.has(file.canonicalPath) ? null : canonical);
      }
      bindings.push(...savedSemanticBindings(metadata, [projectId], scopeByPath, path, root));
      return projectId;
    };

    const fallbackPlcs = (project: EngineeringProjectSummary): Map<string, { path: string; root: string }> => {
      const linkedPlcs = new Map<string, { path: string; root: string }>();
      const systemSolutions = this.owningSolutions.get(project);
      for (const plc of plcProjects) {
        const sharedSolution = [...(this.owningSolutions.get(plc) ?? [])].some(path => systemSolutions?.has(path));
        if (!sharedSolution && relative(dirname(plc.path), dirname(project.path)) !== "") continue;
        const root = this.projectRoot(plc);
        const canonical = containedFile(plc.path, root);
        if (canonical) linkedPlcs.set(canonical, { path: plc.path, root });
      }
      return linkedPlcs;
    };

    const probePlcReferences = (project: EngineeringProjectSummary): Set<string> | undefined => {
      // Probe system XML without spending the selected PLC's semantic file budget.
      const root = this.projectRoot(project);
      const visited = new Set<string>();
      let plcs: Set<string> | undefined;
      let truncated = false;
      const visit = (path: string): void => {
        const canonicalPath = findContainedFile(path, root);
        if (!canonicalPath || visited.has(canonicalPath)) return;
        if (visited.size >= MAX_PROJECT_XML_FILES) {
          truncated = true;
          return;
        }
        visited.add(canonicalPath);
        const file = loadFile(canonicalPath, path);
        if (!file.metadata) return;
        const source = { path, xml: file.metadata };
        const references = projectFileReferences(source, project.path, root,
          reference => /\.plcproj$/i.test(reference), true, findContainedFile);
        for (const { path: plc } of references) {
          plcs ??= new Set();
          const canonical = findContainedFile(plc, root);
          if (canonical) plcs.add(canonical);
        }
        const configs = projectFileReferences(source, project.path, root, isXmlReference, false, findContainedFile);
        for (const { path: config } of configs) {
          visit(config);
          if (truncated) break;
        }
      };
      visit(project.path);
      // An incomplete probe cannot establish that the system has no explicit PLC owner.
      return plcs ?? (truncated ? new Set() : undefined);
    };

    for (const project of explicitPlcs) addPlc(project.path, this.projectRoot(project));
    const systemPlcs = new Map<EngineeringProjectSummary, Set<string> | undefined>();
    const claimedPlcs = new Set<string>();
    if (explicitPlcs.length && systems.some(project => !selected(project))) {
      for (const project of systems) {
        const references = probePlcReferences(project);
        systemPlcs.set(project, references);
        for (const path of references ?? []) claimedPlcs.add(path);
      }
    }
    const systemBindings: {
      metadata: ProjectXmlFile[];
      projectIds: string[];
      path: string;
      root: string;
      externalPlcOwners: Map<string, string | null>;
    }[] = [];
    for (const project of systems) {
      const isSelected = selected(project);
      const root = this.projectRoot(project);
      const references = systemPlcs.get(project);
      // Prefer explicit ownership over inferring a link from a shared directory or solution.
      const inferPlcs = () => [...fallbackPlcs(project)].filter(([path]) => isSelected || !claimedPlcs.has(path));
      if (!isSelected) {
        if (!explicitPlcs.length) continue;
        const candidates = references ?? inferPlcs().map(([path]) => path);
        if (![...candidates].some(path => scopeByPath.has(path))) continue;
      }
      const externalPlcOwners = new Map<string, string | null>();
      const systemFiles = walk(project.path, root, externalPlcOwners);
      const linkedPlcs = new Map([...systemFiles].filter(([path]) => /\.plcproj$/i.test(path))
        .map(([canonical, path]) => [canonical, { path, root }]));
      if (!linkedPlcs.size && (isSelected || references === undefined)) {
        for (const [path, plc] of inferPlcs()) linkedPlcs.set(path, plc);
      }
      const projectIds = [...linkedPlcs].flatMap(([canonical, plc]) => {
        const projectId = isSelected ? addPlc(plc.path, plc.root) : scopeByPath.get(canonical);
        return projectId ? [projectId] : [];
      });
      if (!isSelected && !projectIds.length) continue;
      const bindingScope = linkedPlcs.size === projectIds.length ? projectIds : [];
      const metadata: ProjectXmlFile[] = [];
      for (const [canonicalPath, path] of systemFiles) {
        if (!/\.(tsproj|xti|xml|xtp|tcio|tctto)$/i.test(path)) continue;
        included.add(canonicalPath);
        const xml = files.get(canonicalPath)?.metadata;
        if (xml) metadata.push({ path, canonicalPath, xml });
      }
      systemBindings.push({ metadata, projectIds: bindingScope, path: project.path, root, externalPlcOwners });
    }
    for (const { metadata, projectIds, path, root, externalPlcOwners } of systemBindings) {
      bindings.push(...savedSemanticBindings(metadata, projectIds, scopeByPath, path, root, indexedPlcTasks, externalPlcOwners));
    }

    for (const project of discovered.filter(project => selected(project) && /\.(tctto|sln)$/i.test(project.path))) {
      const file = read(project.path, this.projectRoot(project));
      if (!file) continue;
      const owned = included.has(file.canonicalPath);
      included.add(file.canonicalPath);
      if (!owned && /\.tctto$/i.test(project.path) && file.metadata) {
        bindings.push(...savedSemanticBindings([{ path: project.path, canonicalPath: file.canonicalPath,
          xml: file.metadata }], [...scopes.keys()], scopeByPath, project.path, this.projectRoot(project)));
      }
    }
    for (const project of [...explicitPlcs, ...systems.filter(selected)]) {
      for (const solution of this.owningSolutions.get(project) ?? []) {
        const file = read(solution, dirname(solution));
        if (file) included.add(file.canonicalPath);
      }
    }
    return this.semanticCache.build([...scopes.values()], [...included].map(path => files.get(path)!),
      [...new Map(bindings.map(binding => [JSON.stringify(binding), binding])).values()], [...skipped.values()]);
  }

  plcFindReferences(input: PlcFindReferencesInput): PlcFindReferencesResult {
    return findReferences(this.plcSemanticIndex(input), input);
  }

  plcGetCallHierarchy(input: PlcGetCallHierarchyInput): PlcGetCallHierarchyResult {
    return getCallHierarchy(this.plcSemanticIndex(input), input);
  }

  plcListTasks(input: EngineeringPlcListTasksInput = {}): EngineeringPlcListTasksResult {
    const projects = this.staticProjects(input.project, ["sysManager", "plc"]);
    const visited = new Set<string>();
    const tasks: EngineeringPlcTaskSummary[] = [];
    const budget = { remaining: MAX_PROJECT_XML_FILES, truncated: false };
    let truncated = false;
    for (const project of projects) {
      const root = this.projectRoot(project);
      const canonicalProject = containedFile(project.path, root);
      if (canonicalProject === undefined || visited.has(canonicalProject)) continue;

      const plcOwners = new Map<string, Set<string>>();
      const files = [...walkProjectXml(
        project.path, root, path => isXmlReference(path) || /\.plcproj$/i.test(path), budget,
        (source, path, canonicalPath) => {
          if (!/\.plcproj$/i.test(source.path) || !/\.tctto$/i.test(path)) return;
          const owners = plcOwners.get(canonicalPath) ?? new Set<string>();
          owners.add(source.canonicalPath);
          plcOwners.set(canonicalPath, owners);
        },
      )];

      const definitions: TaskDefinition[] = [];
      for (const file of files) {
        visited.add(file.canonicalPath);
        const owners = plcOwners.get(file.canonicalPath);
        const owner = owners?.size === 1 ? owners.values().next().value : undefined;
        for (const { name, element } of xmlDescendants(file.xml)) {
          if (name !== "Task") continue;
          const task = savedTask(element, file, project, owner);
          if (task) definitions.push(task);
        }
      }
      for (const file of files) {
        associateTaskInstances(definitions, taskAssignments(file, project.path, root));
      }
      const merged = mergeTaskDefinitions(definitions);
      const remaining = MAX_TASKS - tasks.length;
      tasks.push(...merged.slice(0, remaining));
      if (merged.length > remaining) {
        truncated = true;
        break;
      }
      if (budget.truncated) break;
    }
    return {
      tasks,
      count: tasks.length,
      truncated: truncated || budget.truncated || tasks.some(task => task.pouCallsTruncated || task.instancesTruncated),
      provenance: SAVED_PROJECT_PROVENANCE,
    };
  }

  tcListIoLinks(input: EngineeringTcListIoLinksInput = {}): EngineeringTcListIoLinksResult {
    const limit = Math.min(Math.max(input.limit ?? 100, 1), 200);
    const links: EngineeringIoLink[] = [];
    const visited = new Set<string>();
    const budget = { remaining: MAX_PROJECT_XML_FILES, truncated: false };
    let total = 0;
    for (const project of this.staticProjects(input.project, ["sysManager"])) {
      const root = this.projectRoot(project);
      for (const file of walkProjectXml(project.path, root, path => /\.xti$/i.test(path), budget)) {
        if (visited.has(file.canonicalPath)) continue;
        visited.add(file.canonicalPath);
        for (const { link } of ioLinks(file, input)) {
          if (input.direction && input.direction !== "all" && input.direction !== link.direction) continue;
          total++;
          if (links.length < limit) links.push(link);
        }
      }
      if (budget.truncated) break;
    }
    return { links, total, limit, truncated: budget.truncated || total > links.length, provenance: SAVED_PROJECT_PROVENANCE };
  }

  plcListPous(
    input: EngineeringPlcListPousInput = {},
  ): EngineeringPlcListPousResult {
    const pous = this.buildPlcObjects(input.project)
      .filter((pou) => input.kind === undefined || pou.kind === input.kind)
      .map((pou) => this.toPlcPouSummary(pou));

    return {
      pous,
      count: pous.length,
    };
  }

  plcReadPou(input: EngineeringPlcReadPouInput): EngineeringPlcReadPouResult {
    return {
      pou: this.findPlcObject(input.pou, input.project),
    };
  }

  plcSearchCode(
    input: EngineeringPlcSearchCodeInput,
  ): EngineeringPlcSearchCodeResult {
    const query = input.query.trim().toLowerCase();
    const limit = Math.min(
      Math.max(input.limit ?? DEFAULT_CODE_SEARCH_LIMIT, 1),
      MAX_CODE_SEARCH_LIMIT,
    );
    const matches: EngineeringPlcCodeSearchMatch[] = [];

    for (const pou of this.buildPlcObjects(input.project)) {
      if (input.kind !== undefined && pou.kind !== input.kind) {
        continue;
      }

      const sections = [
        ["declaration", pou.declaration] as const,
        ["implementation", pou.implementation] as const,
      ];

      for (const [section, text] of sections) {
        const lines = text.split(/\r?\n/);
        for (const [index, line] of lines.entries()) {
          if (!line.toLowerCase().includes(query)) {
            continue;
          }

          matches.push({
            pou: this.toPlcPouSummary(pou),
            section,
            line: index + 1,
            snippet: line.trim(),
          });

          if (matches.length > limit) {
            return {
              matches: matches.slice(0, limit),
              count: limit,
              truncated: true,
            };
          }
        }
      }
    }

    return {
      matches,
      count: matches.length,
      truncated: false,
    };
  }

  plcDescribePou(
    input: EngineeringPlcDescribePouInput,
  ): EngineeringPlcDescribePouResult {
    const pou = this.findPlcObject(input.pou, input.project);
    return {
      pou: this.toPlcPouSummary(pou),
      declarationLineCount: lineCount(pou.declaration),
      implementationLineCount: lineCount(pou.implementation),
      declarationPreview: previewText(pou.declaration),
      implementationPreview: previewText(pou.implementation),
    };
  }

  plcListLibraries(
    input: EngineeringPlcListLibrariesInput = {},
  ): EngineeringPlcListLibrariesResult {
    const libraries = this.buildPlcLibraries(input.project);
    return {
      libraries,
      count: libraries.length,
    };
  }

  plcDescribeLibrary(
    input: EngineeringPlcDescribeLibraryInput,
  ): EngineeringPlcDescribeLibraryResult {
    const normalizedLibrary = input.library.trim().toLowerCase();
    const library = this.buildPlcLibraries(input.project).find(
      (entry) =>
        entry.id.toLowerCase() === normalizedLibrary ||
        entry.name.toLowerCase() === normalizedLibrary,
    );

    if (library === undefined) {
      throw new Error(`PLC library "${input.library}" was not found.`);
    }

    return { library };
  }

  hmiState(input: EngineeringHmiStateInput = {}): EngineeringHmiStateResult {
    const projects = this.buildHmiProjectSummaries(input.project);
    return {
      backendCapabilities: this.listBackendCapabilities(),
      projects,
      count: projects.length,
      activeConnection: {
        available: false,
        source: "none",
        reason:
          "The configured project-file backend is read-only and has no live HMI server or XAE connection.",
      },
    };
  }

  hmiListProjects(
    input: EngineeringHmiListProjectsInput = {},
  ): EngineeringHmiListProjectsResult {
    const projects = this.buildHmiProjectSummaries(input.project);
    return {
      projects,
      count: projects.length,
    };
  }

  hmiPreviewInfo(
    input: EngineeringHmiPreviewInfoInput = {},
  ): EngineeringHmiPreviewInfoResult {
    const project = this.buildHmiProjectSummaries(input.project)[0];
    if (project === undefined) {
      return {
        available: false,
        reason: "No configured HMI project was found.",
      };
    }

    return {
      available: false,
      project: project.project,
      ...(project.routerPort === undefined ? {} : { routerPort: project.routerPort }),
      ...(project.serverPort === undefined ? {} : { serverPort: project.serverPort }),
      reason:
        project.previewReason ??
        "No live HMI server information is available from the configured project-file backend.",
    };
  }

  hmiListControls(
    input: EngineeringHmiListControlsInput = {},
  ): EngineeringHmiListControlsResult {
    const limit = Math.min(
      Math.max(input.limit ?? DEFAULT_HMI_ARTIFACT_LIMIT, 1),
      MAX_HMI_ARTIFACT_LIMIT,
    );
    const artifacts = this.buildHmiArtifacts(input.project).filter(
      (artifact) => input.kind === undefined || artifact.kind === input.kind,
    );
    const controls = artifacts.slice(0, limit);

    return {
      controls,
      count: controls.length,
      truncated: artifacts.length > limit,
      available: controls.length > 0,
      ...(controls.length > 0
        ? {}
        : {
            reason:
              "No HMI view/control/content artifact references were found in configured HMI project files.",
          }),
    };
  }

  tcBuildProject(input: EngineeringBuildInput = {}): EngineeringBuildResult {
    return this.createUnavailableBuildResult(input, "twinCatProject");
  }

  plcBuildProject(input: EngineeringBuildInput = {}): EngineeringBuildResult {
    return this.createUnavailableBuildResult(input, "plcProject");
  }

  tcBuildAndGetErrors(
    input: EngineeringBuildAndGetErrorsInput = {},
  ): EngineeringBuildAndGetErrorsResult {
    const build = this.tcBuildProject(input);
    const issueList = this.tcErrorList({
      project: input.project,
      limit: input.limit,
      severity: ["error", "warning"],
    });

    return {
      build,
      errors: issueList.errors,
      warnings: issueList.warnings,
      count: issueList.count,
      truncated: issueList.truncated,
    };
  }

  tcErrorList(input: EngineeringErrorListInput = {}): EngineeringErrorListResult {
    const limit = Math.min(
      Math.max(input.limit ?? DEFAULT_ENGINEERING_ISSUE_LIMIT, 1),
      MAX_ENGINEERING_ISSUE_LIMIT,
    );
    const severities =
      input.severity === undefined
        ? new Set<EngineeringIssueSeverity>(["error", "warning", "info"])
        : new Set(
            Array.isArray(input.severity) ? input.severity : [input.severity],
          );
    const issues = this.collectEngineeringIssues(input.project).filter((issue) =>
      severities.has(issue.severity),
    );
    const limitedIssues = issues.slice(0, limit);

    return {
      available: false,
      backend: this.config.backend,
      errors: limitedIssues.filter((issue) => issue.severity === "error"),
      warnings: limitedIssues.filter((issue) => issue.severity === "warning"),
      issues: limitedIssues,
      count: limitedIssues.length,
      truncated: issues.length > limit,
      reason: CONFIGURED_BACKEND_BUILD_UNAVAILABLE_REASON,
    };
  }

  tcErrorContext(
    input: EngineeringErrorContextInput,
  ): EngineeringErrorContextResult {
    const issue =
      input.error === undefined
        ? undefined
        : this.collectEngineeringIssues(input.project).find(
            (entry) =>
              entry.id.toLowerCase() === input.error?.trim().toLowerCase() ||
              entry.uri.toLowerCase() === input.error?.trim().toLowerCase(),
          );
    const file = input.file ?? issue?.file;
    const line = input.line ?? issue?.line;

    if (file === undefined || line === undefined) {
      return {
        available: false,
        backend: this.config.backend,
        ...(issue === undefined ? {} : { issue }),
        reason:
          "No engineering error source location is available for the configured project-file backend.",
      };
    }

    const resolvedFile = this.resolveProjectFile(file, input.project);
    if (resolvedFile === undefined || !existsSync(resolvedFile)) {
      return {
        available: false,
        backend: this.config.backend,
        ...(issue === undefined ? {} : { issue }),
        file,
        line,
        reason:
          "The requested error context file is not part of a configured engineering project.",
      };
    }

    const lines = readFileSync(resolvedFile, "utf8").split(/\r?\n/);
    if (!Number.isInteger(line) || line < 1 || line > lines.length) {
      return { available: false, backend: this.config.backend, file: resolvedFile, line,
        provenance: { source: "configuredProjectFile", editorState: "unknown" },
        reason: "The requested line is outside the file snapshot; source coordinates were not changed." };
    }
    const contextLines = Math.min(
      Math.max(input.contextLines ?? DEFAULT_ENGINEERING_CONTEXT_LINES, 0),
      MAX_ENGINEERING_CONTEXT_LINES,
    );
    const targetLine = line;
    const startLine = Math.max(targetLine - contextLines, 1);
    const endLine = Math.min(targetLine + contextLines, lines.length);
    const text = lines.slice(startLine - 1, endLine).join("\n");

    return {
      available: true,
      backend: this.config.backend,
      provenance: { source: "configuredProjectFile", editorState: "unknown" },
      ...(issue === undefined ? {} : { issue }),
      file: resolvedFile,
      line: targetLine,
      context: {
        startLine,
        endLine,
        text,
      },
    };
  }

  tcOutputRead(
    input: EngineeringOutputReadInput = {},
  ): EngineeringOutputReadResult {
    const channel = input.channel ?? "build";
    const limitBytes = Math.min(
      Math.max(input.limitBytes ?? DEFAULT_ENGINEERING_OUTPUT_LIMIT_BYTES, 1),
      MAX_ENGINEERING_OUTPUT_LIMIT_BYTES,
    );
    const text = "";

    return {
      available: false,
      backend: this.config.backend,
      channel,
      text,
      bytesRead: Math.min(Buffer.byteLength(text, "utf8"), limitBytes),
      truncated: false,
      reason: CONFIGURED_BACKEND_BUILD_UNAVAILABLE_REASON,
    };
  }

  tcResourceRead(
    input: EngineeringResourceReadInput,
  ): EngineeringResourceReadResult {
    const parsed = parseEngineeringResourceUri(input.uri.trim());
    const limit = Math.min(
      Math.max(input.limitBytes ?? DEFAULT_RESOURCE_LIMIT_BYTES, 1),
      MAX_RESOURCE_LIMIT_BYTES,
    );

    switch (parsed.scheme) {
      case "plcc":
        return this.readPlcResource(input.uri, parsed, limit);
      case "plcpp":
        return {
          uri: input.uri,
          scheme: parsed.scheme,
          kind: parsed.kind,
          available: false,
          truncated: false,
          reason:
            "PLC++ resource URIs are reserved, but no PLC++ engineering backend is implemented yet.",
        };
      case "err":
        return this.readErrorResource(input.uri, parsed, input.contextLines);
      case "io":
        return this.readIoResource(input.uri, parsed);
      case "tcfile":
        return this.readFileResource(input.uri, parsed, limit);
      case "tcfolder":
        return this.readFolderResource(input.uri, parsed);
    }
  }

  private readPlcResource(
    uri: string,
    parsed: ReturnType<typeof parseEngineeringResourceUri>,
    limit: number,
  ): EngineeringResourceReadResult {
    const pouName = parsed.params.get("name");
    if (pouName === null || pouName.trim().length === 0) {
      throw new Error(`PLC code resource URI "${uri}" does not include a name.`);
    }

    const project = parsed.params.get("project") ?? undefined;
    const pou = this.findPlcObject(pouName, project);
    const limited = limitBytes(pou.rawText, limit);

    return {
      uri,
      scheme: "plcc",
      kind: "plcObject",
      available: true,
      contentType: "text/x-iecst",
      text: limited.text,
      data: {
        pou: this.toPlcPouSummary(pou),
        declarationLineCount: lineCount(pou.declaration),
        implementationLineCount: lineCount(pou.implementation),
      },
      bytesRead: limited.bytesRead,
      truncated: limited.truncated,
    };
  }

  private readErrorResource(
    uri: string,
    parsed: ReturnType<typeof parseEngineeringResourceUri>,
    contextLines?: number,
  ): EngineeringResourceReadResult {
    const id = parsed.params.get("id");
    const issue = this.collectEngineeringIssues().find(
      (entry) => entry.uri === uri || (id !== null && entry.id === id),
    );

    if (issue === undefined) {
      return {
        uri,
        scheme: "err",
        kind: "engineeringIssue",
        available: false,
        truncated: false,
        reason:
          "The requested engineering issue is not available from the active backend.",
      };
    }

    const context =
      issue.file === undefined || issue.line === undefined
        ? undefined
        : this.tcErrorContext({
            error: issue.uri,
            contextLines,
          });

    return {
      uri,
      scheme: "err",
      kind: "engineeringIssue",
      available: true,
      contentType: "application/json",
      data: {
        issue,
        context: context?.context,
      },
      truncated: false,
    };
  }

  private readIoResource(
    uri: string,
    parsed: ReturnType<typeof parseEngineeringResourceUri>,
  ): EngineeringResourceReadResult {
    const path = parsed.params.get("path");
    if (path === null || path.trim().length === 0) {
      throw new Error(`I/O resource URI "${uri}" does not include a path.`);
    }

    const project = parsed.params.get("project") ?? undefined;
    const item = this.treeRead({ path, project }).item;

    return {
      uri,
      scheme: "io",
      kind: "ioItem",
      available: true,
      contentType: "application/json",
      data: { item },
      truncated: false,
    };
  }

  private readFileResource(
    uri: string,
    parsed: ReturnType<typeof parseEngineeringResourceUri>,
    limit: number,
  ): EngineeringResourceReadResult {
    const file = parsed.params.get("path");
    if (file === null || file.trim().length === 0) {
      throw new Error(`File resource URI "${uri}" does not include a path.`);
    }

    const project = parsed.params.get("project") ?? undefined;
    const resolvedFile = this.resolveProjectFile(file, project);
    if (resolvedFile === undefined || !existsSync(resolvedFile)) {
      return {
        uri,
        scheme: "tcfile",
        kind: "file",
        available: false,
        truncated: false,
        reason:
          "The requested file resource is not part of a configured engineering project.",
      };
    }

    const limited = limitBytes(readFileSync(resolvedFile, "utf8"), limit);
    return {
      uri,
      scheme: "tcfile",
      kind: "file",
      available: true,
      contentType: "text/plain",
      text: limited.text,
      data: { path: resolvedFile },
      bytesRead: limited.bytesRead,
      truncated: limited.truncated,
    };
  }

  private readFolderResource(
    uri: string,
    parsed: ReturnType<typeof parseEngineeringResourceUri>,
  ): EngineeringResourceReadResult {
    const folder = parsed.params.get("path");
    if (folder === null || folder.trim().length === 0) {
      throw new Error(`Folder resource URI "${uri}" does not include a path.`);
    }

    const project = parsed.params.get("project") ?? undefined;
    const resolvedFolder = this.resolveProjectFolder(folder, project);
    if (resolvedFolder === undefined || !existsSync(resolvedFolder)) {
      return {
        uri,
        scheme: "tcfolder",
        kind: "folder",
        available: false,
        truncated: false,
        reason:
          "The requested folder resource is not part of a configured engineering project.",
      };
    }

    const entries = readdirSync(resolvedFolder)
      .sort((left, right) => left.localeCompare(right))
      .slice(0, MAX_FOLDER_RESOURCE_ENTRIES)
      .map((entry) => {
        const path = join(resolvedFolder, entry);
        const stats = statSync(path);
        return {
          name: entry,
          path,
          type: stats.isDirectory() ? "folder" : "file",
          size: stats.isDirectory() ? undefined : stats.size,
          resourceUri: stats.isDirectory() ? tcFolderUri(path) : tcFileUri(path),
        };
      });

    return {
      uri,
      scheme: "tcfolder",
      kind: "folder",
      available: true,
      contentType: "application/json",
      data: {
        path: resolvedFolder,
        entries,
        count: entries.length,
      },
      truncated: entries.length >= MAX_FOLDER_RESOURCE_ENTRIES,
    };
  }

  private createUnavailableBuildResult(
    input: EngineeringBuildInput,
    scope: EngineeringBuildScope,
  ): EngineeringBuildResult {
    const startedAt = new Date().toISOString();
    const project = this.findBuildProject(input.project, scope);
    const completedAt = new Date().toISOString();
    const outputText =
      `${scope} build is unavailable for backend "${this.config.backend}". ` +
      "No Activate Configuration, Download, Login, Run, or Stop action was performed.";

    return {
      scope,
      status: "unavailable",
      available: false,
      backend: this.config.backend,
      ...(project === undefined ? {} : { project }),
      ...(input.target === undefined ? {} : { target: input.target }),
      startedAt,
      completedAt,
      durationMs: Math.max(
        new Date(completedAt).getTime() - new Date(startedAt).getTime(),
        0,
      ),
      safetyBoundary: BUILD_SAFETY_BOUNDARY,
      reason: CONFIGURED_BACKEND_BUILD_UNAVAILABLE_REASON,
      errors: [],
      warnings: [],
      output: {
        channel: "build",
        text: outputText,
        truncated: false,
      },
    };
  }

  private findBuildProject(
    projectFilter: string | undefined,
    scope: EngineeringBuildScope,
  ): EngineeringProjectSummary | undefined {
    const preferredType = scope === "plcProject" ? "plc" : undefined;
    return this.filterProjects(projectFilter, preferredType)[0];
  }

  private collectEngineeringIssues(
    projectFilter?: string,
  ): EngineeringIssue[] {
    void this.filterProjects(projectFilter);
    return [];
  }

  private resolveProjectFile(
    file: string,
    projectFilter?: string,
  ): string | undefined {
    const projects = this.filterProjects(projectFilter);
    for (const project of projects) {
      const projectDirectory = dirname(project.path);
      const resolved = normalizeProjectPath(file, projectDirectory);

      if (
        normalize(resolved) === normalize(project.path) ||
        isSameOrInsideDirectory(resolved, projectDirectory)
      ) {
        return resolved;
      }
    }

    return undefined;
  }

  private resolveProjectFolder(
    folder: string,
    projectFilter?: string,
  ): string | undefined {
    const projects = this.filterProjects(projectFilter);
    for (const project of projects) {
      const projectDirectory = dirname(project.path);
      const resolved = normalizeProjectPath(folder, projectDirectory);

      if (isSameOrInsideDirectory(resolved, projectDirectory)) {
        return resolved;
      }
    }

    return undefined;
  }

  private discoverProjects(): EngineeringProjectSummary[] {
    if (!isEnabledConfiguredBackend(this.config)) {
      return [];
    }

    const projects = new Map<string, EngineeringProjectSummary>();

    const addProject = (
      file: EngineeringProjectFileConfig | SolutionProjectReference,
      source: EngineeringBackendSource,
      root?: string,
      solutionFile?: string,
    ): void => {
      const path = normalizeProjectPath(file.path);
      const type =
        "type" in file && file.type !== undefined
          ? file.type
          : inferProjectType(path);
      const name =
        "name" in file && file.name !== undefined ? file.name : projectName(path);
      const id = `${source}:${path.toLowerCase()}`;

      let project = projects.get(id);
      if (!project) {
        project = {
          id,
          name,
          path,
          type,
          exists: existsSync(path),
          source,
          workbenchId: WORKBENCH_ID,
          resourceUri: tcFileUri(path),
          folderUri: tcFolderUri(dirname(path)),
        };
        projects.set(id, project);
        this.projectRoots.set(project, root ?? dirname(path));
      }
      if (solutionFile !== undefined) {
        const owners = this.owningSolutions.get(project) ?? new Set<string>();
        owners.add(solutionFile);
        this.owningSolutions.set(project, owners);
      }
    };

    for (const file of this.config.projectFiles) {
      addProject(file, "configuredProjectFiles");

      const normalizedPath = normalizeProjectPath(file.path);
      if ((file.type ?? inferProjectType(normalizedPath)) === "solution") {
        const root = dirname(normalizedPath);
        const solutionFile = containedFile(normalizedPath, root);
        if (solutionFile === undefined) continue;
        for (const reference of parseSolutionReferences(solutionFile, root)) {
          if (!existsSync(reference.path) || containedFile(reference.path, root)) {
            addProject(reference, "solutionReference", root, solutionFile);
          }
        }
      }
    }

    return [...projects.values()].sort((left, right) => left.name.localeCompare(right.name));
  }

  private staticProjects(
    selector: string | undefined,
    types: EngineeringProjectTypeConfig[],
  ): EngineeringProjectSummary[] {
    const projects = this.discoverProjects();
    const selections = this.filterProjects(selector, undefined, projects);
    const solutions = selector?.trim() ? selections.filter(project => project.type === "solution") : [];
    const selectedProjects = new Set(solutions.length ? [] : selections);
    for (const solution of solutions) {
      const root = dirname(solution.path);
      const solutionFile = containedFile(solution.path, root);
      if (solutionFile === undefined) continue;
      for (const project of projects) {
        if (!this.owningSolutions.get(project)?.has(solutionFile) || selectedProjects.has(project)) continue;
        selectedProjects.add(project);
        this.projectRoots.set(project, root);
      }
    }
    return [...selectedProjects].filter(project => types.includes(project.type))
      .sort((left, right) => Number(left.type === "plc") - Number(right.type === "plc"));
  }

  private projectRoot(project: EngineeringProjectSummary): string {
    return this.projectRoots.get(project) ?? dirname(project.path);
  }

  private buildTreeIndex(projectFilter?: string): TreeIndex {
    const projects = this.filterProjects(projectFilter, "sysManager");
    const items = new Map<string, InternalTreeItem>();
    const byPath = new Map<string, InternalTreeItem>();

    for (const project of projects) {
      if (!project.exists) {
        continue;
      }

      this.addXmlFileTree(project.path, project, undefined, items, byPath);
    }

    return { items, byPath };
  }

  private filterProjects(
    projectFilter: string | undefined,
    preferredType?: EngineeringProjectTypeConfig,
    projects = this.discoverProjects(),
  ): EngineeringProjectSummary[] {
    const normalizedProject = projectFilter?.trim().toLowerCase();
    return projects.filter((project) => {
      if (
        preferredType !== undefined &&
        project.type !== preferredType &&
        normalizedProject === undefined
      ) {
        return false;
      }

      if (normalizedProject === undefined || normalizedProject.length === 0) {
        return true;
      }

      return (
        project.id.toLowerCase() === normalizedProject ||
        project.name.toLowerCase() === normalizedProject ||
        project.path.toLowerCase() === normalizedProject
      );
    });
  }

  private addXmlFileTree(
    filePath: string,
    project: EngineeringProjectSummary,
    parentPath: string | undefined,
    items: Map<string, InternalTreeItem>,
    byPath: Map<string, InternalTreeItem>,
    visited = new Set<string>(),
  ): void {
    const file = readProjectXml(filePath, this.projectRoot(project), visited);
    if (!file) return;
    const fileRoot = `${parentPath ?? `/${project.name}`}/${basename(file.path)}`;
    this.collectXmlTreeItems(file.xml, fileRoot, file.path, project, items, byPath, visited);
    this.addXmlReferences(file, fileRoot, project, items, byPath, visited);
  }

  private addXmlReferences(
    file: ProjectXmlFile,
    parentPath: string,
    project: EngineeringProjectSummary,
    items: Map<string, InternalTreeItem>,
    byPath: Map<string, InternalTreeItem>,
    visited: Set<string>,
  ): void {
    for (const reference of collectFileReferences(file, project.path, this.projectRoot(project))) {
      this.addXmlFileTree(reference, project, parentPath, items, byPath, visited);
    }
  }

  private collectXmlTreeItems(
    elementContainer: Record<string, unknown>,
    parentPath: string,
    sourceFile: string,
    project: EngineeringProjectSummary,
    items: Map<string, InternalTreeItem>,
    byPath: Map<string, InternalTreeItem>,
    visited: Set<string>,
    parentId?: string,
  ): void {
    for (const [elementName, value] of childElementEntries(elementContainer)) {
      for (const [index, stub] of asArray(value).entries()) {
        if (!isRecord(stub)) {
          continue;
        }

        let element = stub;
        let itemSource = sourceFile;
        let externalFile: ProjectXmlFile | undefined;
        const reference = xmlSetting(stub, "File");
        if ((elementName === "Device" || elementName === "Box") && reference && /\.xti$/i.test(reference)) {
          const root = this.projectRoot(project);
          const path = referencePath(reference, sourceFile, project.path, root, elementName);
          if (path === undefined) continue;
          externalFile = readProjectXml(path, root, visited);
          if (externalFile === undefined) continue;
          const { xml } = externalFile;
          const container = isRecord(xml.TcSmItem) ? xml.TcSmItem : xml;
          const item = container[elementName];
          if (!isRecord(item)) continue;
          element = { ...stub, ...item };
          if (isRecord(stub.EtherCAT) && isRecord(item.EtherCAT)) {
            element.EtherCAT = { ...item.EtherCAT, ...stub.EtherCAT };
          }
          itemSource = path;
        }

        const settings = collectSettings(element);
        const savedName = xmlSetting(element, "Name", "name");
        const name = externalFile && (savedName === undefined || savedName === "__FILENAME__")
          ? projectName(itemSource)
          : displayName(elementName, element, index);
        if (externalFile) settings.Name = name;
        const path = `${parentPath}/${pathSegment(elementName, name, index)}`;
        const id = `${itemSource}:${path}`;
        const item: InternalTreeItem = {
          id,
          path,
          name,
          type: classifyTreeItem(elementName, name, settings, element),
          xmlElement: elementName,
          sourceFile: itemSource,
          project,
          settings,
          childIds: [],
          ...(parentId === undefined ? {} : { parentId }),
          ...(commentText(element, settings) === undefined
            ? {}
            : { comment: commentText(element, settings) }),
        };

        items.set(id, item);
        byPath.set(path.toLowerCase(), item);

        if (parentId !== undefined) {
          const parent = items.get(parentId);
          parent?.childIds.push(id);
        }

        this.collectXmlTreeItems(
          element,
          path,
          itemSource,
          project,
          items,
          byPath,
          visited,
          id,
        );
        if (externalFile) this.addXmlReferences(externalFile, path, project, items, byPath, visited);
      }
    }
  }

  private findTreeItem(
    treePath: string,
    projectFilter?: string,
  ): InternalTreeItem {
    const index = this.buildTreeIndex(projectFilter);
    const normalizedPath = treePath.trim().toLowerCase();
    const item =
      index.byPath.get(normalizedPath) ??
      [...index.items.values()].find(
        (entry) =>
          entry.id.toLowerCase() === normalizedPath ||
          entry.name.toLowerCase() === normalizedPath,
      );

    if (item === undefined) {
      throw new Error(`TwinCAT tree item "${treePath}" was not found.`);
    }

    return item;
  }

  private findTopologyItem(
    index: TreeIndex,
    query: string,
    type: EngineeringTreeItemType,
  ): InternalTreeItem {
    const normalizedQuery = query.trim().toLowerCase();
    const item = [...index.items.values()].find(
      (entry) =>
        entry.type === type &&
        (entry.path.toLowerCase() === normalizedQuery ||
          entry.name.toLowerCase() === normalizedQuery ||
          entry.id.toLowerCase() === normalizedQuery),
    );

    if (item === undefined) {
      throw new Error(`TwinCAT ${type} "${query}" was not found.`);
    }

    return item;
  }

  private toTreeItemSummary(item: InternalTreeItem): EngineeringTreeItemSummary {
    return {
      id: item.id,
      resourceUri: ioItemUri(item.project, item.path),
      path: item.path,
      name: item.name,
      type: item.type,
      xmlElement: item.xmlElement,
      sourceFile: item.sourceFile,
      project: item.project,
      ...(item.comment === undefined ? {} : { comment: item.comment }),
      childCount: item.childIds.length,
    };
  }

  private describeInternalTreeItem(
    item: InternalTreeItem,
    index: TreeIndex,
  ): EngineeringTreeItemDescription {
    return {
      ...this.toTreeItemSummary(item),
      settings: item.settings,
      children: item.childIds
        .map((childId) => index.items.get(childId))
        .filter((child): child is InternalTreeItem => child !== undefined)
        .map((child) => this.toTreeItemSummary(child)),
    };
  }

  private descendantItems(
    root: InternalTreeItem,
    index: TreeIndex,
  ): InternalTreeItem[] {
    const descendants: InternalTreeItem[] = [];
    const visit = (item: InternalTreeItem): void => {
      for (const childId of item.childIds) {
        const child = index.items.get(childId);
        if (child === undefined) {
          continue;
        }

        descendants.push(child);
        visit(child);
      }
    };

    visit(root);
    return descendants;
  }

  private toIoDeviceSummary(
    device: InternalTreeItem,
    index: TreeIndex,
  ): EngineeringIoDeviceSummary {
    const descendants = this.descendantItems(device, index);
    const boxes = descendants
      .filter((item) => item.type === "box")
      .map((item) => this.toTreeItemSummary(item));
    const terminals = descendants
      .filter((item) => item.type === "terminal")
      .map((item) => this.toTreeItemSummary(item));

    return {
      ...this.toTreeItemSummary(device),
      boxes,
      terminals,
      boxCount: boxes.length,
      terminalCount: terminals.length,
    };
  }

  private buildPlcObjects(projectFilter?: string): EngineeringPlcPouContent[] {
    const projects = this.filterProjects(projectFilter, "plc");
    const objects: EngineeringPlcPouContent[] = [];

    for (const project of projects) {
      if (!project.exists) {
        continue;
      }

      const root = this.projectRoot(project);
      const projectFile = containedFile(project.path, root);
      if (projectFile === undefined) continue;
      const parsedProject = xmlParser.parse(readFileSync(projectFile, "utf8"));
      for (const objectPath of collectPlcObjectReferences(
        parsedProject,
        project.path,
        root,
      )) {
        objects.push(...this.readPlcObjects(objectPath, project, root));
      }
    }

    return objects.sort((left, right) =>
      left.qualifiedName.localeCompare(right.qualifiedName),
    );
  }

  private readPlcObjects(
    sourceFile: string,
    project: EngineeringProjectSummary,
    root: string,
  ): EngineeringPlcPouContent[] {
    const canonicalFile = containedFile(sourceFile, root);
    if (canonicalFile === undefined) {
      return [];
    }

    const sourceBytes = readFileSync(canonicalFile);
    const rawXml = sourceBytes.toString("utf8");
    const fileDigestSha256 = createHash("sha256").update(sourceBytes).digest("hex");
    const parsed = xmlParser.parse(rawXml) as unknown;
    return collectPlcObjectElements(parsed).map((entry, index) => {
      const name = plcObjectName(sourceFile, entry.element);
      const qualifiedName =
        entry.ownerName === undefined || entry.ownerName.length === 0
          ? name
          : `${entry.ownerName}.${name}`;
      const declaration = findSectionTexts(entry.element, ["Declaration"])
        .join("\n")
        .trim();
      const implementation = findSectionTexts(entry.element, [
        "Implementation",
        "ST",
        "FBD",
        "LD",
        "SFC",
        "CFC",
      ])
        .join("\n")
        .trim();
      const rawText = [declaration, implementation]
        .filter((text) => text.length > 0)
        .join("\n\n");
      const kind = classifyPlcObject(
        sourceFile,
        entry.elementName,
        entry.element,
        declaration,
      );

      return {
        id: `${project.id}:pou:${sourceFile.toLowerCase()}:${qualifiedName.toLowerCase()}:${index}`,
        resourceUri: plccPouUri(project, qualifiedName),
        name,
        qualifiedName,
        kind,
        path: `/${project.name}/${qualifiedName}`,
        sourceFile,
        provenance: { source: "configuredProjectFile", editorState: "unknown", fileDigestSha256, textRepresentation: "normalizedSections" },
        project,
        declaration,
        implementation,
        rawText,
      };
    });
  }

  private findPlcObject(
    pou: string,
    projectFilter?: string,
  ): EngineeringPlcPouContent {
    const normalizedPou = pou.trim().toLowerCase();
    const matches = this.buildPlcObjects(projectFilter).filter(
      (entry) =>
        entry.id.toLowerCase() === normalizedPou ||
        entry.name.toLowerCase() === normalizedPou ||
        entry.qualifiedName.toLowerCase() === normalizedPou ||
        entry.sourceFile.toLowerCase() === normalizedPou,
    );

    if (matches.length === 0) {
      throw new Error(`PLC object "${pou}" was not found.`);
    }
    if (matches.length !== 1) {
      throw new Error(`PLC object "${pou}" is ambiguous; use its exact id.`);
    }
    return matches[0]!;
  }

  private toPlcPouSummary(
    pou: EngineeringPlcPouContent,
  ): EngineeringPlcPouSummary {
    return {
      id: pou.id,
      resourceUri: plccPouUri(pou.project, pou.qualifiedName),
      name: pou.name,
      qualifiedName: pou.qualifiedName,
      kind: pou.kind,
      path: pou.path,
      sourceFile: pou.sourceFile,
      provenance: pou.provenance,
      project: pou.project,
    };
  }

  private buildHmiProjectSummaries(
    projectFilter?: string,
  ): EngineeringHmiProjectSummary[] {
    return this.filterHmiProjects(projectFilter).map((project) => {
      const metadata = this.readHmiProjectMetadata(project);
      const previewReason =
        metadata.serverPort === undefined
          ? "No live HMI server port or preview URL is available from the configured project file."
          : "A server port was found in project metadata, but no live HMI preview endpoint is managed by this backend.";

      return {
        project,
        artifactCount: this.buildHmiArtifacts(project.id).length,
        previewAvailable: false,
        ...(metadata.routerPort === undefined
          ? {}
          : { routerPort: metadata.routerPort }),
        ...(metadata.serverPort === undefined
          ? {}
          : { serverPort: metadata.serverPort }),
        previewReason,
      };
    });
  }

  private readHmiProjectMetadata(project: EngineeringProjectSummary): {
    readonly routerPort?: number | undefined;
    readonly serverPort?: number | undefined;
  } {
    if (!project.exists) {
      return {};
    }

    const parsedProject = xmlParser.parse(readFileSync(project.path, "utf8"));
    const routerPort = findNumericSetting(parsedProject, [
      "RouterPort",
      "AmsRouterPort",
      "AdsRouterPort",
    ]);
    const serverPort = findNumericSetting(parsedProject, [
      "ServerPort",
      "WebServerPort",
      "HttpPort",
      "HttpsPort",
      "Port",
    ]);

    return {
      ...(routerPort === undefined ? {} : { routerPort }),
      ...(serverPort === undefined ? {} : { serverPort }),
    };
  }

  private buildHmiArtifacts(
    projectFilter?: string,
  ): EngineeringHmiArtifactSummary[] {
    const artifacts: EngineeringHmiArtifactSummary[] = [];

    for (const project of this.filterHmiProjects(projectFilter)) {
      if (!project.exists) {
        continue;
      }

      const parsedProject = xmlParser.parse(readFileSync(project.path, "utf8"));
      for (const artifactPath of collectHmiArtifactReferences(
        parsedProject,
        project.path,
      )) {
        artifacts.push({
          id: `${project.id}:hmi:${artifactPath.toLowerCase()}`,
          resourceUri: tcFileUri(artifactPath),
          name: artifactName(artifactPath),
          kind: classifyHmiArtifact(artifactPath),
          path: `/${project.name}/${artifactName(artifactPath)}`,
          sourceFile: artifactPath,
          project,
        });
      }
    }

    return artifacts.sort((left, right) =>
      left.name.localeCompare(right.name),
    );
  }

  private filterHmiProjects(projectFilter?: string): EngineeringProjectSummary[] {
    return this.filterProjects(projectFilter, "hmi").filter(
      (project) => project.type === "hmi",
    );
  }

  private buildPlcLibraries(
    projectFilter?: string,
  ): EngineeringPlcLibrarySummary[] {
    const libraries = new Map<string, EngineeringPlcLibrarySummary>();

    for (const project of this.filterProjects(projectFilter, "plc")) {
      if (!project.exists) {
        continue;
      }

      const parsedProject = xmlParser.parse(readFileSync(project.path, "utf8"));
      findLibraryReferences(parsedProject, project, project.path, libraries);
    }

    return [...libraries.values()].sort((left, right) =>
      left.name.localeCompare(right.name),
    );
  }
}
