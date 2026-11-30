export interface SourceSpan {
  readonly offset: number;
  readonly length: number;
  readonly line: number;
  readonly column: number;
}

export type TokenKind = "identifier" | "keyword" | "string" | "literal" | "address" | "pragma" | "operator" | "invalid";

export interface StToken extends SourceSpan {
  readonly kind: TokenKind;
  readonly text: string;
  readonly upper: string;
  readonly lower: string;
  readonly conditional: boolean;
}

export interface StDiagnostic extends SourceSpan {
  readonly reason: "unsupported_syntax";
  readonly message: string;
}

export const builtinTypes: ReadonlySet<string> = new Set(
  ("BOOL BYTE WORD DWORD LWORD SINT USINT INT UINT DINT UDINT LINT ULINT REAL LREAL " +
    "STRING WSTRING CHAR WCHAR TIME LTIME DATE LDATE TIME_OF_DAY TOD LTOD LTIME_OF_DAY " +
    "DATE_AND_TIME DT LDT LDATE_AND_TIME PVOID BIT ANY ANY_BIT ANY_NUM ANY_INT ANY_REAL ANY_STRING").split(" "),
);

const keywords = new Set([
  ...builtinTypes,
  ...("PROGRAM FUNCTION_BLOCK FUNCTION METHOD ACTION PROPERTY INTERFACE TYPE END_TYPE STRUCT END_STRUCT " +
    "UNION END_UNION EXTENDS IMPLEMENTS FINAL ABSTRACT PUBLIC PRIVATE PROTECTED INTERNAL OVERRIDE " +
    "VAR VAR_INPUT VAR_OUTPUT VAR_IN_OUT VAR_TEMP VAR_STAT VAR_INST VAR_GLOBAL VAR_EXTERNAL VAR_CONSTANT " +
    "END_VAR RETAIN PERSISTENT CONSTANT NON_RETAIN READ_ONLY READ_WRITE AT ARRAY OF POINTER REFERENCE TO REF_TO " +
    "IF THEN ELSIF ELSE END_IF CASE END_CASE FOR BY DO END_FOR WHILE END_WHILE REPEAT UNTIL END_REPEAT " +
    "RETURN EXIT CONTINUE AND OR XOR NOT MOD TRUE FALSE NULL THIS SUPER ADR SIZEOF XSIZEOF " +
    "END_PROGRAM END_FUNCTION END_FUNCTION_BLOCK END_METHOD END_ACTION END_PROPERTY END_INTERFACE " +
    "__ISVALIDREF __QUERYINTERFACE __QUERYPOINTER __NEW __DELETE").split(" "),
]);

const identifier = /[A-Za-z_][A-Za-z0-9_]*/y;
const number = /(?:(?:[0-9][0-9_]*\.(?!\.)[0-9_]*|\.[0-9][0-9_]*|[0-9][0-9_]*)(?:[Ee][+-]?[0-9][0-9_]*)?)/y;
const based = /(?:2#[01][01_]*|8#[0-7][0-7_]*|16#[0-9A-F][0-9A-F_]*)/iy;
const address = /%[IQM](?:[XBWDL])?(?:\*|[0-9]+(?:\.[0-9]+)*)/iy;
const temporalType = /^(?:T|LT|TIME|LTIME|D|LD|DATE|LDATE|TOD|LTOD|TIME_OF_DAY|LTIME_OF_DAY|DT|LDT|DATE_AND_TIME|LDATE_AND_TIME)$/i;
const typedValue = /[+-]?(?:(?:2|8|16)#[A-Za-z0-9_]+|(?:TRUE|FALSE)\b|(?:[0-9][0-9_]*(?:\.(?!\.)[0-9_]*)?|\.[0-9][0-9_]*)(?:E[+-]?[0-9][0-9_]*)?)/iy;
const durationType = /^(?:T|LT|TIME|LTIME)$/i;
const durationValue = /[+-]?(?:[0-9][0-9_]*(?:\.[0-9][0-9_]*)?(?:MS|US|NS|D|H|M|S)_?)+/iy;
const dateType = /^(?:D|LD|DATE|LDATE)$/i;
const dateValue = /[0-9]{4}-[0-9]{1,2}-[0-9]{1,2}/y;
const dateTimeType = /^(?:DT|LDT|DATE_AND_TIME|LDATE_AND_TIME)$/i;
const dateTimeValue = /[0-9]{4}-[0-9]{1,2}-[0-9]{1,2}-[0-9]{1,2}:[0-9]{1,2}:[0-9]{1,2}(?:\.[0-9]+)?/y;
const clockValue = /[0-9]{1,2}:[0-9]{1,2}:[0-9]{1,2}(?:\.[0-9]+)?/y;
const punctuation = /(?:REF=|:=|=>|\.\.|<>|<=|>=|\*\*|[.^()[\],;:=<>+\-*/&])/iy;
const validEscape = /^(?:['"$NLRT]|[0-9A-F]{2})/i;

export function lexSt(source: string): {
  readonly tokens: readonly StToken[];
  readonly diagnostics: readonly StDiagnostic[];
  readonly hasConditionalPragmas: boolean;
} {
  const tokens: StToken[] = [];
  const diagnostics: StDiagnostic[] = [];
  const conditions: StToken[] = [];
  let hasConditionalPragmas = false;
  let offset = 0;
  let line = 1;
  let column = 1;

  function advance(end: number): void {
    while (offset < end) {
      const char = source[offset++]!;
      if (char === "\r" || (char === "\n" && source[offset - 2] !== "\r")) {
        line++;
        column = 1;
      } else if (char !== "\n") {
        column++;
      }
    }
  }

  function match(pattern: RegExp, start = offset): string | undefined {
    pattern.lastIndex = start;
    return pattern.exec(source)?.[0];
  }

  function emit(kind: TokenKind, end: number, message?: string): StToken {
    const text = source.slice(offset, end);
    const token = { kind, text, upper: text.toUpperCase(), lower: text.toLowerCase(),
      offset, length: text.length, line, column, conditional: conditions.length > 0 };
    tokens.push(token);
    if (message) diagnostics.push({ offset, length: text.length, line, column, reason: "unsupported_syntax", message });
    advance(end);
    return token;
  }

  function stringEnd(start: number): { end: number; message?: string } {
    const quote = source[start];
    let message: string | undefined;
    let end = start + 1;
    while (end < source.length && !/[\r\n]/.test(source[end]!)) {
      const char = source[end++]!;
      if (char === quote) return message ? { end, message } : { end };
      if (char !== "$") continue;
      const escape = validEscape.exec(source.slice(end, end + 2))?.[0];
      if (escape) end += escape.length;
      else message = "Invalid string escape";
    }
    return { end, message: "Unterminated string literal" };
  }

  function pragmaEnd(start: number): number {
    for (let end = start + 1; end < source.length;) {
      const char = source[end]!;
      if (char === "}") return end + 1;
      if (char === "'" || char === '"') {
        const quoted = stringEnd(end);
        if (quoted.message === "Unterminated string literal") return -1;
        end = quoted.end;
      } else {
        end++;
      }
    }
    return -1;
  }

  function typedEnd(start: number, type: string): { end: number; message?: string } {
    if (source[start] === "'" || source[start] === '"') return stringEnd(start);
    const pattern = durationType.test(type) ? durationValue : dateType.test(type) ? dateValue
      : dateTimeType.test(type) ? dateTimeValue : temporalType.test(type) ? clockValue : typedValue;
    const value = match(pattern, start);
    const end = start + (value?.length ?? 0);
    if (!value || /[A-Za-z0-9_#]/.test(source[end] ?? "") ||
        (value.includes("#") && match(based, start + (/^[+-]/.test(value) ? 1 : 0))?.length !== value.replace(/^[+-]/, "").length)) {
      return { end: end + (match(/[A-Za-z0-9_#]+/y, end)?.length ?? 0), message: "Malformed typed literal" };
    }
    return { end };
  }

  while (offset < source.length) {
    const char = source[offset]!;
    const pair = source.slice(offset, offset + 2);
    if (/\s/.test(char)) {
      advance(offset + 1);
    } else if (pair === "//") {
      advance(offset + (match(/[^\r\n]*/y)?.length ?? 2));
    } else if (pair === "(*") {
      let end = offset + 2;
      let depth = 1;
      while (end < source.length && depth > 0) {
        const next = source.slice(end, end + 2);
        if (next === "(*") { depth++; end += 2; }
        else if (next === "*)") { depth--; end += 2; }
        else end++;
      }
      if (depth) emit("invalid", end, "Unterminated block comment");
      else advance(end);
    } else if (char === "'" || char === '"') {
      const { end, message } = stringEnd(offset);
      emit(message ? "invalid" : "string", end, message);
    } else if (char === "{") {
      const end = pragmaEnd(offset);
      if (end === -1) {
        emit("invalid", source.length, "Unterminated pragma");
        continue;
      }
      const directive = /^\{\s*(IF|ELSIF|ELSE|END_IF)\b/i.exec(source.slice(offset, end))?.[1]?.toUpperCase();
      const token = emit("pragma", end, directive && directive !== "IF" && conditions.length === 0
        ? "Unmatched conditional pragma" : undefined);
      if (directive) hasConditionalPragmas = true;
      if (directive === "IF") conditions.push(token);
      if (directive === "END_IF") conditions.pop();
    } else if (char === "%") {
      const value = match(address);
      emit(value ? "address" : "invalid", offset + (value?.length ?? 1), value ? undefined : "Malformed direct address");
    } else if (source.slice(offset, offset + 4).toUpperCase() === "REF=") {
      emit("operator", offset + 4);
    } else {
      const word = match(identifier);
      if (word) {
        const end = offset + word.length;
        if (source[end] === "#" && (builtinTypes.has(word.toUpperCase()) || temporalType.test(word))) {
          const literal = typedEnd(end + 1, word);
          emit(literal.message ? "invalid" : "literal", literal.end, literal.message);
        } else if (source[end] === "#") {
          const suffix = match(/[A-Za-z0-9_#]+/y, end + 1);
          emit("invalid", end + 1 + (suffix?.length ?? 0), "Unsupported typed literal");
        } else {
          emit(keywords.has(word.toUpperCase()) ? "keyword" : "identifier", end);
        }
        continue;
      }

      const numeric = match(number);
      if (numeric) {
        const end = offset + numeric.length;
        const literal = source[end] === "#" ? match(based) : numeric;
        const literalEnd = offset + (literal?.length ?? numeric.length);
        const suffix = match(/[A-Za-z0-9_#]+/y, literalEnd);
        const malformed = literal === undefined || suffix !== undefined;
        emit(malformed ? "invalid" : "literal", literalEnd + (suffix?.length ?? 0), malformed ? "Malformed numeric literal" : undefined);
        continue;
      }

      const operator = match(punctuation);
      emit(operator ? "operator" : "invalid", offset + (operator?.length ?? 1), operator ? undefined : "Unexpected character");
    }
  }

  for (const { offset, length, line, column } of conditions) {
    diagnostics.push({ offset, length, line, column, reason: "unsupported_syntax", message: "Unterminated conditional pragma" });
  }
  return { tokens, diagnostics, hasConditionalPragmas };
}
