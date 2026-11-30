import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { describe, expect, it } from "vitest";
import { declaration, fixture, member, object, pou } from "./st-semantics-fixtures.js";

describe("saved PLC semantic queries", () => {
  it("returns ambiguous candidates and isolates duplicate locals by scoped name or symbol ID", () => {
    const { write, manifest, service } = fixture();
    write("A.TcPOU", pou("A", "FUNCTION_BLOCK A", "",
      member("Method", "First", "METHOD First\nVAR bEnable : BOOL; END_VAR", "bEnable := NOT bEnable;") +
      member("Method", "Second", "METHOD Second\nVAR bEnable : BOOL; END_VAR", "bEnable := FALSE;")));
    write("B.TcPOU", pou("B", "FUNCTION_BLOCK B\nVAR bEnable : BOOL; END_VAR", "bEnable := TRUE;"));
    const engineering = service([manifest(["B.TcPOU", "A.TcPOU"])]);
    const ambiguous = engineering.plcFindReferences({ target: { name: "benable" } });
    expect(ambiguous).toMatchObject({
      targetResolution: { status: "ambiguous", candidates: [
        { qualifiedName: "A.First.bEnable", kind: "variable", objectId: "id-First", line: 2, column: 5 },
        { qualifiedName: "A.Second.bEnable", objectId: "id-Second" },
        { qualifiedName: "B.bEnable", objectId: "id-B" },
      ] },
      items: [], total: 0, truncated: false,
      provenance: { source: "configuredProjectFile", editorState: "unknown" },
    });
    expect(ambiguous.targetResolution.status).toBe("ambiguous");
    if (ambiguous.targetResolution.status !== "ambiguous") throw new Error("Expected ambiguity");
    const first = ambiguous.targetResolution.candidates[0]!;
    const exact = engineering.plcFindReferences({ target: { symbolId: first.symbolId } });
    expect(exact).toEqual(engineering.plcFindReferences({ target: { name: "bEnable", scopeObjectId: "id-FIRST" } }));
    expect(exact).toEqual(engineering.plcFindReferences({ target: { name: "a.first.bEnable" } }));
    expect(exact.targetResolution).toEqual({ status: "resolved", symbol: first });
    const digest = createHash("sha256").update(readFileSync(first.sourceFile)).digest("hex");
    expect(exact.items).toMatchObject([
      { usageKind: "declaration", section: "declaration", line: 2, column: 5, snippet: "VAR bEnable : BOOL; END_VAR" },
      { usageKind: "write", section: "implementation", line: 1, column: 1, fromQualifiedName: "A.First" },
      { usageKind: "read", section: "implementation", line: 1, column: 16, fromQualifiedName: "A.First" },
    ]);
    for (const item of exact.items) expect(item).toMatchObject({
      binding: "exact_semantic", spelling: "bEnable", fileDigestSha256: digest, objectId: "id-First", sourceFile: first.sourceFile,
    });
    expect(engineering.plcGetCallHierarchy({ target: { name: "bEnable" }, direction: "callers" })).toMatchObject({
      targetResolution: ambiguous.targetResolution, items: [], unresolvedNotes: [], total: 0, truncated: false,
    });
    for (const result of [
      engineering.plcFindReferences({ target: { name: "absent" } }),
      engineering.plcGetCallHierarchy({ target: { name: "absent" }, direction: "callees" }),
    ]) expect(result).toMatchObject({
      targetResolution: { status: "not_found" }, items: [], total: 0, truncated: false, snapshotId: exact.snapshotId,
    });
  });

  it("requires a project selector when several PLCs are bound, even for a unique target", () => {
    const { write, manifest, service } = fixture();
    write("A.TcPOU", pou("A", "PROGRAM A"));
    const a = manifest(["A.TcPOU"], "First.plcproj");
    const b = manifest([], "Second.plcproj");
    const engineering = service([a, b]);
    expect(() => engineering.plcFindReferences({ target: { name: "A" } })).toThrow(/multiple PLC projects/i);
    expect(() => engineering.plcGetCallHierarchy({ target: { name: "A" }, direction: "callers" }))
      .toThrow(/multiple PLC projects/i);
    expect(() => engineering.plcFindReferences({ project: "absent", target: { name: "A" } })).toThrow(/no configured PLC project/i);
    expect(engineering.plcFindReferences({ project: "First", target: { name: "A" } }).targetResolution.status).toBe("resolved");
  });

  it("honors qualified-only GVL and enum declarations, unqualified globals, and explicit global access", () => {
    const { write, manifest, service } = fixture();
    write("Open.TcGVL", object("GVL", "Open", declaration("VAR_GLOBAL x, visible : INT; END_VAR")));
    write("Closed.TcGVL", object("GVL", "Closed", declaration("{attribute 'qualified_only'}\nVAR_GLOBAL secret : INT; END_VAR")));
    write("Mode.TcDUT", object("DUT", "Mode", declaration("{attribute 'qualified_only'}\nTYPE Mode : (Auto, Manual); END_TYPE")));
    write("Main.TcPOU", pou("MAIN", "PROGRAM MAIN\nVAR x, result : INT; END_VAR",
      "x := visible;\n.x := Closed.secret + secret + Mode.Auto + Auto;\nresult := .x + x;"));
    const engineering = service([manifest(["Open.TcGVL", "Closed.TcGVL", "Mode.TcDUT", "Main.TcPOU"])]);
    const uses = (name: string) => engineering.plcFindReferences({ target: { name } }).items
      .filter(item => item.usageKind !== "declaration");
    expect(uses("Open.visible")).toMatchObject([{ usageKind: "read", line: 1, binding: "exact_semantic" }]);
    expect(uses("Open.x")).toMatchObject([
      { usageKind: "write", line: 2, column: 2, binding: "exact_semantic" },
      { usageKind: "read", line: 3, column: 12, binding: "exact_semantic" },
    ]);
    expect(uses("MAIN.x")).toMatchObject([{ usageKind: "write", line: 1 }, { usageKind: "read", line: 3, column: 16 }]);
    expect(uses("Closed.secret")).toMatchObject([{ usageKind: "read", line: 2, column: 14, binding: "exact_semantic" }]);
    expect(uses("Mode.Auto")).toMatchObject([{ usageKind: "read", line: 2, column: 37, binding: "exact_semantic" }]);
  });

  it("keeps inherited and interface call edges distinct from possible runtime targets", () => {
    const { write, manifest, service } = fixture();
    write("Base.TcPOU", pou("Base", "FUNCTION_BLOCK Base\nVAR enabled : BOOL; END_VAR", "",
      member("Method", "Tick", "METHOD PROTECTED Tick")));
    write("IWorker.TcIO", object("Itf", "IWorker", declaration("INTERFACE IWorker") +
      member("Method", "Run", "METHOD Run : BOOL")));
    write("Derived.TcPOU", pou("Derived", "FUNCTION_BLOCK Derived EXTENDS Base IMPLEMENTS IWorker\n" +
      "VAR worker : IWorker; pBase : POINTER TO Base; END_VAR",
      "THIS^.enabled := TRUE;\nSUPER^.enabled := FALSE;\nSUPER^.Tick();\nworker.Run();\n" +
      "pBase^.Tick();\nExternalCall();",
      member("Method", "Run", "METHOD PUBLIC Run : BOOL", "Run := enabled;")));
    const engineering = service([manifest(["Base.TcPOU", "IWorker.TcIO", "Derived.TcPOU"])]);
    const hierarchy = engineering.plcGetCallHierarchy({ target: { name: "Derived" }, direction: "callees" });
    expect(hierarchy.items).toMatchObject([
      { binding: "exact_semantic", edgeKind: "call", callee: { qualifiedName: "Base.Tick" }, line: 3, column: 8 },
      { binding: "exact_semantic", edgeKind: "call", callee: { qualifiedName: "IWorker.Run" }, line: 4, column: 8 },
    ]);
    expect(hierarchy.unresolvedNotes).toMatchObject([
      { binding: "unresolved", reason: "dynamic_dispatch", line: 4, column: 8, snippet: "worker.Run();" },
      { binding: "unresolved", reason: "pointer_target", line: 5 },
      { binding: "unresolved", reason: "external_library", line: 6 },
    ]);
    const incoming = engineering.plcGetCallHierarchy({ target: { name: "IWorker.Run" }, direction: "callers" });
    expect(incoming.items).toEqual([hierarchy.items[1]]);
    expect(incoming.unresolvedNotes).toEqual([hierarchy.unresolvedNotes[0]]);
    const refs = engineering.plcFindReferences({ target: { name: "Base.enabled" } }).items;
    expect(refs.filter(item => item.usageKind === "write")).toMatchObject([
      { snippet: "THIS^.enabled := TRUE;" }, { snippet: "SUPER^.enabled := FALSE;" },
    ]);
    expect(engineering.plcGetCallHierarchy({ target: { name: "Derived.Run" }, direction: "callers" }).items).toEqual([]);
  });

  it("reports FB instance, named argument, method, action and separate property accessor references", () => {
    const { write, manifest, service } = fixture();
    const accessors = member("Get", "Get", "", "Value := peer.Value;") + member("Set", "Set", "", "bDone := Value;");
    write("Cylinder.TcPOU", pou("Cylinder", "FUNCTION_BLOCK Cylinder\nVAR_INPUT bEnable : BOOL; END_VAR\n" +
      "VAR_OUTPUT bDone : BOOL; END_VAR\nVAR peer : REFERENCE TO Cylinder; END_VAR",
      "", member("Method", "Extend", "METHOD Extend") + member("Action", "Reset", "", "bDone := FALSE;") +
      member("Property", "Value", "PROPERTY Value : BOOL").replace("</Property>", accessors + "</Property>")));
    write("Main.TcPOU", pou("MAIN", "PROGRAM MAIN\nVAR fbCyl : Cylinder; x, y : BOOL; END_VAR",
      "fbCyl(bEnable := x, bDone => y);\nfbCyl.Extend();\nfbCyl.Reset();\nx := fbCyl.Value;\nfbCyl.Value := y;\nCylinder.Extend();"));
    const engineering = service([manifest(["Cylinder.TcPOU", "Main.TcPOU"])]);
    const hierarchy = engineering.plcGetCallHierarchy({ target: { name: "MAIN" }, direction: "callees" });
    expect(hierarchy.items.map(item => item.callee.qualifiedName)).toEqual([
      "Cylinder", "Cylinder.Extend", "Cylinder.Reset", "Cylinder.Value.Get", "Cylinder.Value.Set",
    ]);
    for (const [name, column] of [["bEnable", 7], ["bDone", 21]] as const) {
      expect(engineering.plcFindReferences({ target: { name: "Cylinder." + name } }).items)
        .toContainEqual(expect.objectContaining({ usageKind: "named_argument", line: 1, column, binding: "exact_semantic" }));
    }
    expect(engineering.plcFindReferences({ target: { name: "Cylinder.Extend" } }).items)
      .toContainEqual(expect.objectContaining({ usageKind: "call", binding: "qualified_match", line: 6 }));
    const getter = hierarchy.items[3]!.callee.symbolId;
    const setter = hierarchy.items[4]!.callee.symbolId;
    expect(engineering.plcGetCallHierarchy({ target: { symbolId: getter }, direction: "callees" }).items).toMatchObject([
      { caller: { symbolId: getter }, callee: { symbolId: getter }, accessor: "get", line: 1, column: 15, snippet: "Value := peer.Value;" },
    ]);
    expect(engineering.plcGetCallHierarchy({ target: { symbolId: setter }, direction: "callees" }).items).toEqual([]);
    expect(engineering.plcFindReferences({ target: { name: "Cylinder.bDone" } }).items)
      .toContainEqual(expect.objectContaining({ objectId: "id-Set", accessor: "set", snippet: "bDone := Value;" }));
  });

  it.each(["FBD", "LD", "CFC", "SFC"])("reports partial caller coverage when the only potential call is in %s", language => {
    const { write, manifest, service } = fixture();
    write("Cycle.TcPOU", object("POU", "Cycle", declaration("PROGRAM Cycle") +
      "<Implementation><" + language + "><Expression>Target()</Expression></" + language + "></Implementation>"));
    write("Target.TcPOU", pou("Target", "PROGRAM Target"));
    const engineering = service([manifest(["Cycle.TcPOU", "Target.TcPOU"])]);
    expect(engineering.plcGetCallHierarchy({ target: { name: "Target" }, direction: "callers" })).toMatchObject({
      targetResolution: { status: "resolved" }, items: [], total: 0, truncated: false,
      coverage: { status: "partial", indexedObjects: 2, skippedObjects: 1, skippedReasons: ["non_st_body"],
        nonStObjects: [{ qualifiedName: "Cycle", objectId: "id-Cycle", language, reason: "non_st_body" }] },
    });
  });

  it("includes saved task callers and reports I/O mapping evidence only through references", () => {
    const { write, manifest, service } = fixture();
    write("Main.TcPOU", pou("MAIN", "PROGRAM MAIN\nVAR ready AT %Q* : BOOL; END_VAR"));
    const task = write("PlcTask.TcTTO", '<TcPlcObject>\r\n  <Task Name="PlcTask"><PouCalls>\r\n' +
      '    <PouCall><Name>MAIN</Name></PouCall>\r\n    <PouCall Name="MAIN"/>\r\n  </PouCalls></Task>\r\n</TcPlcObject>');
    const project = manifest(["Main.TcPOU", "PlcTask.TcTTO"]);
    const system = write("Machine.tsproj", '<TcSmProject><Project PrjFilePath="Test.plcproj"/>\n<Mappings>\n' +
      '  <Link VarA="TIPC^MAIN.ready" VarB="TIID^Channel"/>\n</Mappings></TcSmProject>');
    const engineering = service([system, project]);
    const callers = engineering.plcGetCallHierarchy({ target: { name: "MAIN" }, direction: "callers" });
    expect(callers.items).toMatchObject([
      { edgeKind: "task_entry", binding: "exact_semantic",
        caller: { qualifiedName: "PlcTask", kind: "task", sourceFile: task, line: 2, column: 3 },
        callee: { qualifiedName: "MAIN", kind: "program" }, sourceFile: task, section: "project_xml", line: 3, column: 5,
        snippet: "    <PouCall><Name>MAIN</Name></PouCall>" },
      { edgeKind: "task_entry", line: 4, column: 5, snippet: '    <PouCall Name="MAIN"/>' },
    ]);
    expect(callers.coverage).toMatchObject({ status: "complete_for_supported_subset", nonStObjects: [] });
    const taskId = callers.items[0]!.caller.symbolId;
    expect(engineering.plcGetCallHierarchy({ target: { symbolId: taskId }, direction: "callees" }).items).toEqual(callers.items);
    expect(engineering.plcFindReferences({ target: { name: "MAIN.ready" } }).items).toContainEqual(expect.objectContaining({
      binding: "exact_semantic", usageKind: "io_mapping", section: "project_xml", line: 3, column: 3, sourceFile: system,
      snippet: '  <Link VarA="TIPC^MAIN.ready" VarB="TIID^Channel"/>',
      fileDigestSha256: createHash("sha256").update(readFileSync(system)).digest("hex"),
    }));
    expect(engineering.plcGetCallHierarchy({ target: { name: "MAIN.ready" }, direction: "callers" }).items).toEqual([]);
  });

  it("pages sorted reference and hierarchy results with query- and snapshot-bound cursors", () => {
    const { write, manifest, service } = fixture();
    write("Zulu.TcPOU", pou("Zulu", "PROGRAM Zulu", "Target();"));
    const body = "(*" + "x".repeat(300) + "*) Target();\r\nTarget();";
    write("Alpha.TcPOU", pou("Alpha", "PROGRAM Alpha", body));
    write("Target.TcPOU", pou("Target", "PROGRAM Target"));
    const engineering = service([manifest(["Zulu.TcPOU", "Target.TcPOU", "Alpha.TcPOU"])]);
    const refs = { project: "TEST", target: { name: "Target" } };
    const allRefs = engineering.plcFindReferences(refs);
    expect(allRefs.total).toBe(4);
    expect(allRefs.items[0]).toMatchObject({ line: 1, column: 306, fromQualifiedName: "Alpha" });
    expect(allRefs.items[0]!.snippet).toHaveLength(129);
    expect(allRefs.items[0]!.snippet).toMatch(/Target\(\);$/);
    const firstRefs = engineering.plcFindReferences({ ...refs, limit: 1 });
    expect(firstRefs).toMatchObject({ total: 4, truncated: true, nextCursor: expect.any(String) });
    const resolution = allRefs.targetResolution;
    if (resolution.status !== "resolved") throw new Error("Expected a resolved target");
    const secondRefs = engineering.plcFindReferences({
      project: "test", target: { symbolId: resolution.symbol.symbolId }, limit: 3, cursor: firstRefs.nextCursor,
    });
    expect(secondRefs).toMatchObject({ total: 4, truncated: false, items: allRefs.items.slice(1) });
    expect(secondRefs.nextCursor).toBeUndefined();

    const calls = { ...refs, direction: "callers" as const };
    const firstCalls = engineering.plcGetCallHierarchy({ ...calls, limit: 1 });
    const secondCalls = engineering.plcGetCallHierarchy({ ...calls, limit: 2, cursor: firstCalls.nextCursor });
    expect(firstCalls).toMatchObject({ total: 3, truncated: true, items: [{ caller: { qualifiedName: "Alpha" }, line: 1 }] });
    expect(secondCalls).toMatchObject({ total: 3, truncated: false,
      items: [{ caller: { qualifiedName: "Alpha" }, line: 2 }, { caller: { qualifiedName: "Zulu" }, line: 1 }] });
    expect(secondCalls.nextCursor).toBeUndefined();

    expect(() => engineering.plcFindReferences({ ...refs, cursor: "invalid!" })).toThrow(/malformed.*cursor/i);
    expect(() => engineering.plcFindReferences({ ...refs, target: { name: "Alpha" }, cursor: firstRefs.nextCursor }))
      .toThrow(/different query/i);
    expect(() => engineering.plcFindReferences({ target: refs.target, cursor: firstRefs.nextCursor }))
      .toThrow(/different query/i);
    expect(() => engineering.plcGetCallHierarchy({ ...calls, direction: "callees", cursor: firstCalls.nextCursor }))
      .toThrow(/different query/i);
    expect(() => engineering.plcGetCallHierarchy({ ...calls, cursor: firstRefs.nextCursor })).toThrow(/different query/i);

    write("Alpha.TcPOU", pou("Alpha", "PROGRAM Alpha", body.replace("Target();", "Zulu();  ")));
    expect(() => engineering.plcFindReferences({ ...refs, cursor: firstRefs.nextCursor })).toThrow(/stale.*cursor/i);
    expect(() => engineering.plcGetCallHierarchy({ ...calls, cursor: firstCalls.nextCursor })).toThrow(/stale.*cursor/i);
    expect(engineering.plcGetCallHierarchy(calls)).toMatchObject({ total: 2, truncated: false });
  });

  it("rejects in-range offsets changed in issued reference and hierarchy cursors", () => {
    const { write, manifest, service } = fixture();
    // A reference result also includes the target declaration, whereas a call result only includes call sites.
    write("Caller.TcPOU", pou("Caller", "PROGRAM Caller", "Target();\n".repeat(9) + "Other();"));
    write("Target.TcPOU", pou("Target", "PROGRAM Target"));
    write("Other.TcPOU", pou("Other", "PROGRAM Other"));
    const engineering = service([manifest(["Caller.TcPOU", "Target.TcPOU", "Other.TcPOU"])]);
    const queries = [
      (cursor?: string) => engineering.plcFindReferences({ target: { name: "Target" }, limit: 2, cursor }),
      (cursor?: string) => engineering.plcGetCallHierarchy({ target: { name: "Caller" }, direction: "callees", limit: 2, cursor }),
    ];
    for (const query of queries) {
      const first = query();
      expect(first).toMatchObject({ total: 10, truncated: true, nextCursor: expect.any(String) });
      const cursor = first.nextCursor!;
      expect(query(cursor).items).toHaveLength(2);
      const payload = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
      expect(payload.offset).toBe(2);
      const tampered = Buffer.from(JSON.stringify({ ...payload, offset: 7 })).toString("base64url");
      expect(() => query(tampered)).toThrow(/malformed.*cursor/i);
    }
  });
});

describe("saved PLC semantic query performance", () => {
  it.each([200, 1_000])("builds, queries and invalidates a full %i-POU project", count => {
    const { write, manifest, service } = fixture();
    const callers = Array.from({ length: count - 2 }, (_, i) => "Program" + String(i).padStart(4, "0"));
    const names = ["TargetA", "TargetB", ...callers];
    for (const name of names) {
      write(name + ".TcPOU", pou(name, "PROGRAM " + name, name.startsWith("Program") ? "TargetA();" : ""));
    }
    const engineering = service([manifest(names.map(name => name + ".TcPOU"))]);
    const start = performance.now();
    const index = engineering.plcSemanticIndex();
    const coldMs = performance.now() - start;
    const query = { target: { name: "TargetA" }, direction: "callers" as const };

    const warmStart = performance.now();
    const warm = engineering.plcGetCallHierarchy(query);
    const warmMs = performance.now() - warmStart;

    const editedFile = callers.at(-1)!;
    write(editedFile + ".TcPOU", pou(editedFile, "PROGRAM " + editedFile, "TargetB();"));
    const editStart = performance.now();
    const edited = engineering.plcGetCallHierarchy(query);
    const editMs = performance.now() - editStart;

    console.info("[ST semantics] %d POUs | cold build %s ms | warm query %s ms | edit + query %s ms",
      count, coldMs.toFixed(1), warmMs.toFixed(1), editMs.toFixed(1));
    expect(index.units).toHaveLength(count);
    expect(warm).toMatchObject({
      snapshotId: index.snapshotId, total: callers.length, truncated: true,
      coverage: { status: "complete_for_supported_subset", indexedObjects: count, skippedObjects: 0 },
    });
    expect(warm.items).toHaveLength(50);
    expect(edited.snapshotId).not.toBe(warm.snapshotId);
    expect(edited.total).toBe(callers.length - 1);
    expect(engineering.plcGetCallHierarchy({ ...query, target: { name: "TargetB" } }).items)
      .toMatchObject([{ caller: { qualifiedName: editedFile } }]);
    expect(coldMs).toBeLessThanOrEqual(20_000);
    expect(warmMs).toBeLessThanOrEqual(20_000);
    expect(editMs).toBeLessThanOrEqual(20_000);
  }, 90_000);
});
