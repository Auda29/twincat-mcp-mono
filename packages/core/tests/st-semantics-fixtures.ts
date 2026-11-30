import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach } from "vitest";
import { EngineeringService } from "../src/index.js";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

export function fixture() {
  const root = mkdtempSync(join(tmpdir(), "twincat-st-index-"));
  roots.push(root);
  const write = (name: string, contents: string | Buffer): string => {
    const file = join(root, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, contents);
    return file;
  };
  const manifest = (names: string[], file = "Test.plcproj"): string => write(file, "<Project><ItemGroup>" +
    names.map(name => '<Compile Include="' + name + '"/>').join("") + "</ItemGroup></Project>");
  const service = (paths: string[]) => new EngineeringService({
    enabled: true, backend: "configuredProjectFiles", projectFiles: paths.map(path => ({ path })),
  });
  return { write, manifest, service };
}

const cdata = (text: string) => "<![CDATA[" + text + "]]>";
export const declaration = (text: string) => "<Declaration>" + cdata(text) + "</Declaration>";
const implementation = (text: string) => "<Implementation><ST>" + cdata(text) + "</ST></Implementation>";
export const object = (tag: string, name: string, content: string) => '<TcPlcObject><' + tag + ' Name="' + name + '" Id="id-' +
  name + '">' + content + "</" + tag + "></TcPlcObject>";
export const pou = (name: string, decl: string, body = "", members = "") =>
  object("POU", name, declaration(decl) + (body ? implementation(body) : "") + members);
export const member = (tag: string, name: string, decl: string, body = "") =>
  '<' + tag + ' Name="' + name + '" Id="id-' + name + '">' + declaration(decl) +
  (body ? implementation(body) : "") + "</" + tag + ">";
