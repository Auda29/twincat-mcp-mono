import { basename, extname } from "node:path";
import { XMLParser, XMLValidator } from "fast-xml-parser";
import { lexSt } from "./lexer.js";

export type SourceKind = "program" | "functionBlock" | "function" | "gvl" | "dut_struct" | "dut_enum" |
  "dut_union" | "dut_alias" | "interface" | "method" | "action" | "property" | "property_get" | "property_set";
export type SectionKind = "declaration" | "implementation";

export interface SourceSection extends ReturnType<typeof lexSt> {
  readonly kind: SectionKind;
  readonly text: string;
}

export interface SourceUnit {
  readonly key: string;
  readonly ownerKey: string | undefined;
  readonly name: string;
  readonly qualifiedName: string;
  readonly kind: SourceKind;
  readonly sourceFile: string;
  readonly fileDigestSha256: string;
  readonly objectId: string;
  readonly ownerObjectId: string | undefined;
  readonly accessor: "get" | "set" | undefined;
  readonly declaration: SourceSection | undefined;
  readonly implementation: SourceSection | undefined;
}

export interface NonStSkipped {
  readonly objectId: string;
  readonly qualifiedName: string;
  readonly kind: SourceKind;
  readonly sourceFile: string;
  readonly reason: "non_st_body";
  readonly language?: string;
}

interface XmlPart {
  readonly [tag: string]: XmlPart[] | Record<string, string> | string;
}

const ordered = new XMLParser({
  preserveOrder: true, ignoreAttributes: false, attributeNamePrefix: "",
  trimValues: false, parseTagValue: false, processEntities: false, cdataPropName: "#cdata",
});
const entityValues: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const graphical = /^(?:NWLst|FBD|LD|CFC|SFC|Ladder|FunctionBlockDiagram)$/i;

export function decodeProjectXml(bytes: Buffer): string {
  const signature = bytes.subarray(0, 4).toString("hex");
  const encoding = signature.startsWith("fffe") || /^(?:[0-9a-f]{2}00){2}$/.test(signature) ? "utf-16le"
    : signature.startsWith("feff") || /^(?:00[0-9a-f]{2}){2}$/.test(signature) ? "utf-16be" : "utf-8";
  const xml = new TextDecoder(encoding, { fatal: true }).decode(bytes);
  if (/<!(?:DOCTYPE|ENTITY)\b/i.test(xml.replace(/<!\[CDATA\[[\s\S]*?\]\]>|<!--[\s\S]*?-->/g, ""))) {
    throw new Error("XML document type and entity declarations are unsupported");
  }
  const validation = XMLValidator.validate(xml);
  if (validation !== true) throw new Error(validation.err.msg);
  return xml;
}

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#[0-9]+|amp|lt|gt|quot|apos);/gi, (entity: string, key: string) => {
    if (!key.startsWith("#")) return entityValues[key] ?? entity;
    const hex = key[1]?.toLowerCase() === "x";
    const code = Number.parseInt(key.slice(hex ? 2 : 1), hex ? 16 : 10);
    if (code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) throw new Error("Invalid XML character reference");
    return String.fromCodePoint(code);
  });
}

function children(part: XmlPart, tag: string): XmlPart[] {
  const content = part[tag];
  return Array.isArray(content) ? content : [];
}

function elementName(part: XmlPart): string {
  return Object.keys(part).find(key => !key.startsWith(":")) ?? "";
}

function attribute(part: XmlPart, name: string): string | undefined {
  const attributes = part[":@"];
  if (!attributes || typeof attributes === "string" || Array.isArray(attributes)) return undefined;
  const value = attributes[name];
  return value === undefined ? undefined : decodeEntities(value);
}

function classify(tag: string, tokens: SourceSection["tokens"]): SourceKind | undefined {
  switch (tag) {
    case "method": return "method";
    case "action": return "action";
    case "property": return "property";
    case "get": return "property_get";
    case "set": return "property_set";
    case "itf":
    case "interface": return "interface";
    case "gvl": return "gvl";
    case "dut": {
      const colon = tokens.findIndex(token => token.upper === ":");
      switch (tokens[colon + 1]?.upper) {
        case "STRUCT": return "dut_struct";
        case "UNION": return "dut_union";
        case "(": return "dut_enum";
        default: return "dut_alias";
      }
    }
    case "pou": {
      switch (tokens.find(token => token.kind !== "pragma")?.upper) {
        case "PROGRAM": return "program";
        case "FUNCTION_BLOCK": return "functionBlock";
        case "FUNCTION": return "function";
        case "INTERFACE": return "interface";
        default: return undefined;
      }
    }
    default: return undefined;
  }
}

const topElements = new Set(["pou", "gvl", "dut", "itf", "interface", "method", "action", "property"]);
const memberElements = new Set(["method", "action", "property"]);

export function readSourceUnits(xml: string, sourceFile: string, fileDigestSha256: string): {
  readonly units: readonly SourceUnit[];
  readonly nonStSkipped: readonly NonStSkipped[];
  readonly unsupportedObjects: readonly string[];
} {
  // The XML parser normalizes carriage returns even inside CDATA.
  let marker = "\uE000\uE001";
  while (xml.includes(marker)) marker += "\uE001";
  const restore = (text: string): string => text.replaceAll(marker, "\r");
  const markupOrText = /<!\[CDATA\[[\s\S]*?\]\]>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<(?:[^"'<>]|"[^"]*"|'[^']*')*>|[^<]+/g;
  const preserved = xml.replace(markupOrText, segment =>
    segment.startsWith("<") && !segment.startsWith("<![CDATA[") ? segment : segment.replaceAll("\r", marker));
  const document = ordered.parse(preserved) as XmlPart[];
  const units: SourceUnit[] = [];
  const nonStSkipped: NonStSkipped[] = [];
  const unsupportedObjects: string[] = [];
  const fileName = basename(sourceFile, extname(sourceFile));

  function textOf(parts: XmlPart[]): string {
    return parts.map(part => {
      if (typeof part["#text"] === "string") return decodeEntities(restore(part["#text"]));
      return children(part, "#cdata").map(node => typeof node["#text"] === "string" ? restore(node["#text"]) : "").join("");
    }).join("");
  }

  function section(node: XmlPart | undefined, tag: string, kind: SectionKind): SourceSection | undefined {
    if (!node) return undefined;
    const text = textOf(children(node, tag));
    return { kind, text, ...lexSt(text) };
  }

  function visitObject(node: XmlPart, owner?: SourceUnit): void {
    const tag = elementName(node);
    const content = children(node, tag);
    const declaration = section(content.find(part => "Declaration" in part), "Declaration", "declaration");
    const kind = classify(tag.toLowerCase(), declaration?.tokens ?? []);
    const accessor = kind === "property_get" ? "get" : kind === "property_set" ? "set" : undefined;
    const name = accessor === "get" ? "Get" : accessor === "set" ? "Set" : attribute(node, "Name") ?? fileName;
    const qualifiedName = owner ? owner.qualifiedName + "." + name : name;
    if (!kind) {
      unsupportedObjects.push(qualifiedName);
      return;
    }

    const key = JSON.stringify([sourceFile, units.length]);
    const impl = content.find(part => "Implementation" in part);
    const bodies = impl ? children(impl, "Implementation") : [];
    const implementation = section(bodies.find(part => "ST" in part), "ST", "implementation");
    const objectId = attribute(node, "Id") ?? JSON.stringify([sourceFile, qualifiedName, kind]);
    const unit: SourceUnit = { key, ownerKey: owner?.key, kind, name, qualifiedName, objectId, ownerObjectId: owner?.objectId,
      sourceFile, fileDigestSha256, accessor, declaration, implementation };
    units.push(unit);

    const language = bodies.map(elementName).find(value => graphical.test(value));
    if (impl && (!implementation || language)) {
      nonStSkipped.push({ objectId, qualifiedName, kind, sourceFile, reason: "non_st_body", ...(language ? { language } : {}) });
    }

    const accepted = kind === "property" ? new Set(["get", "set"]) : memberElements;
    function visitMembers(parts: XmlPart[]): void {
      for (const part of parts) {
        const element = elementName(part);
        if (accepted.has(element.toLowerCase())) visitObject(part, unit);
        else if (/^(?:Methods|Actions|Properties|Members|Accessors)$/i.test(element)) visitMembers(children(part, element));
      }
    }
    visitMembers(content);
  }

  for (const part of document) {
    const tag = elementName(part);
    const objects = tag === "TcPlcObject" ? children(part, tag) : [part];
    for (const node of objects) {
      if (topElements.has(elementName(node).toLowerCase())) visitObject(node);
    }
  }
  return { units, nonStSkipped, unsupportedObjects };
}
