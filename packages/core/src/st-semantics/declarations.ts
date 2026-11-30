import { builtinTypes, type StDiagnostic, type StToken } from "./lexer.js";
import type { SourceUnit } from "./source-reader.js";

export interface TypeSpec {
  readonly name: readonly StToken[];
  readonly wrappers: readonly ("array" | "pointer" | "reference")[];
}

export interface Region {
  readonly kind: "expression" | "type_ref" | "constructor";
  readonly tokens: readonly StToken[];
  readonly type?: TypeSpec;
}

export interface Declaration {
  readonly token: StToken;
  readonly kind: "variable" | "field" | "enum_literal";
  readonly storage: string;
  readonly type: TypeSpec | undefined;
}

export interface ParsedUnit {
  readonly unit: SourceUnit;
  readonly nameToken: StToken | undefined;
  readonly access: string | undefined;
  readonly conditional: boolean;
  readonly qualifiedOnly: boolean;
  readonly conditionalVisibility: boolean;
  readonly returnType: TypeSpec | undefined;
  readonly bases: readonly TypeSpec[];
  readonly interfaces: readonly TypeSpec[];
  readonly declarations: readonly Declaration[];
  readonly regions: readonly Region[];
  readonly diagnostics: readonly StDiagnostic[];
}

const variableBlocks = new Set(("VAR VAR_INPUT VAR_OUTPUT VAR_IN_OUT VAR_TEMP VAR_STAT VAR_INST VAR_GLOBAL VAR_EXTERNAL VAR_CONSTANT").split(" "));
const qualifiers = new Set(("RETAIN PERSISTENT CONSTANT NON_RETAIN READ_ONLY READ_WRITE").split(" "));
const modifiers = new Set(("FINAL ABSTRACT PUBLIC PRIVATE PROTECTED INTERNAL OVERRIDE").split(" "));
const accessModifiers = new Set(["PUBLIC", "PRIVATE", "PROTECTED", "INTERNAL"]);
const headers = new Set(["PROGRAM", "FUNCTION_BLOCK", "FUNCTION", "METHOD", "ACTION", "PROPERTY", "INTERFACE", "TYPE"]);
export const significant = (tokens: readonly StToken[]): StToken[] => tokens.filter(token => token.kind !== "pragma");

export function delimiterPairs(tokens: readonly StToken[], report: (token: StToken, message: string) => void): Map<number, number> {
  const pairs = new Map<number, number>();
  const stack: number[] = [];
  for (const [index, token] of tokens.entries()) {
    if (token.upper === "(" || token.upper === "[") stack.push(index);
    if (token.upper !== ")" && token.upper !== "]") continue;
    const open = stack.at(-1);
    if (open !== undefined && tokens[open]?.upper === (token.upper === ")" ? "(" : "[")) {
      pairs.set(open, index);
      stack.pop();
    } else {
      report(token, "Unmatched closing delimiter");
    }
  }
  for (const open of stack) report(tokens[open]!, "Unterminated delimiter");
  return pairs;
}

export function parseDeclarations(unit: SourceUnit): ParsedUnit {
  const tokens = significant(unit.declaration?.tokens ?? []);
  const declarations: Declaration[] = [];
  const diagnostics: StDiagnostic[] = [];
  const regions: Region[] = [];
  const bases: TypeSpec[] = [];
  const interfaces: TypeSpec[] = [];
  let index = 0;
  let nameToken: StToken | undefined;
  let access: string | undefined;
  let returnType: TypeSpec | undefined;

  const word = (): string | undefined => tokens[index]?.upper;
  const report = (token: StToken | undefined, message: string): void => {
    if (!token) return;
    const { offset, length, line, column } = token;
    diagnostics.push({ offset, length, line, column, reason: "unsupported_syntax", message });
  };
  const pairs = delimiterPairs(tokens, report);

  function recordRegion(kind: Region["kind"], start: number, end: number, type?: TypeSpec): void {
    if (end > start) regions.push({ kind, tokens: tokens.slice(start, end), ...(type ? { type } : {}) });
  }

  function expressionUntil(stops: ReadonlySet<string>): void {
    const start = index;
    while (index < tokens.length && !stops.has(word()!)) {
      index = (pairs.get(index) ?? index) + 1;
    }
    recordRegion("expression", start, index);
  }

  function parseType(): TypeSpec | undefined {
    const wrappers: ("array" | "pointer" | "reference")[] = [];
    const start = tokens[index];
    for (;;) {
      if (word() === "ARRAY") {
        wrappers.push("array");
        index++;
        const end = pairs.get(index);
        if (word() !== "[" || end === undefined) {
          report(tokens[index] ?? start, "Expected array bounds");
          return undefined;
        }
        recordRegion("expression", index + 1, end);
        index = end + 1;
        if (word() !== "OF") {
          report(tokens[index] ?? start, "Expected OF after array bounds");
          return undefined;
        }
        index++;
      } else if (word() === "POINTER" || word() === "REFERENCE") {
        wrappers.push(word() === "POINTER" ? "pointer" : "reference");
        index++;
        if (word() !== "TO") {
          report(tokens[index] ?? start, "Expected TO in indirect type");
          return undefined;
        }
        index++;
      } else if (word() === "REF_TO") {
        wrappers.push("pointer");
        index++;
      } else {
        break;
      }
    }

    const typeStart = index;
    const first = tokens[index];
    if (first?.kind !== "identifier" && !builtinTypes.has(first?.upper ?? "")) {
      report(first ?? start ?? tokens[index - 1], "Expected type name");
      return undefined;
    }
    index++;
    while (word() === "." && tokens[index + 1]?.kind === "identifier") index += 2;
    const type = { name: tokens.slice(typeStart, index).filter(token => token.upper !== "."), wrappers };
    if (!builtinTypes.has(first!.upper) || type.name.length > 1) recordRegion("type_ref", typeStart, index, type);
    if ((first?.upper === "STRING" || first?.upper === "WSTRING") && word() === "(") {
      const end = pairs.get(index);
      if (end !== undefined) {
        recordRegion("expression", index + 1, end);
        index = end + 1;
      }
    }
    return type;
  }

  function parseTypeList(target: TypeSpec[]): void {
    do {
      index++;
      const type = parseType();
      if (!type) return;
      target.push(type);
    } while (word() === ",");
  }

  function fields(storage: string, end: string, kind: Declaration["kind"]): void {
    const stops = new Set([";", end, ...variableBlocks, "END_VAR", "END_TYPE"]);
    while (index < tokens.length && (!stops.has(word()!) || word() === ";")) {
      if (word() === ";") { index++; continue; }
      const names: StToken[] = [];
      while (tokens[index]?.kind === "identifier") {
        names.push(tokens[index++]!);
        if (word() !== ",") break;
        index++;
      }
      let argumentStart: number | undefined;
      let argumentEnd: number | undefined;
      if (word() === "(" && pairs.has(index)) {
        argumentStart = index + 1;
        argumentEnd = pairs.get(index)!;
        index = argumentEnd + 1;
      }
      if (word() === "AT") {
        index++;
        if (tokens[index]?.kind === "address") index++;
        else report(tokens[index], "Expected direct address after AT");
      }
      if (!names.length || word() !== ":") {
        report(tokens[index] ?? names.at(-1), "Expected variable declaration");
        while (index < tokens.length && !stops.has(word()!)) index++;
        continue;
      }

      index++;
      const type = parseType();
      for (const token of names) declarations.push({ token, type, kind, storage });
      if (type && argumentStart !== undefined && argumentEnd !== undefined) {
        recordRegion("constructor", argumentStart, argumentEnd, type);
      }
      if (type && word() === "(") {
        const end = pairs.get(index);
        if (end !== undefined) {
          recordRegion("constructor", index + 1, end, type);
          index = end + 1;
        }
      }
      if (word() === ":=") {
        index++;
        const end = pairs.get(index);
        if (type && word() === "(" && end !== undefined && stops.has(tokens[end + 1]?.upper ?? "")) {
          recordRegion("constructor", index + 1, end, type);
          index = end + 1;
        } else {
          expressionUntil(stops);
        }
      }
      if (word() !== ";") {
        report(tokens[index] ?? names.at(-1), "Expected semicolon after declaration");
        while (index < tokens.length && !stops.has(word()!)) index++;
      }
    }
    if (word() === end) index++;
    else report(tokens[index] ?? tokens.at(-1), "Expected " + end);
  }

  if (headers.has(word() ?? "")) {
    index++;
    while (modifiers.has(word() ?? "")) {
      if (accessModifiers.has(word()!)) access = word();
      index++;
    }
    if (tokens[index]?.kind === "identifier") nameToken = tokens[index++];
    else report(tokens[index] ?? tokens[0], "Expected declaration name");
    if (word() === "EXTENDS") parseTypeList(bases);
    if (word() === "IMPLEMENTS") parseTypeList(interfaces);
  }

  if (word() === ":") {
    index++;
    if (word() === "STRUCT" || word() === "UNION") {
      const end = word() === "STRUCT" ? "END_STRUCT" : "END_UNION";
      index++;
      fields(end, end, "field");
    } else if (unit.kind === "dut_enum" && word() === "(") {
      const end = pairs.get(index);
      index++;
      while (end !== undefined && index < end) {
        const token = tokens[index++]!;
        if (token.kind === "identifier") {
          declarations.push({ token, kind: "enum_literal", storage: "enum", type: undefined });
        } else {
          report(token, "Expected enum literal name");
        }
        if (word() === ":=") {
          index++;
          expressionUntil(new Set([",", ")"]));
        }
        if (word() === ",") index++;
        else if (index !== end) {
          report(tokens[index], "Expected comma after enum literal");
          index = end;
        }
      }
      if (end !== undefined) index = end + 1;
      if (word() === ":") { index++; returnType = parseType(); }
      else if (builtinTypes.has(word() ?? "")) returnType = parseType();
    } else {
      returnType = parseType();
    }
    if (word() === ":=") {
      index++;
      expressionUntil(new Set([";", "END_TYPE", ...variableBlocks]));
    }
    if (word() === ";") index++;
  }

  while (variableBlocks.has(word() ?? "")) {
    const block = tokens[index++]!;
    while (qualifiers.has(word() ?? "")) index++;
    fields(block.upper, "END_VAR", "variable");
  }

  while (word() === ";" || word()?.startsWith("END_")) index++;
  if (index < tokens.length) report(tokens[index], "Unsupported declaration syntax");

  const visibility = (unit.declaration?.tokens ?? []).filter(token =>
    token.kind === "pragma" && /^\{\s*attribute\s+(['"])qualified_only\1\s*\}$/i.test(token.text));
  return {
    unit, nameToken, access, conditional: nameToken?.conditional ?? tokens[0]?.conditional ?? false,
    qualifiedOnly: visibility.some(token => !token.conditional),
    conditionalVisibility: visibility.some(token => token.conditional),
    returnType, bases, interfaces, declarations, regions, diagnostics,
  };
}
