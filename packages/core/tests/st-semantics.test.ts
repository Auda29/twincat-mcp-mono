import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SemanticIndex, UsageKind } from "../src/index.js";
import * as lexer from "../src/st-semantics/lexer.js";

import { declaration, fixture, member, object, pou } from "./st-semantics-fixtures.js";

afterEach(() => vi.restoreAllMocks());

function symbol(index: SemanticIndex, name: string) {
  const found = index.symbols.filter(candidate => candidate.qualifiedName === name);
  expect(found, name).toHaveLength(1);
  return found[0]!;
}

function usages(index: SemanticIndex, name: string, kind?: UsageKind) {
  const { symbolId } = symbol(index, name);
  return index.references.filter(ref => ref.confidence === "exact_semantic" && ref.symbolId === symbolId &&
    (kind ? ref.usageKind === kind : ref.usageKind !== "declaration"));
}

function edges(index: SemanticIndex, caller: string, callee: string) {
  return index.callees.get(symbol(index, caller).symbolId)?.filter(edge => edge.symbolId === symbol(index, callee).symbolId) ?? [];
}

describe("saved TwinCAT ST semantic index", () => {
  it("preserves raw file digests, mixed text and CDATA, exact positions and separate accessor sources", () => {
    const { write, manifest, service } = fixture();
    const getDecl = "\r\n  VAR\r\n getterLocal : INT;\r\nEND_VAR\r\n";
    const setDecl = "\n VAR\rsetterLocal : INT;\n END_VAR";
    const getter = member("Get", "Get", getDecl, "\r\n  Value := getterLocal;");
    const setter = member("Set", "Set", setDecl, "\n  setterLocal := Value;");
    const xml = '<?xml version="1.0" encoding="UTF-16"?>\r\n' +
      '<TcPlcObject><POU\r\n Name="Device" Id="device"><Declaration>\r\n  FUNCTION_BLOCK Device\r\n' +
      '<![CDATA[VAR x : INT; END_VAR]]>&#13;&#10;</Declaration><Implementation>\r<ST>\r\n  x := 1 &lt; 2;\r\n</ST>' +
      '</Implementation>' + member("Property", "Value", "PROPERTY Value : INT", "").
        replace("</Property>", getter + setter + "</Property>") + '</POU></TcPlcObject>';
    const bytes = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(xml, "utf16le")]);
    write("Device.TcPOU", bytes);
    const index = service([manifest(["Device.TcPOU"])]).plcSemanticIndex();
    const units = index.units.map(({ unit }) => unit);
    expect(units.map(unit => [unit.kind, unit.qualifiedName])).toEqual([
      ["functionBlock", "Device"], ["property", "Device.Value"], ["property_get", "Device.Value.Get"],
      ["property_set", "Device.Value.Set"],
    ]);
    expect(units[0]?.declaration?.text).toBe("\r\n  FUNCTION_BLOCK Device\r\nVAR x : INT; END_VAR\r\n");
    expect(units[0]?.implementation?.text).toBe("\r\n  x := 1 < 2;\r\n");
    expect(units[0]?.fileDigestSha256).toBe(createHash("sha256").update(bytes).digest("hex"));
    expect(units[2]).toMatchObject({ objectId: "id-Get", ownerObjectId: "id-Value", accessor: "get" });
    expect(units[3]?.accessor).toBe("set");
    expect(units[2]?.declaration?.text).toBe(getDecl);
    expect(units[3]?.declaration?.text).toBe(setDecl);
    expect(symbol(index, "Device").site.span).toMatchObject({ line: 2, column: 18 });
    expect(symbol(index, "Device.Value.Get.getterLocal").site.span).toMatchObject({ line: 3, column: 2 });
    expect(symbol(index, "Device.Value.Set.setterLocal").site.span).toMatchObject({ line: 3, column: 1 });
    expect(usages(index, "Device.x", "write")[0]?.span).toMatchObject({ line: 2, column: 3 });
    expect(edges(index, "Device.Value.Get", "Device.Value.Set")).toEqual([]);
  });

  it.each(["FBD", "LD", "CFC", "SFC", "NWLst", "Ladder", "FunctionBlockDiagram", "CustomBody"])(
    "indexes the declaration of a %s body and includes partial coverage",
    language => {
      const { write, manifest, service } = fixture();
      write("Program.TcPOU", object("POU", "Graph", declaration("PROGRAM Graph\nVAR signal : BOOL; END_VAR") +
        "<Implementation><" + language + "><Expression>signal</Expression></" + language + "></Implementation>"));
      const index = service([manifest(["Program.TcPOU"])]).plcSemanticIndex();
      expect(symbol(index, "Graph.signal").site.span).toMatchObject({ line: 2, column: 5 });
      expect(usages(index, "Graph.signal")).toEqual([]);
      expect(index.coverage.status).toBe("partial");
      expect(index.coverage.nonStSkipped).toEqual([expect.objectContaining({
        objectId: "id-Graph", qualifiedName: "Graph", kind: "program", reason: "non_st_body",
        ...(language === "CustomBody" ? {} : { language }),
      })]);
    },
  );

  it("lexes nested comments, raw literals, pragmas and operators without leaking names", () => {
    const source = "  (* outer (* inner *) tail *)\r\n// never\r\n{attribute 'qualified_only'}\r" +
      "  MiX := 'a$'hidden$$$N$41' + \"b$\"hidden$T$L$R\"; {IF defined(foo)} " +
      "T#10ms-TIME#2s INT#5 INT#16#FF 16#FF 2#1010 2.5e-3 1..2 REF= ^ => {ELSE} Lo {END_IF}";
    const { tokens, diagnostics, hasConditionalPragmas } = lexer.lexSt(source);
    expect(diagnostics).toEqual([]);
    expect(hasConditionalPragmas).toBe(true);
    expect(tokens.filter(token => token.kind === "identifier").map(token => token.text)).toEqual(["MiX", "Lo"]);
    expect(tokens.find(token => token.text === "MiX")).toMatchObject({ line: 4, column: 3, upper: "MIX", lower: "mix" });
    expect(tokens.find(token => token.text === "Lo")?.conditional).toBe(true);
    expect(tokens.filter(token => token.kind === "literal").map(token => token.text)).toEqual([
      "T#10ms", "TIME#2s", "INT#5", "INT#16#FF", "16#FF", "2#1010", "2.5e-3", "1", "2",
    ]);
    expect(tokens.filter(token => token.kind === "operator").map(token => token.text)).toEqual(
      [":=", "+", ";", "-", "..", "REF=", "^", "=>"],
    );
    expect(lexer.lexSt("'unterminated\n{IF X} 2#2 @ (* nested").diagnostics.map(item => item.reason)).toEqual(
      Array.from({ length: 5 }, () => "unsupported_syntax"),
    );
  });

  it("binds method locals, POU members and globals without crossing unrelated scopes", () => {
    const { write, manifest, service } = fixture();
    write("A.TcPOU", pou("A", "FUNCTION_BLOCK A\nVAR bEnable : BOOL; END_VAR", "bEnable := FALSE;",
      member("Method", "M1", "METHOD M1\nVAR bEnable : BOOL; END_VAR", "bEnable := NOT bEnable;") +
      member("Method", "M2", "METHOD M2\nVAR bEnable : BOOL; END_VAR", "bEnable := NOT bEnable;") +
      member("Action", "Reset", "", "bEnable := FALSE;")));
    write("B.TcPOU", pou("B", "PROGRAM B\nVAR bEnable : BOOL; END_VAR", "bEnable := NOT bEnable;"));
    const index = service([manifest(["A.TcPOU", "B.TcPOU"])]).plcSemanticIndex();
    expect(new Set(["A.bEnable", "A.M1.bEnable", "A.M2.bEnable", "B.bEnable"].map(name => symbol(index, name).symbolId)).size).toBe(4);
    for (const owner of ["A.M1", "A.M2", "B"]) {
      expect(usages(index, owner + ".bEnable").map(ref => [ref.fromSymbolId, ref.usageKind])).toEqual(
        [[symbol(index, owner).symbolId, "write"], [symbol(index, owner).symbolId, "read"]],
      );
    }
    expect(usages(index, "A.bEnable").map(ref => ref.fromSymbolId)).toEqual(
      [symbol(index, "A").symbolId, symbol(index, "A.Reset").symbolId],
    );
    expect(index.coverage.status).toBe("complete");
  });

  it("enforces qualified-only GVL and enum scope and reports ambiguous and conditional candidates", () => {
    const { write, manifest, service } = fixture();
    write("Open.TcGVL", object("GVL", "Open", declaration("VAR_GLOBAL CONSTANT visible, clash : INT; END_VAR")));
    write("Other.TcGVL", object("GVL", "Other", declaration("VAR_GLOBAL clash : INT; END_VAR")));
    write("Closed.TcGVL", object("GVL", "Closed", declaration("{attribute 'qualified_only'}\nVAR_GLOBAL secret : INT; END_VAR")));
    write("E_Mode.TcDUT", object("DUT", "E_Mode", declaration("{attribute 'qualified_only'}\nTYPE E_Mode : (Auto, Manual := 2); END_TYPE")));
    write("E_State.TcDUT", object("DUT", "E_State", declaration("TYPE E_State : (Idle, Running); END_TYPE")));
    write("P.TcPOU", pou("P", "PROGRAM P\nVAR x : INT; END_VAR",
      "x := visible + Open.visible + Closed.secret + secret + E_Mode.Auto + Auto + Idle + clash;\n" +
      "{IF defined(X)} x := visible; {ELSE} x := visible; {END_IF}\n" +
      "x := LibraryFunction();"));
    const index = service([manifest(["Open.TcGVL", "Other.TcGVL", "Closed.TcGVL", "E_Mode.TcDUT", "E_State.TcDUT", "P.TcPOU"])]).plcSemanticIndex();
    expect(usages(index, "Open.visible", "read")).toHaveLength(2);
    expect(usages(index, "Closed.secret", "read")).toHaveLength(1);
    expect(usages(index, "E_Mode.Auto", "read")).toHaveLength(1);
    expect(usages(index, "E_State.Idle", "read")).toHaveLength(1);
    expect(index.coverage.hasConditionalPragmas).toBe(true);
    expect(index.coverage.unresolved).toEqual(expect.arrayContaining([
      expect.objectContaining({ spelling: "clash", confidence: "ambiguous", candidateIds: [
        symbol(index, "Open.clash").symbolId, symbol(index, "Other.clash").symbolId,
      ] }),
      expect.objectContaining({ spelling: "visible", reason: "conditional_pragma" }),
      expect.objectContaining({ spelling: "secret", reason: "unknown_symbol" }),
      expect.objectContaining({ spelling: "Auto", reason: "unknown_symbol" }),
      expect.objectContaining({ spelling: "LibraryFunction", reason: "external_library" }),
    ]));
  });

  it("uses the explicit global scope operator even when a POU variable shadows the name", () => {
    const { write, manifest, service } = fixture();
    write("G.TcGVL", object("GVL", "G", declaration("VAR_GLOBAL x : BOOL; END_VAR")));
    write("Other.TcGVL", object("GVL", "Other", declaration("VAR_GLOBAL x : BOOL; END_VAR")));
    write("Main.TcPOU", pou("Main", "PROGRAM Main\nVAR x, y : BOOL; END_VAR", ".x := TRUE;\ny := .x;"));
    const plc = manifest(["Main.TcPOU", "G.TcGVL"]);
    const engineering = service([plc]);
    const index = engineering.plcSemanticIndex();
    expect(usages(index, "G.x", "write")).toHaveLength(1);
    expect(usages(index, "G.x", "read")).toHaveLength(1);
    expect(usages(index, "Main.x")).toEqual([]);

    manifest(["Main.TcPOU", "G.TcGVL", "Other.TcGVL"]);
    const ambiguous = engineering.plcSemanticIndex();
    const refs = ambiguous.coverage.unresolved.filter(ref => ref.spelling === "x");
    const candidateIds = ["G.x", "Other.x"].map(name => symbol(ambiguous, name).symbolId);
    expect(refs).toMatchObject([
      { usageKind: "write", confidence: "ambiguous", candidateIds },
      { usageKind: "read", confidence: "ambiguous", candidateIds },
    ]);
  });

  it("keeps unsupported receivers and their chained members out of lexical scope", () => {
    const { write, manifest, service } = fixture();
    const run = member("Method", "Run", "METHOD Run");
    write("Device.TcPOU", pou("Device", "FUNCTION_BLOCK Device", "", run));
    write("Main.TcPOU", pou("Main", "PROGRAM Main\nVAR fb : Device; local : BOOL; END_VAR",
      "fb.Run();\n(fb).Run().Run();\n(1).Run();\nTRUE.Run();\n16#1.Run();\n(fb).Unknown^.local := TRUE;", run));
    const index = service([manifest(["Device.TcPOU", "Main.TcPOU"])]).plcSemanticIndex();
    expect(edges(index, "Main", "Device.Run")).toHaveLength(1);
    expect(edges(index, "Main", "Main.Run")).toEqual([]);
    expect(usages(index, "Main.local")).toEqual([]);
    expect(index.coverage.unresolved).toContainEqual(expect.objectContaining({
      spelling: "local", confidence: "unresolved", reason: "unsupported_syntax", usageKind: "write",
    }));
    const refs = index.coverage.unresolved.filter(ref => ref.spelling === "Run");
    expect(refs).toHaveLength(5);
    for (const ref of refs) expect(ref).toMatchObject({
      confidence: "unresolved", reason: "unsupported_syntax", usageKind: "call",
    });
  });

  it("calls function blocks through instances and rejects bare FB type invocations", () => {
    const { write, manifest, service } = fixture();
    write("Device.TcPOU", pou("Device", "FUNCTION_BLOCK Device"));
    write("Main.TcPOU", pou("Main", "PROGRAM Main\nVAR fb : Device; END_VAR", "fb();\nDevice();"));
    const index = service([manifest(["Device.TcPOU", "Main.TcPOU"])]).plcSemanticIndex();
    expect(edges(index, "Main", "Device")).toMatchObject([{ spelling: "fb" }]);
    expect(index.coverage.unresolved).toContainEqual(expect.objectContaining({
      spelling: "Device", confidence: "unresolved", reason: "unsupported_syntax", usageKind: "call",
    }));
  });

  it("binds inheritance, interface declarations and dynamic dispatch independently", () => {
    const { write, manifest, service } = fixture();
    write("Base.TcPOU", pou("Base", "FUNCTION_BLOCK ABSTRACT Base\nVAR enabled : BOOL; END_VAR", "",
      member("Method", "Tick", "METHOD PROTECTED Tick", "enabled := TRUE;")));
    write("IBase.TcIO", object("Itf", "IBase", declaration("INTERFACE IBase") + member("Method", "Run", "METHOD Run : BOOL")));
    write("IChild.TcIO", object("Itf", "IChild", declaration("INTERFACE IChild EXTENDS IBase")));
    write("Derived.TcPOU", pou("Derived", "FUNCTION_BLOCK FINAL Derived EXTENDS Base IMPLEMENTS IChild\nVAR peer : IChild; END_VAR",
      "THIS^.enabled := TRUE;\nSUPER^.Tick();\npeer.Run();\nRun();",
      member("Method", "Run", "METHOD PUBLIC Run : BOOL", "Run := enabled;")));
    const index = service([manifest(["Base.TcPOU", "IBase.TcIO", "IChild.TcIO", "Derived.TcPOU"])]).plcSemanticIndex();
    expect(usages(index, "Base", "type_ref")).toHaveLength(1);
    expect(usages(index, "IBase", "type_ref")).toHaveLength(1);
    expect(usages(index, "IChild", "type_ref")).toHaveLength(2);
    expect(usages(index, "Base.enabled", "write")).toHaveLength(2);
    expect(edges(index, "Derived", "Base.Tick")).toHaveLength(1);
    expect(edges(index, "Derived", "IBase.Run")).toHaveLength(1);
    expect(edges(index, "Derived", "Derived.Run")).toHaveLength(1);
    expect(index.coverage.unresolved).toContainEqual(expect.objectContaining({
      spelling: "Run", usageKind: "call", confidence: "unresolved", reason: "dynamic_dispatch",
    }));
  });

  it("tracks function, PRG, FB, method, action, named input/output and property calls", () => {
    const { write, manifest, service } = fixture();
    const accessors = member("Get", "Get", "", "Value := bDone;") + member("Set", "Set", "", "bDone := Value;");
    write("Cylinder.TcPOU", pou("Cylinder", "FUNCTION_BLOCK Cylinder\nVAR_INPUT bEnable : BOOL; END_VAR\nVAR_OUTPUT bDone : BOOL; END_VAR",
      "ActReset();", member("Method", "Extend", "METHOD Extend") + member("Action", "ActReset", "", "bDone := FALSE;") +
      member("Property", "Value", "PROPERTY Value : BOOL").replace("</Property>", accessors + "</Property>")));
    write("Calc.TcPOU", pou("Calc", "FUNCTION Calc : BOOL\nVAR_INPUT input : BOOL; END_VAR", "Calc := input;"));
    write("Sub.TcPOU", pou("Sub", "PROGRAM Sub"));
    write("Main.TcPOU", pou("Main", "PROGRAM Main\nVAR fb : Cylinder(bEnable := x); x, y : BOOL; END_VAR",
      "fb(bEnable := Calc(input := x), bDone => y);\nfb.Extend();\nfb.ActReset();\nSub();\nx := fb.Value;\nfb.Value := y;"));
    const index = service([manifest(["Cylinder.TcPOU", "Calc.TcPOU", "Sub.TcPOU", "Main.TcPOU"])]).plcSemanticIndex();
    for (const name of ["Cylinder", "Cylinder.Extend", "Cylinder.ActReset", "Calc", "Sub", "Cylinder.Value.Get", "Cylinder.Value.Set"]) {
      expect(edges(index, "Main", name), name).toHaveLength(1);
    }
    expect(edges(index, "Cylinder", "Cylinder.ActReset")).toHaveLength(1);
    expect(usages(index, "Cylinder.bEnable", "named_argument")).toHaveLength(2);
    expect(usages(index, "Cylinder.bDone", "named_argument")).toHaveLength(1);
    expect(usages(index, "Calc.input", "named_argument")).toHaveLength(1);
    expect(usages(index, "Main.fb", "read")).toHaveLength(5);
    expect(usages(index, "Main.x", "read")).toHaveLength(2);
    expect(usages(index, "Main.y", "write")).toHaveLength(1);
    expect(edges(index, "Cylinder.Value.Get", "Cylinder.Value.Set")).toEqual([]);
    expect(index.coverage.status).toBe("complete");
  });

  it("tracks an explicit receiver's getter inside the same property's getter", () => {
    const { write, manifest, service } = fixture();
    const accessors = member("Get", "Get", "", "Value := peer.Value;") + member("Set", "Set", "");
    write("Device.TcPOU", pou("Device", "FUNCTION_BLOCK Device\nVAR peer : REFERENCE TO Device; END_VAR", "",
      member("Property", "Value", "PROPERTY Value : BOOL").replace("</Property>", accessors + "</Property>")));
    const index = service([manifest(["Device.TcPOU"])]).plcSemanticIndex();
    const getter = symbol(index, "Device.Value.Get").symbolId;
    expect(index.callees.get(getter)).toMatchObject([{
      symbolId: getter, spelling: "Value", usageKind: "call", span: { column: 15 },
    }]);
    expect(usages(index, "Device.Value", "write")).toMatchObject([{ fromSymbolId: getter, span: { column: 1 } }]);
  });

  it("records a named output passed through a pointer dereference as a write", () => {
    const { write, manifest, service } = fixture();
    write("Device.TcPOU", pou("Device", "FUNCTION_BLOCK Device\nVAR_OUTPUT done : BOOL; END_VAR"));
    write("Main.TcPOU", pou("Main", "PROGRAM Main\nVAR d : Device; pOut : POINTER TO BOOL; END_VAR", "d(done => pOut^);"));
    const index = service([manifest(["Device.TcPOU", "Main.TcPOU"])]).plcSemanticIndex();
    expect(usages(index, "Device.done", "named_argument")).toHaveLength(1);
    expect(usages(index, "Main.pOut", "read")).toHaveLength(1);
    expect(index.coverage.unresolved).toMatchObject([{
      spelling: "^", confidence: "unresolved", reason: "pointer_target", usageKind: "write",
    }]);
  });

  it("resolves struct, alias, union and arrays with explicit pointer uncertainty", () => {
    const { write, manifest, service } = fixture();
    write("S.TcDUT", object("DUT", "S", declaration("TYPE S : STRUCT value : INT; END_STRUCT END_TYPE")));
    write("U.TcDUT", object("DUT", "U", declaration("TYPE U : UNION a, b : INT; END_UNION END_TYPE")));
    write("Alias.TcDUT", object("DUT", "Alias", declaration("TYPE Alias : S; END_TYPE")));
    write("Main.TcPOU", pou("Main", "PROGRAM Main\nVAR RETAIN\n" +
      " st : Alias; arr : ARRAY[1..4] OF ARRAY[1..4] OF S; u : U; i : INT := 1;\n" +
      " p : POINTER TO S; ref : REF_TO S; auto : REFERENCE TO S; mapped AT %IX1.0 : BOOL;\n" +
      " label : STRING(80); END_VAR",
      "st.value := arr[i][i].value;\nu.b := st.value;\np := ADR(st);\nref REF= st;\n" +
      "p^.value := i;\nref^.value := i;\nauto.value := i;"));
    const index = service([manifest(["S.TcDUT", "U.TcDUT", "Alias.TcDUT", "Main.TcPOU"])]).plcSemanticIndex();
    expect(usages(index, "S.value", "read")).toHaveLength(2);
    expect(usages(index, "S.value", "write")).toHaveLength(2);
    expect(usages(index, "U.b", "write")).toHaveLength(1);
    expect(usages(index, "Main.st", "address_of")).toHaveLength(1);
    expect(usages(index, "Main.ref", "write")).toHaveLength(1);
    expect(index.coverage.unresolved.filter(ref => ref.confidence === "unresolved" && ref.reason === "pointer_target")).toHaveLength(2);
    expect(index.coverage.diagnostics).toEqual([]);
  });

  it("includes scheduled callers and uniquely bound saved mappings without counting I/O as calls", () => {
    const { write, manifest, service } = fixture();
    write("Main.TcPOU", pou("Main", "PROGRAM Main\nVAR ready AT %Q* : BOOL; END_VAR"));
    write("Cycle.TcTTO", '<TcPlcObject><Task Name="Cycle"><PouCalls><PouCall><Name>Main</Name></PouCall></PouCalls></Task></TcPlcObject>');
    const plc = manifest(["Main.TcPOU", "Cycle.TcTTO"]);
    write("Maps.xti", '<TcSmItem><VarLinks><OwnerA Name="TIPC^Test^Cycle Outputs"><OwnerB Name="TIID^Channel">' +
      '<Link VarA="Main.ready" VarB="Output"/></OwnerB></OwnerA></VarLinks></TcSmItem>');
    const system = write("Machine.tsproj", '<TcSmProject><Project PrjFilePath="Test.plcproj">' +
      '<Tasks><Task Name="Fast" OTCID="#x123"><PouCall Name="Main"/></Task><Task Name="Explicit" Id="221"/></Tasks>' +
      '<Instance Name="PLC"><TaskPouOids><TaskPouOid OTCID="221" PouName="Main"/></TaskPouOids></Instance>' +
      '<Mappings><Link VarA="TIPC^Main.ready" VarB="TIID^Channel"/></Mappings><External File="Maps.xti"/>' +
      '</Project></TcSmProject>');
    const engineering = service([system, plc]);
    const index = engineering.plcSemanticIndex({ project: "Test" });
    expect(index.callers.get(symbol(index, "Main").symbolId)?.map(edge => [edge.usageKind,
      index.symbols.find(candidate => candidate.symbolId === edge.fromSymbolId)?.name])).toEqual([
      ["task_entry", "Cycle"], ["task_entry", "Fast"], ["task_entry", "Explicit"],
    ]);
    expect(usages(index, "Main.ready", "io_mapping")).toHaveLength(2);
    expect(index.callers.has(symbol(index, "Main.ready").symbolId)).toBe(false);
    expect(engineering.plcSemanticIndex({ project: "Machine" }).snapshotId).toBe(index.snapshotId);
  });

  it("uses saved PLC ownership to resolve collisions between projects", () => {
    const { write, manifest, service } = fixture();
    for (const prefix of ["First", "Second"]) {
      write(prefix + "Main.TcPOU", pou("Main", "PROGRAM Main\nVAR ready : BOOL; END_VAR"));
    }
    const first = manifest(["FirstMain.TcPOU"], "First.plcproj");
    const second = manifest(["SecondMain.TcPOU"], "Second.plcproj");
    write("Tasks.xti", '<TcSmItem><Task Name="Fast" Id="11"/></TcSmItem>');
    const system = write("Plant.tsproj", '<TcSmProject><Project PrjFilePath="First.plcproj"><Instance Name="FirstInstance">' +
      '<TaskPouOids><TaskPouOid OTCID="11" ProgramName="Main"/></TaskPouOids></Instance>' +
      '<Task Name="OnlyFirst"><PouCall Name="Main"/></Task></Project><Project PrjFilePath="Second.plcproj"/>' +
      '<Task Name="Unscoped"><PouCall Name="Main"/></Task><External File="Tasks.xti"/>' +
      '<Mappings><Link VarA="TIPC^FirstInstance^Fast Outputs^Main.ready" VarB="TIID^Channel"/>' +
      '<Link VarA="TIPC^UnknownInstance^Fast Outputs^Main.ready" VarB="TIID^Other"/>' +
      '<Link VarA="TIPC^Main.ready" VarB="TIID^Third"/></Mappings></TcSmProject>');
    const engineering = service([first, second, system]);
    const index = engineering.plcSemanticIndex({ project: "Plant" });
    const firstMain = index.symbols.find(entry => entry.qualifiedName === "Main" && entry.projectId.endsWith("first.plcproj"))!;
    const secondMain = index.symbols.find(entry => entry.qualifiedName === "Main" && entry.projectId.endsWith("second.plcproj"))!;
    expect(index.callers.get(firstMain.symbolId)).toHaveLength(2);
    expect(index.callers.has(secondMain.symbolId)).toBe(false);
    expect(index.coverage.unresolved.filter(ref => ref.confidence === "ambiguous")).toHaveLength(2);
    const links = index.references.filter(ref => ref.usageKind === "io_mapping" && ref.confidence === "exact_semantic");
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({ symbolId: index.symbols.find(entry =>
      entry.qualifiedName === "Main.ready" && entry.projectId === firstMain.projectId)?.symbolId });
    const scoped = engineering.plcSemanticIndex({ project: "First" });
    expect(scoped.callers.get(symbol(scoped, "Main").symbolId)).toHaveLength(2);
    expect(usages(scoped, "Main.ready", "io_mapping")).toHaveLength(1);
  });

  it("leaves task entries unresolved when their explicit PLC owner is missing or uncontained", () => {
    const { write, manifest, service } = fixture();
    write("Main.TcPOU", pou("MAIN", "PROGRAM MAIN"));
    const plc = manifest(["Main.TcPOU"]);
    const system = write("Machine.tsproj", '<TcSmProject><Project PrjFilePath="Test.plcproj"/>' +
      '<Task Name="Scheduled" Id="11"/><Project PrjFilePath="Missing.plcproj"><Instance Name="Missing">' +
      '<TaskPouOids><TaskPouOid OTCID="11" PouName="MAIN"/></TaskPouOids></Instance></Project>' +
      '<Task Name="OutsideTask" Id="12"/><Instance Name="Outside" PlcProjectFile="../Outside.plcproj">' +
      '<TaskPouOids><TaskPouOid OTCID="12" PouName="MAIN"/></TaskPouOids></Instance>' +
      '<Task Name="Direct" PrjFilePath="Missing.plcproj"><PouCall Name="MAIN"/></Task></TcSmProject>');
    const index = service([system, plc]).plcSemanticIndex();
    expect(index.callers.has(symbol(index, "MAIN").symbolId)).toBe(false);
    const unresolved = index.coverage.unresolved.filter(ref => ref.usageKind === "task_entry");
    expect(unresolved).toHaveLength(3);
    for (const ref of unresolved) expect(ref).toMatchObject({ spelling: "MAIN", confidence: "unresolved" });
    expect(index.coverage.status).toBe("partial");
    expect(index.coverage.skippedFiles).toEqual(expect.arrayContaining([
      expect.objectContaining({ sourceFile: expect.stringMatching(/Missing\.plcproj$/), reason: "read_error" }),
      expect.objectContaining({ sourceFile: expect.stringMatching(/Outside\.plcproj$/), reason: "read_error" }),
    ]));
  });

  it("only binds saved I/O links with an addressable PLC root", () => {
    const { write, manifest, service } = fixture();
    write("Device.TcPOU", pou("Device", "FUNCTION_BLOCK Device\nVAR Value : BOOL; END_VAR"));
    write("Main.TcPOU", pou("MAIN", "PROGRAM MAIN\nVAR fbDevice : Device; END_VAR"));
    write("GVL.TcGVL", object("GVL", "GVL", declaration("VAR_GLOBAL bFlag : BOOL; gDevice : Device; END_VAR")));
    const plc = manifest(["Device.TcPOU", "Main.TcPOU", "GVL.TcGVL"]);
    const mappings = ["Device.Value", "MAIN.fbDevice.Value", "GVL.bFlag", "gDevice.Value"].map((name, i) =>
      '<Link VarA="TIPC^' + name + '" VarB="TIID^Channel' + i + '"/>').join("");
    const system = write("Machine.tsproj", '<TcSmProject><Project PrjFilePath="Test.plcproj"/>' +
      "<Mappings>" + mappings + "</Mappings></TcSmProject>");
    const index = service([system, plc]).plcSemanticIndex();
    expect(usages(index, "Device.Value", "io_mapping").map(ref => ref.spelling)).toEqual(["MAIN.fbDevice.Value", "gDevice.Value"]);
    expect(usages(index, "GVL.bFlag", "io_mapping").map(ref => ref.spelling)).toEqual(["GVL.bFlag"]);
    expect(index.coverage.unresolved).toMatchObject([{ spelling: "Device.Value", confidence: "unresolved", usageKind: "io_mapping" }]);
  });

  it("inherits an explicit unavailable PLC owner through external task files", () => {
    const { write, manifest, service } = fixture();
    write("GoodMain.TcPOU", pou("MAIN", "PROGRAM MAIN"));
    const good = manifest(["GoodMain.TcPOU"], "Good.plcproj");
    const task = write("Cycle.TcTTO", '<TcPlcObject><Task Name="Cycle"><PouCall Name="MAIN"/></Task></TcPlcObject>');
    const system = write("Machine.tsproj", '<TcSmProject><Project PrjFilePath="Good.plcproj"/>' +
      '<Project PrjFilePath="Missing.plcproj"><External File="Cycle.TcTTO"/></Project></TcSmProject>');
    const index = service([good, system]).plcSemanticIndex({ project: "Machine" });
    const main = symbol(index, "MAIN");
    expect(main.projectId).toMatch(/good\.plcproj$/);
    expect(index.callers.get(main.symbolId) ?? []).toEqual([]);
    expect(index.coverage.unresolved).toContainEqual(expect.objectContaining({
      sourceFile: task, spelling: "MAIN", usageKind: "task_entry", confidence: "unresolved",
    }));
  });

  it("inherits a saved PLC owner through nested external files when program names collide", () => {
    const { write, manifest, service } = fixture();
    write("FirstMain.TcPOU", pou("MAIN", "PROGRAM MAIN"));
    write("SecondMain.TcPOU", pou("MAIN", "PROGRAM MAIN"));
    const first = manifest(["FirstMain.TcPOU"], "First.plcproj");
    const second = manifest(["SecondMain.TcPOU"], "Second.plcproj");
    write("Tasks.xti", '<TcSmItem><External File="Cycle.TcTTO"/></TcSmItem>');
    write("Cycle.TcTTO", '<TcPlcObject><Task Name="Cycle"><PouCall Name="MAIN"/></Task></TcPlcObject>');
    const system = write("Machine.tsproj", '<TcSmProject><Project PrjFilePath="First.plcproj">' +
      '<External File="Tasks.xti"/></Project><Project PrjFilePath="Second.plcproj"/></TcSmProject>');
    const index = service([first, second, system]).plcSemanticIndex({ project: "Machine" });
    const programs = index.symbols.filter(entry => entry.qualifiedName === "MAIN");
    expect(programs).toHaveLength(2);
    for (const program of programs) {
      const callers = index.callers.get(program.symbolId) ?? [];
      expect(callers).toHaveLength(program.projectId.endsWith("first.plcproj") ? 1 : 0);
    }
  });

  it("indexes task calls and tracks snapshot changes in system-only TcTTO files", () => {
    const { write, manifest, service } = fixture();
    write("Main.TcPOU", pou("MAIN", "PROGRAM MAIN"));
    write("Next.TcPOU", pou("NEXT", "PROGRAM NEXT"));
    const plc = manifest(["Main.TcPOU", "Next.TcPOU"]);
    const writeTask = (program: string) => write("Cycle.TcTTO", '<TcPlcObject><Task Name="Cycle">' +
      '<PouCalls><PouCall Name="' + program + '"/></PouCalls></Task></TcPlcObject>');
    writeTask("MAIN");
    const system = write("Machine.tsproj", '<TcSmProject><Project PrjFilePath="Test.plcproj"/>' +
      '<External File="Cycle.TcTTO"/></TcSmProject>');
    const engineering = service([system, plc]);
    const initial = engineering.plcSemanticIndex({ project: "Test" });
    expect(initial.manifest).toContainEqual(expect.objectContaining({ canonicalPath: expect.stringMatching(/Cycle\.TcTTO$/) }));
    expect(edges(initial, "Cycle", "MAIN")).toMatchObject([{ usageKind: "task_entry" }]);
    writeTask("NEXT");
    const edited = engineering.plcSemanticIndex({ project: "Test" });
    expect(edited.snapshotId).not.toBe(initial.snapshotId);
    expect(edges(edited, "Cycle", "NEXT")).toMatchObject([{ usageKind: "task_entry" }]);
    expect(edited.callers.has(symbol(edited, "MAIN").symbolId)).toBe(false);
  });

  it("keeps the selected PLC's traversal budget and coverage independent of unrelated system trees", () => {
    const { write, manifest, service } = fixture();
    write("Main.TcPOU", pou("MAIN", "PROGRAM MAIN\nVAR ready : BOOL; END_VAR"));
    const plc = manifest(["Main.TcPOU"]);
    const unrelatedPlc = manifest([], "Other.plcproj");
    const leaves = Array.from({ length: 512 }, (_, i) => {
      const file = "Unrelated" + i + ".xti";
      write(file, "<TcSmItem/>");
      return '<External File="' + file + '"/>';
    }).join("");
    write("Unrelated.xti", '<TcSmItem><Project PrjFilePath="Other.plcproj"/>' + leaves +
      '<External File="MissingUnrelated.xti"/></TcSmItem>');
    const unrelated = write("AUnrelated.tsproj", '<TcSmProject><External File="Unrelated.xti"/></TcSmProject>');
    const unclaimed = write("BUnclaimed.tsproj", "<TcSmProject/>");
    write("Plc.xti", '<TcSmItem><Project PrjFilePath="Test.plcproj"/></TcSmItem>');
    const system = write("ZMachine.tsproj", '<TcSmProject><External File="Plc.xti"/>' +
      '<Mappings><Link VarA="TIPC^MAIN.ready" VarB="TIID^Channel"/></Mappings>' +
      '<Task Name="Cycle"><PouCall Name="MAIN"/></Task></TcSmProject>');
    const index = service([unrelated, unclaimed, unrelatedPlc, plc, system]).plcSemanticIndex({ project: "Test" });
    expect(usages(index, "MAIN.ready", "io_mapping")).toHaveLength(1);
    expect(edges(index, "Cycle", "MAIN")).toMatchObject([{ usageKind: "task_entry" }]);
    expect(index.coverage).toMatchObject({ status: "complete", skippedFiles: [] });
    expect(index.manifest).toHaveLength(4);
  });

  it("finds a PLC's owning system through External XTI without a shared solution", () => {
    const { write, manifest, service } = fixture();
    write("PLC/Main.TcPOU", pou("MAIN", "PROGRAM MAIN\nVAR ready : BOOL; END_VAR"));
    const plc = manifest(["Main.TcPOU"], "PLC/Test.plcproj");
    const xti = write("Plc.xti", '<TcSmItem><Project PrjFilePath="PLC/Test.plcproj"/></TcSmItem>');
    const system = write("Machine.tsproj", '<TcSmProject><External File="Plc.xti"/>' +
      '<Mappings><Link VarA="TIPC^MAIN.ready" VarB="TIID^Channel"/></Mappings>' +
      '<Task Name="Cycle"><PouCall Name="MAIN"/></Task></TcSmProject>');
    const index = service([plc, system]).plcSemanticIndex({ project: "Test" });
    expect(index.manifest).toEqual(expect.arrayContaining([
      expect.objectContaining({ canonicalPath: system }),
      expect.objectContaining({ canonicalPath: xti }),
    ]));
    expect(edges(index, "Cycle", "MAIN")).toMatchObject([{ usageKind: "task_entry" }]);
    expect(usages(index, "MAIN.ready", "io_mapping")).toHaveLength(1);
    expect(index.coverage).toMatchObject({ status: "complete", skippedFiles: [] });
  });

  it("reports qualified spelling without inventing a function block instance", () => {
    const { write, manifest, service } = fixture();
    write("Device.TcPOU", pou("Device", "FUNCTION_BLOCK Device", "", member("Method", "Run", "METHOD Run")));
    write("Main.TcPOU", pou("Main", "PROGRAM Main", "Device.Run();"));
    const index = service([manifest(["Main.TcPOU", "Device.TcPOU"])]).plcSemanticIndex();
    expect(edges(index, "Main", "Device.Run")).toEqual([]);
    expect(index.coverage.unresolved).toContainEqual(expect.objectContaining({
      spelling: "Run", usageKind: "call", confidence: "qualified_match", symbolId: symbol(index, "Device.Run").symbolId,
    }));
  });

  it("keeps calls in conditional and incomplete expressions outside the definite hierarchy", () => {
    const { write, manifest, service } = fixture();
    write("Main.TcPOU", pou("Main", "PROGRAM Main", "{IF Flag} Sub(); {END_IF}\nSub("));
    write("Sub.TcPOU", pou("Sub", "PROGRAM Sub"));
    const index = service([manifest(["Main.TcPOU", "Sub.TcPOU"])]).plcSemanticIndex();
    expect(edges(index, "Main", "Sub")).toEqual([]);
    expect(index.coverage.unresolved).toEqual(expect.arrayContaining([
      expect.objectContaining({ spelling: "Sub", usageKind: "call", reason: "conditional_pragma" }),
      expect.objectContaining({ spelling: "Sub", usageKind: "call", reason: "unsupported_syntax" }),
    ]));
  });

  it("updates the graph atomically and only re-lexes edited sources, including same-length edits", () => {
    const { write, manifest, service } = fixture();
    const writeMain = (name: string) => write("Main.TcPOU", pou("Main", "PROGRAM Main", name + "();"));
    writeMain("SubA");
    write("SubA.TcPOU", pou("SubA", "PROGRAM SubA"));
    write("SubB.TcPOU", pou("SubB", "PROGRAM SubB"));
    const plc = manifest(["Main.TcPOU", "SubA.TcPOU", "SubB.TcPOU"]);
    const engineering = service([plc]);
    const lex = vi.spyOn(lexer, "lexSt");
    const cold = engineering.plcSemanticIndex();
    expect(lex).toHaveBeenCalledTimes(4);
    expect(engineering.plcSemanticIndex()).toBe(cold);
    expect(lex).toHaveBeenCalledTimes(4);
    writeMain("SubB");
    const edited = engineering.plcSemanticIndex();
    expect(lex).toHaveBeenCalledTimes(6);
    expect(edited.snapshotId).not.toBe(cold.snapshotId);
    expect(edges(cold, "Main", "SubA")).toHaveLength(1);
    expect(edges(edited, "Main", "SubA")).toEqual([]);
    expect(edges(edited, "Main", "SubB")).toHaveLength(1);
    expect(symbol(edited, "Main").symbolId).toBe(symbol(cold, "Main").symbolId);
    expect(service([plc]).plcSemanticIndex().snapshotId).toBe(edited.snapshotId);
    manifest(["Main.TcPOU", "SubA.TcPOU"]);
    const removed = engineering.plcSemanticIndex();
    expect(removed.snapshotId).not.toBe(edited.snapshotId);
    expect(removed.symbols.some(entry => entry.name === "SubB")).toBe(false);
    expect(removed.callers.has(symbol(edited, "SubB").symbolId)).toBe(false);
  });

  it("reports file budget, invalid XML and out-of-root or missing sources", () => {
    const { write, manifest, service } = fixture();
    write("Invalid.TcPOU", "<TcPlcObject>");
    const names = Array.from({ length: 2_048 }, (_, index) => "Object" + index + ".TcPOU");
    for (const [i, name] of names.entries()) write(name, pou("P" + i, "PROGRAM P" + i));
    const plc = manifest(["../Outside.TcPOU", "Missing.TcPOU", "Invalid.TcPOU", ...names]);
    const index = service([plc]).plcSemanticIndex();
    expect(index.coverage.status).toBe("partial");
    expect(index.coverage.skippedFiles.map(file => file.reason)).toEqual(["read_error", "read_error", "file_budget", "parse_error"]);
    expect(index.manifest).toHaveLength(2_048);
    expect(index.units).toHaveLength(2_046);
  }, 30_000);
});
