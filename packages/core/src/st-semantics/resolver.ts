import { createHash } from "node:crypto";
import { delimiterPairs, significant, type ParsedUnit, type TypeSpec } from "./declarations.js";
import { builtinTypes, type StToken } from "./lexer.js";
import type { Binding, SemanticDiagnostic, SemanticReference, SemanticSite, SemanticSymbol, SymbolKind, UnresolvedReason, UsageKind } from "./model.js";

interface Entry {
  readonly symbol: SemanticSymbol;
  readonly parsed: ParsedUnit;
  readonly type: TypeSpec | undefined;
  readonly conditional: boolean;
}

interface Lookup {
  readonly entries: readonly Entry[];
  readonly reason?: UnresolvedReason;
}

interface ValueType {
  readonly target: Lookup;
  readonly wrappers: readonly ("array" | "pointer" | "reference")[];
}

type Report = (token: StToken, message: string) => void;
const empty: Lookup = { entries: [] };
const missing = (reason: UnresolvedReason): Lookup => ({ entries: [], reason });
const single = (entry: Entry): Lookup => ({ entries: [entry] });
const unique = (result: Lookup): Entry | undefined =>
  !result.reason && result.entries.length === 1 && !result.entries[0]?.conditional ? result.entries[0] : undefined;

const typeKinds = new Set<SymbolKind>(["functionBlock", "interface", "dut_struct", "dut_enum", "dut_union", "dut_alias"]);
const scopeKinds = new Set<SymbolKind>(["program", "functionBlock", "interface"]);
const callable = new Set<SymbolKind>(["program", "function", "method", "action"]);
const instanceKinds = new Set<SymbolKind>(["variable", "field", "property"]);
const assignments = new Set([":=", "REF=", "=>"]);
const callLabels = new Set([":=", "=>"]);
const instanceStorage = new Set(["VAR", "VAR_INPUT", "VAR_OUTPUT", "VAR_IN_OUT", "VAR_STAT", "VAR_INST"]);
const identifierLike = (token: StToken | undefined): boolean =>
  token?.kind === "identifier" || token?.upper === "THIS" || token?.upper === "SUPER";

export function hashIdentity(parts: readonly unknown[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

function tokenSpan(token: StToken) {
  const { offset, length, line, column } = token;
  return { offset, length, line, column };
}

function binding(result: Lookup, token?: StToken): Binding {
  const candidateIds = result.entries.map(entry => entry.symbol.symbolId);
  if (token?.conditional || result.entries.some(entry => entry.conditional)) {
    return { confidence: "unresolved", reason: "conditional_pragma", ...(candidateIds.length ? { candidateIds } : {}) };
  }
  if (result.reason) {
    return { confidence: "unresolved", reason: result.reason, ...(candidateIds.length ? { candidateIds } : {}) };
  }
  if (candidateIds.length === 1) return { confidence: "exact_semantic", symbolId: candidateIds[0]! };
  if (candidateIds.length > 1) return { confidence: "ambiguous", candidateIds };
  return { confidence: "unresolved", reason: "unknown_symbol" };
}

function addEntry(table: Map<string, Entry[]>, name: string, entry: Entry): void {
  const group = table.get(name) ?? [];
  group.push(entry);
  table.set(name, group);
}

export class ProjectResolver {
  readonly symbols: SemanticSymbol[] = [];
  readonly references: SemanticReference[] = [];
  readonly diagnostics: SemanticDiagnostic[] = [];
  private readonly units = new Map<string, Entry>();
  private readonly members = new Map<string, Map<string, Entry[]>>();
  private readonly top = new Map<string, Entry[]>();
  private readonly global = new Map<string, Entry[]>();
  private readonly qualified = new Map<string, Entry[]>();
  private readonly counts = new Map<string, number>();

  constructor(readonly projectId: string, parsedUnits: readonly ParsedUnit[]) {
    for (const parsed of parsedUnits) this.addUnit(parsed);
    for (const parsed of parsedUnits) this.resolveUnit(parsed);
  }

  projectTarget(spelling: string, kind: "task_entry" | "io_mapping"): Binding {
    const parts = spelling.split(".").map(part => part.toUpperCase());
    const allowed = (entry: Entry): boolean => kind === "task_entry" ? entry.symbol.kind === "program"
      : instanceKinds.has(entry.symbol.kind);
    const root = parts[0]!;
    let found: Lookup = { entries: this.top.get(root) ?? [] };
    if (kind === "io_mapping") {
      found = { entries: [
        ...found.entries.filter(entry => entry.symbol.kind === "program" || entry.symbol.kind === "gvl"),
        ...(this.global.get(root) ?? []).filter(entry => entry.symbol.kind === "variable"),
      ] };
    }
    for (const part of parts.slice(1)) {
      const entry = unique(found);
      if (!entry) return binding(found);
      found = this.chainMember(entry, part);
    }
    return binding({ ...found, entries: found.entries.filter(allowed) });
  }

  private addUnit(parsed: ParsedUnit): void {
    const { unit } = parsed;
    const owner = unit.ownerKey ? this.units.get(unit.ownerKey) : undefined;
    const root = this.addSymbol(parsed, unit.name, unit.kind, parsed.nameToken, parsed.returnType, owner, parsed.conditional);
    this.units.set(unit.key, root);

    for (const declaration of parsed.declarations) {
      const entry = this.addSymbol(parsed, declaration.token.text, declaration.kind, declaration.token, declaration.type,
        root, declaration.token.conditional || parsed.conditional, declaration.storage);
      if (!parsed.qualifiedOnly && (unit.kind === "gvl" || declaration.kind === "enum_literal")) {
        addEntry(this.global, declaration.token.upper,
          parsed.conditionalVisibility ? { ...entry, conditional: true } : entry);
      }
    }
  }

  private addSymbol(parsed: ParsedUnit, name: string, kind: SymbolKind, token: StToken | undefined,
    type: TypeSpec | undefined, owner: Entry | undefined, conditional: boolean, storage?: string): Entry {
    const upper = name.toUpperCase();
    const qualifiedName = owner ? owner.symbol.qualifiedName + "." + name : name;
    const identity = [this.projectId, owner?.symbol.symbolId ?? "", kind, upper];
    const key = JSON.stringify(identity);
    const occurrence = this.counts.get(key) ?? 0;
    this.counts.set(key, occurrence + 1);
    const symbolId = hashIdentity(occurrence ? [...identity, occurrence] : identity);
    const { unit } = parsed;
    const site: SemanticSite = { sourceFile: unit.sourceFile, objectId: unit.objectId, section: "declaration",
      ...(token ? { span: tokenSpan(token) } : {}) };
    const symbol: SemanticSymbol = { symbolId, projectId: this.projectId, kind, name, qualifiedName, site,
      ...(owner ? { ownerSymbolId: owner.symbol.symbolId } : {}),
      ...(type ? { declaredType: type.name.map(part => part.text).join(".") } : {}),
      ...(storage ? { storage } : {}), ...(unit.accessor && !storage ? { accessor: unit.accessor } : {}),
      ...(parsed.qualifiedOnly && !owner ? { qualifiedOnly: true } : {}) };
    const entry = { symbol, parsed, type, conditional: conditional || owner?.conditional === true };
    this.symbols.push(symbol);
    addEntry(this.qualified, qualifiedName.toUpperCase(), entry);
    if (owner) {
      const table = this.members.get(owner.symbol.symbolId) ?? new Map<string, Entry[]>();
      addEntry(table, upper, entry);
      this.members.set(owner.symbol.symbolId, table);
    } else {
      addEntry(this.top, upper, entry);
      addEntry(this.global, upper, entry);
    }
    this.references.push({ ...site, projectId: this.projectId, spelling: token?.text ?? name, usageKind: "declaration",
      confidence: "exact_semantic", symbolId });
    return entry;
  }

  private owner(entry: Entry): Entry | undefined {
    const ownerKey = entry.parsed.unit.ownerKey;
    return ownerKey ? this.units.get(ownerKey) : undefined;
  }

  private pou(entry: Entry): Entry | undefined {
    let current: Entry | undefined = entry;
    while (current) {
      if (scopeKinds.has(current.symbol.kind)) return current;
      current = this.owner(current);
    }
    return undefined;
  }

  private direct(entry: Entry, name: string): Lookup {
    return { entries: this.members.get(entry.symbol.symbolId)?.get(name) ?? [] };
  }

  private typeLookup(type: TypeSpec): Lookup {
    const first = type.name[0]!;
    if (type.name.length === 1 && builtinTypes.has(first.upper)) return empty;
    if (type.name.some(token => token.conditional)) return missing("conditional_pragma");
    const entries = (this.qualified.get(type.name.map(token => token.upper).join(".")) ?? [])
      .filter(entry => typeKinds.has(entry.symbol.kind));
    return entries.length ? { entries } : missing("external_library");
  }

  private valueType(entry: Entry, seen = new Set<Entry>()): ValueType {
    if (!entry.type) return { target: empty, wrappers: [] };
    if (seen.has(entry)) return { target: missing("unsupported_syntax"), wrappers: [] };
    const target = this.typeLookup(entry.type);
    const candidate = unique(target);
    if (candidate?.symbol.kind !== "dut_alias") return { target, wrappers: entry.type.wrappers };
    seen.add(entry);
    const alias = this.valueType(candidate, seen);
    return { target: alias.target, wrappers: [...entry.type.wrappers, ...alias.wrappers] };
  }

  private inherited(entry: Entry, name: string, context: Entry | undefined, seen: ReadonlySet<Entry>): Lookup {
    if (seen.has(entry)) return missing("unsupported_syntax");
    const next = new Set(seen).add(entry);
    const entries = new Set<Entry>();
    let reason: UnresolvedReason | undefined;
    for (const base of entry.parsed.bases) {
      const target = this.typeLookup(base);
      const candidate = unique(target);
      if (!candidate) {
        const uncertainty = binding(target);
        if (uncertainty.confidence === "ambiguous") {
          for (const option of target.entries) {
            const possible = this.member(option, name, context, next);
            for (const match of possible.entries) entries.add(match);
            reason ??= possible.reason;
          }
          if (entries.size < 2) reason ??= "unknown_symbol";
        } else {
          reason ??= uncertainty.confidence === "unresolved" ? uncertainty.reason : "unknown_symbol";
        }
        continue;
      }
      const match = this.member(candidate, name, context, next);
      reason ??= match.reason;
      for (const option of match.entries) entries.add(option);
    }
    return { entries: [...entries], ...(reason ? { reason } : {}) };
  }

  private derivesFrom(entry: Entry | undefined, base: Entry, seen = new Set<Entry>()): boolean {
    if (!entry || seen.has(entry)) return false;
    if (entry === base) return true;
    seen.add(entry);
    return entry.parsed.bases.some(type => this.derivesFrom(unique(this.typeLookup(type)), base, seen));
  }

  private member(entry: Entry, name: string, context?: Entry, seen = new Set<Entry>()): Lookup {
    const direct = this.direct(entry, name);
    if (direct.entries.length) {
      const entries = direct.entries.filter(candidate => {
        if (candidate.symbol.kind === "variable" && scopeKinds.has(entry.symbol.kind)) {
          return instanceStorage.has(candidate.symbol.storage ?? "");
        }
        if (!candidate.parsed.unit.ownerKey || this.units.get(candidate.parsed.unit.key) !== candidate) return true;
        if (candidate.parsed.access === "PRIVATE") return context === entry;
        if (candidate.parsed.access === "PROTECTED") return this.derivesFrom(context, entry);
        return true;
      });
      if (entries.length) return { entries };
      if (direct.entries.some(candidate => candidate.symbol.kind !== "variable")) return missing("unknown_symbol");
    }
    return this.inherited(entry, name, context, seen);
  }

  private lexical(current: Entry, name: string): Lookup {
    const local = this.direct(current, name);
    if (local.entries.length) return local;
    const owner = this.owner(current);
    // Accessor declarations can refer to the enclosing property before the POU scope.
    if (owner?.symbol.kind === "property") {
      const propertyLocal = this.direct(owner, name);
      if (propertyLocal.entries.length) return propertyLocal;
      if (owner.symbol.name.toUpperCase() === name) return single(owner);
    }
    const pou = this.pou(current);
    if (pou) {
      const member = this.member(pou, name, pou);
      if (member.reason || member.entries.length) return member;
    }
    return { entries: this.global.get(name) ?? [] };
  }

  private chainMember(entry: Entry, name: string, context?: Entry): Lookup {
    if (!["variable", "field", "property", "method", "function"].includes(entry.symbol.kind)) {
      return this.member(entry, name, context);
    }
    const value = this.valueType(entry);
    return this.valueMember(value.target, value.wrappers, name, context);
  }

  private valueMember(target: Lookup, wrappers: ValueType["wrappers"], name: string, context?: Entry): Lookup {
    if (wrappers.includes("pointer")) return missing("pointer_target");
    if (wrappers.includes("array")) return missing("unsupported_syntax");
    const type = unique(target);
    return type ? this.member(type, name, context) : target;
  }

  private resolveUnit(parsed: ParsedUnit): void {
    const current = this.units.get(parsed.unit.key)!;
    const { unit } = parsed;

    const resolveSection = (section: "declaration" | "implementation"): void => {
      const source = unit[section];
      if (!source) return;
      const site = { sourceFile: unit.sourceFile, objectId: unit.objectId, section };
      const diagnostic = ({ offset, length, line, column }: StToken, message: string): void => {
        this.diagnostics.push({ ...site, reason: "unsupported_syntax", offset, length, line, column, message });
      };
      const emit = (token: StToken, usageKind: UsageKind, result: Binding): void => {
        const conditional = token.conditional || current.conditional;
        const resolution = conditional && !(result.confidence === "unresolved" && result.reason === "conditional_pragma")
          ? { confidence: "unresolved", reason: "conditional_pragma" } as const : result;
        this.references.push({ ...site, span: tokenSpan(token), projectId: this.projectId,
          fromSymbolId: current.symbol.symbolId, spelling: token.text, usageKind, ...resolution });
      };
      for (const issue of source.diagnostics) this.diagnostics.push({ ...site, ...issue });
      if (section === "declaration") {
        for (const issue of parsed.diagnostics) this.diagnostics.push({ ...site, ...issue });
        for (const region of parsed.regions) {
          if (region.kind === "type_ref") {
            const type = region.type!;
            const result = this.typeLookup(type);
            const last = type.name.at(-1)!;
            emit(last, "type_ref", binding(result, last));
          } else {
            const target = region.type ? this.typeLookup(region.type) : undefined;
            this.scan(current, region.tokens, emit, diagnostic, target);
          }
        }
      } else {
        this.scan(current, significant(source.tokens), emit, diagnostic);
      }
    };
    resolveSection("declaration");
    resolveSection("implementation");
  }

  private scan(current: Entry, tokens: readonly StToken[],
    emit: (token: StToken, kind: UsageKind, result: Binding) => void, report: Report, constructorTarget?: Lookup): void {
    const pairs = delimiterPairs(tokens, report);
    const pou = this.pou(current);
    const named = new Map<number, Lookup>();
    const outputs = new Set<number>();
    const addresses = new Set<number>();
    const handled = new Set<number>();

    function argumentsAt(start: number, end: number, target: Lookup): void {
      for (let cursor = start; cursor < end;) {
        if (tokens[cursor]?.kind === "identifier" && callLabels.has(tokens[cursor + 1]?.upper ?? "")) {
          named.set(cursor, target);
          if (tokens[cursor + 1]?.upper === "=>") outputs.add(cursor + 2);
        }
        while (cursor < end && tokens[cursor]?.upper !== ",") cursor = (pairs.get(cursor) ?? cursor) + 1;
        cursor++;
      }
    }
    if (constructorTarget) argumentsAt(0, tokens.length, constructorTarget);

    for (const [index, token] of tokens.entries()) {
      if (handled.has(index)) continue;
      if (token.upper === "ADR" && tokens[index + 1]?.upper === "(") {
        if (pairs.has(index + 1)) addresses.add(index + 2);
        continue;
      }
      if (!identifierLike(token)) continue;

      const namedTarget = named.get(index);
      if (namedTarget) {
        const owner = unique(namedTarget);
        const result = owner ? this.member(owner, token.upper, pou) : namedTarget;
        const entries = result.entries.filter(entry => ["VAR_INPUT", "VAR_OUTPUT", "VAR_IN_OUT", "STRUCT", "UNION"]
          .includes(entry.symbol.storage ?? ""));
        emit(token, "named_argument", binding({ ...result, entries }, token));
        continue;
      }

      const afterDot = tokens[index - 1]?.upper === ".";
      const receiver = afterDot ? tokens[index - 2] : undefined;
      const unsupportedReceiver = receiver !== undefined && (identifierLike(receiver) ||
        ["literal", "string", "address"].includes(receiver.kind) ||
        [")", "]", "^", "TRUE", "FALSE", "NULL"].includes(receiver.upper));
      const expressionStart = afterDot && !unsupportedReceiver ? index - 1 : index;
      let target = unsupportedReceiver ? missing("unsupported_syntax")
        : afterDot ? { entries: this.global.get(token.upper) ?? [] }
        : token.upper === "THIS" ? pou ? single(pou) : missing("unsupported_syntax")
        : token.upper === "SUPER" && pou ? this.baseScope(pou) : this.lexical(current, token.upper);
      let cursor = index;
      let chain = token.upper;
      let spellingUnproved = false;
      for (;;) {
        const part = tokens[cursor]!;
        const entry = unique(target);
        const conditionalTarget = target.reason === "conditional_pragma" || target.entries.some(candidate => candidate.conditional);
        let after = cursor + 1;
        let indirect: StToken | undefined;
        let malformed = false;
        let value: ValueType | undefined;
        while (tokens[after]?.upper === "[" || tokens[after]?.upper === "^") {
          value ??= entry ? this.valueType(entry) : { target, wrappers: [] };
          if (tokens[after]?.upper === "^") {
            indirect = tokens[after++];
          } else {
            const end = pairs.get(after);
            if (end === undefined) { malformed = true; break; }
            if (value.wrappers[0] === "pointer") indirect = tokens[after];
            else if (value.wrappers[0] !== "array" && entry) malformed = true;
            value = { target: value.target, wrappers: value.wrappers.slice(1) };
            after = end + 1;
          }
        }
        const next = tokens[after];
        const hasCall = next?.upper === "(";
        const endCall = hasCall ? pairs.get(after) : undefined;
        const memberDot = endCall === undefined ? after : endCall + 1;
        const hasMember = tokens[memberDot]?.upper === ".";
        const special = part.upper === "THIS" || part.upper === "SUPER";
        const writeTarget = assignments.has(next?.upper ?? "") || outputs.has(expressionStart);
        if ((hasMember && tokens[memberDot + 1]?.kind !== "identifier") || (hasCall && endCall === undefined)) malformed = true;
        if (malformed) report(next ?? part, "Unsupported or incomplete postfix expression");

        const resolution: Binding = malformed ? binding(missing("unsupported_syntax"), part)
          : spellingUnproved && unique(target) && !part.conditional
            ? { confidence: "qualified_match", symbolId: unique(target)!.symbol.symbolId } : binding(target, part);
        if (special) {
          emit(part, "read", indirect ? resolution : binding(missing("unsupported_syntax"), part));
        } else {
          if (hasCall) {
            const call = malformed || unsupportedReceiver ? missing("unsupported_syntax")
              : indirect ? missing("pointer_target") : this.callTarget(target, value);
            if (entry && instanceKinds.has(entry.symbol.kind)) emit(part, "read", resolution);
            const resolvedCall = binding(call, part);
            emit(part, "call", spellingUnproved && resolvedCall.confidence === "exact_semantic"
              ? { ...resolvedCall, confidence: "qualified_match" } : resolvedCall);
            const routine = unique(call);
            if (routine && this.owner(routine)?.symbol.kind === "interface") {
              emit(part, "call", { confidence: "unresolved", reason: "dynamic_dispatch", candidateIds: [routine.symbol.symbolId] });
            }
            if (endCall !== undefined) {
              argumentsAt(after + 1, endCall, spellingUnproved ? missing("unknown_symbol") : call);
            }
          } else {
            const write = !hasMember && !indirect && writeTarget;
            const usage = !hasMember && !indirect && addresses.has(expressionStart) ? "address_of" : write ? "write" : "read";
            emit(part, usage, resolution);
            const implicitResult = cursor === index && !afterDot && current.parsed.unit.ownerKey === entry?.parsed.unit.key;
            if (entry?.symbol.kind === "property" && !implicitResult && resolution.confidence === "exact_semantic") {
              const accessor = this.direct(entry, write ? "SET" : "GET");
              if (accessor.entries.length) {
                emit(part, "call", binding(accessor, part));
                const routine = unique(accessor);
                if (this.owner(entry)?.symbol.kind === "interface" && routine) {
                  emit(part, "call", { confidence: "unresolved", reason: "dynamic_dispatch", candidateIds: [routine.symbol.symbolId] });
                }
              }
            }
          }
        }
        if (indirect && !special && !hasMember) {
          emit(indirect, hasCall ? "call" : writeTarget ? "write" : "read",
            binding(missing(unsupportedReceiver ? "unsupported_syntax" : "pointer_target"), indirect));
        }
        if (!hasMember || tokens[memberDot + 1]?.kind !== "identifier") break;
        cursor = memberDot + 1;
        handled.add(cursor);
        const member = tokens[cursor]!;
        chain += "." + member.upper;
        if (malformed || unsupportedReceiver) target = missing("unsupported_syntax");
        else if (part.conditional || conditionalTarget) target = missing("conditional_pragma");
        else if (special) {
          target = !pou || !indirect ? missing("unsupported_syntax")
            : part.upper === "SUPER" ? this.inherited(pou, member.upper, pou, new Set()) : this.member(pou, member.upper, pou);
        } else if (indirect) target = missing("pointer_target");
        else if (entry) {
          if (typeKinds.has(entry.symbol.kind) && entry.symbol.kind !== "dut_enum") spellingUnproved = true;
          const returned = hasCall ? unique(this.callTarget(target, value)) : undefined;
          if (hasCall) {
            const result = returned ? this.valueType(returned) : undefined;
            target = result ? this.valueMember(result.target, result.wrappers, member.upper, pou) : missing("unsupported_syntax");
          } else {
            target = value ? this.valueMember(value.target, value.wrappers, member.upper, pou)
              : this.chainMember(entry, member.upper, pou);
          }
        }
        else if (!target.reason) target = { entries: target.entries, ...(target.entries.length > 1 ? { reason: "unknown_symbol" } : {}) };

        const unproved = !entry || value?.target.reason === "external_library" || target.reason === "external_library";
        if (!special && unproved && !indirect && !malformed && !part.conditional &&
            (!target.reason || target.reason === "unknown_symbol" || target.reason === "external_library")) {
          const known = this.qualified.get(chain);
          if (known?.length) {
            target = { entries: known };
            spellingUnproved = true;
          }
        }
      }
    }
  }

  private baseScope(pou: Entry): Lookup {
    const entries: Entry[] = [];
    for (const base of pou.parsed.bases) {
      const target = this.typeLookup(base);
      if (target.reason) return target;
      for (const candidate of target.entries) if (!entries.includes(candidate)) entries.push(candidate);
    }
    return entries.length ? { entries } : missing("unknown_symbol");
  }

  private callTarget(result: Lookup, value?: ValueType): Lookup {
    const entry = unique(result);
    if (!entry) return result.entries.length || result.reason ? result : missing("external_library");
    if (callable.has(entry.symbol.kind)) return result;
    if (!instanceKinds.has(entry.symbol.kind)) return missing("unsupported_syntax");
    const type = value ?? this.valueType(entry);
    if (type.wrappers.includes("pointer")) return missing("pointer_target");
    if (type.wrappers.length) return missing("unsupported_syntax");
    const target = unique(type.target);
    if (target?.symbol.kind === "functionBlock") return type.target;
    if (type.target.entries.length > 1) return type.target;
    return type.target.reason ? type.target : missing("unsupported_syntax");
  }
}
