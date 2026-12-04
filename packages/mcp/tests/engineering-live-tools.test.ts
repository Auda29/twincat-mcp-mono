import { zodToJsonSchema } from "zod-to-json-schema";
import { describe, expect, it, vi } from "vitest";

import {
  createLiveEngineeringToolDefinitions,
  type LiveEngineeringContext,
  type LiveEngineeringProfile,
} from "../src/engineering-live-tools.js";

const context: LiveEngineeringContext = {
  sessionId: "b476ad59-d083-45b7-bcf6-9e77eb2877c9",
  idePid: 1234,
  ideStartedUtc: "2026-11-12T08:00:00Z",
  solutionFile: "C:\\fixture\\a.sln",
  projectFile: "C:\\fixture\\a.plcproj",
  contextEpoch: "bound-1",
};
const targetOperationId = "c723bb55-c04b-437b-98f8-88d1737b9ad7";
const selectedBuild = { configuration: "Debug", platform: "TwinCAT RT (x86)" };

function setup(respond?: (request: Record<string, unknown>) => unknown) {
  const dispatch = vi.fn(async (text: string, _timeoutMs: number) => {
    const request = JSON.parse(text) as Record<string, unknown>;
    const args = request.arguments as Record<string, unknown>;
    const owner = args.targetOperationId ?? request.operationId;
    return JSON.stringify(respond ? respond(request) : {
      protocolVersion: 1, sessionId: request.sessionId, operationId: request.operationId,
      status: request.operation === "build.start" ? "accepted" : "succeeded",
      provenance: { source: "unknown", dirtyState: "clean", buildOperationId: owner, observedAt: "2026-11-12T09:00:00Z" },
      result: { buildOperationId: owner, outputTruncated: true, diagnosticsTruncated: true },
      output: "build output", diagnostics: [{ File: "Main.TcPOU", Severity: "error", Message: "Example" }],
    });
  });
  const tools = createLiveEngineeringToolDefinitions({ context, dispatch }, { profile: "editor" });
  return { dispatch, tool: (name: string) => tools.find((tool) => tool.name === name)! };
}

describe("explicit live engineering tools", () => {
  const analysis = ["tc_session_describe", "tc_project_association", "plc_source_targets", "plc_source_read",
    "tc_ide_error_list", "tc_ide_output_read"];
  const build = [...analysis, "plc_build_project", "tc_error_list", "tc_output_read", "tc_operation_get", "tc_operation_cancel"];
  const catalogs: Record<LiveEngineeringProfile, string[]> = {
    analysis, build,
    editor: [...build, "plc_source_preview", "plc_source_apply", "plc_source_apply_batch", "plc_source_rollback", "plc_source_journal", "plc_source_create"],
    debug: [...build, "plc_state", "plc_read", "plc_wait_until", "plc_watch", "plc_unwatch", "plc_list_watches",
      "plc_list_symbols", "plc_describe_symbol", "target_info"],
  };

  it.each([["analysis", 6], ["build", 11], ["editor", 17], ["debug", 20]] as const)(
    "registers the exact %s catalog with %i tools", (profile, count) => {
      const dispatch = vi.fn(async () => { throw new Error("not called"); });
      const binding = { context, dispatch };
      const tools = createLiveEngineeringToolDefinitions(binding, { profile });
      expect(tools).toHaveLength(count);
      expect(tools.map((tool) => tool.name)).toEqual(catalogs[profile]);
      for (const tool of tools.slice(0, analysis.length)) {
        expect(tool.annotations).toEqual({ readOnlyHint: true, openWorldHint: false });
        expect(zodToJsonSchema(tool.inputSchema)).toMatchObject({ type: "object", additionalProperties: false });
      }
      if (profile === "build") expect(createLiveEngineeringToolDefinitions(binding).map(tool => tool.name)).toEqual(build);
      expect(dispatch).not.toHaveBeenCalled();
    },
  );
  it("routes source preview and mutation through the bound manual lane", async () => {
    const { dispatch, tool } = setup((request) => ({ protocolVersion: 1, sessionId: request.sessionId, operationId: request.operationId,
      status: "succeeded", provenance: { source: "liveBuffer", dirtyState: "dirty" }, result: { previewOperationId: request.operationId } }));
    const objectId = "C:\\fixture\\Main.TcPOU|11111111-1111-1111-1111-111111111111|Main";
    const preview = await tool("plc_source_preview").execute({ objectId, section: "implementation", proposedText: "a := 2;" }) as Record<string, unknown>;
    expect(preview.status).toBe("succeeded");
    expect(JSON.parse(dispatch.mock.calls[0]![0])).toMatchObject({ operation: "source.preview", arguments: { objectId, section: "implementation", proposedText: "a := 2;" } });
    const args = { previewId: targetOperationId, baselineDigest: "a".repeat(64), proposedDigest: "b".repeat(64), projectRevision: "c".repeat(64) };
    expect(await tool("plc_source_apply").execute(args)).toMatchObject({ status: "succeeded" });
    const request = JSON.parse(dispatch.mock.calls[1]![0]);
    expect(request).toMatchObject({ operation: "source.apply", arguments: args, expected: { projectFile: context.projectFile } });
    expect(Date.parse(request.arguments.approvalExpiresUtc)).toBeGreaterThan(Date.now());
    expect(dispatch.mock.calls.map(([, timeoutMs]) => timeoutMs)).toEqual([30_000, 125_000]);
    await tool("plc_source_rollback").execute({
      journalId: targetOperationId,
      baselineDigest: args.baselineDigest,
      proposedDigest: args.proposedDigest,
      projectRevision: args.projectRevision,
    });
    const [rollbackRequest, rollbackTimeout] = dispatch.mock.calls[2]!;
    expect(JSON.parse(rollbackRequest)).toMatchObject({ operation: "source.rollback" });
    expect(rollbackTimeout).toBe(125_000);
    expect(tool("plc_source_apply").annotations?.destructiveHint).toBe(true);
    await expect(tool("plc_source_apply").execute({ ...args, sessionId: context.sessionId })).rejects.toThrow();
    expect(dispatch).toHaveBeenCalledTimes(3);
  });
  it("discovers a project without a moniker and can filter to one physical file", async () => {
    const { dispatch, tool } = setup((request) => ({
      protocolVersion: 1, sessionId: request.sessionId, operationId: request.operationId,
      status: "succeeded", provenance: { source: "automationInterface" },
    }));
    const targets = tool("plc_source_targets");
    expect(zodToJsonSchema(targets.inputSchema)).not.toHaveProperty("required");
    await targets.execute({});
    const moniker = "C:\\fixture\\Main.TcPOU";
    await targets.execute({ moniker });
    expect(dispatch.mock.calls.map(([request]) => JSON.parse(request).arguments)).toEqual([{}, { moniker }]);
    await expect(targets.execute({ moniker: "POUs\\Main.TcPOU" })).rejects.toThrow();
    await expect(targets.execute({ moniker: null })).rejects.toThrow();
  });

  it("publishes the create schema in Editor and sends only validated input with a host expiry", async () => {
    const { dispatch, tool } = setup((request) => ({
      protocolVersion: 1, sessionId: request.sessionId, operationId: request.operationId,
      status: "refused", error: "approval_required", provenance: {},
    }));
    const create = tool("plc_source_create");
    expect(zodToJsonSchema(create.inputSchema, { $refStrategy: "none", target: "jsonSchema7" })).toMatchObject({
      type: "object", required: ["parentPath", "name", "kind"], additionalProperties: false,
      properties: {
        kind: { enum: ["fb", "prg", "fun", "method", "action", "property", "dut_struct", "gvl"] },
        name: { description: "Non-reserved IEC identifier." },
        returnType: { description: expect.stringContaining("optional for method") },
        declarationText: { maxLength: 65536 }, implementationText: { maxLength: 65536 },
      },
    });
    expect(create.annotations).toMatchObject({ destructiveHint: true, idempotentHint: false });
    const args = { parentPath: "POUs^SubFolder^FB_Motor", name: "Speed", kind: "property",
      returnType: "DINT", access: "PROTECTED", createGet: true, createSet: false, declarationText: "PROPERTY Speed : DINT\r\n" };
    const before = Date.now();
    expect(await create.execute(args)).toMatchObject({ status: "refused", error: "approval_required" });
    const [createRequest, createTimeout] = dispatch.mock.calls[0]!;
    expect(createTimeout).toBe(125_000);
    const sent = JSON.parse(createRequest);
    expect(sent).toMatchObject({ operation: "source.create", arguments: args });
    const expiry = Date.parse(sent.arguments.approvalExpiresUtc);
    expect(expiry).toBeGreaterThan(before);
    expect(expiry).toBeLessThanOrEqual(Date.now() + 120_000);
    const method = { parentPath: args.parentPath, name: "M_Run", kind: "method" };
    for (const returnType of [undefined, "pVoId", "DATE_AND_TIME", "UDT_Result"]) {
      await expect(create.execute({ ...method, returnType })).resolves.toMatchObject({ status: "refused", error: "approval_required" });
      const methodArgs = JSON.parse(dispatch.mock.lastCall![0]).arguments;
      expect(methodArgs).toMatchObject(method);
      if (returnType === undefined) expect(methodArgs).not.toHaveProperty("returnType");
      else expect(methodArgs.returnType).toBe(returnType);
    }
    for (const reserved of ["END_IF", "whILe", "VAR", "TRUE", "FALSE", "PUBLIC", "VAR_INST", "READ_ONLY", "AND_THEN", "OR_ELSE"]) {
      await expect(create.execute({ ...method, returnType: reserved })).rejects.toThrow();
      await expect(create.execute({ ...method, name: reserved })).rejects.toThrow();
    }
    for (const invalid of [
      { ...args, parentPath: "POUs^^FB" }, { ...args, parentPath: "POUs^.." },
      { ...args, parentPath: "POUs^a/b" }, { ...args, parentPath: "POUs^\u0085a" },
      { ...args, name: "bad.name" }, { ...args, name: "ok\n" }, { ...args, name: "int" }, { ...args, returnType: undefined },
      { ...method, returnType: "" }, { ...method, returnType: null },
      { parentPath: "POUs", name: "F_Test", kind: "fun" },
      { ...args, returnType: "ARRAY[0..1] OF INT" }, { ...args, access: "private" }, { ...args, createSet: 1 },
      { ...args, implementationText: "a := 2;" }, { ...args, approvalExpiresUtc: sent.arguments.approvalExpiresUtc },
      { parentPath: "POUs", name: "FB", kind: "fb", returnType: "INT" },
      { parentPath: "POUs^FB", name: "M", kind: "method", returnType: "INT", createGet: false },
      { parentPath: "POUs^FB", name: "A", kind: "action", declarationText: "" },
      { parentPath: "GVLs", name: "G", kind: "gvl", access: "PUBLIC" },
      { parentPath: "DUTs", name: "D", kind: "dut_struct", implementationText: "" },
    ]) await expect(create.execute(invalid)).rejects.toThrow();
    expect(dispatch).toHaveBeenCalledTimes(5);
  });

  it("validates and dispatches a staged change-set once through the Editor approval lane", async () => {
    const { dispatch, tool } = setup(() => { throw new Error("transport failed after submission"); });
    const batch = tool("plc_source_apply_batch");
    const edit = { op: "edit", previewId: targetOperationId, baselineDigest: "a".repeat(64),
      proposedDigest: "b".repeat(64), projectRevision: "c".repeat(64) };
    const create = { op: "create", parentPath: "POUs^FB_Helper", name: "Start", kind: "method", access: "PRIVATE" };
    expect(batch.annotations).toEqual({ destructiveHint: true, idempotentHint: false, openWorldHint: false });
    expect(zodToJsonSchema(batch.inputSchema, { $refStrategy: "none" })).toMatchObject({
      additionalProperties: false, properties: { operations: { minItems: 1, maxItems: 20,
        items: { anyOf: [
          { additionalProperties: false, properties: { op: { const: "edit" } } },
          { additionalProperties: false, properties: { op: { const: "create" } } },
        ] } } },
    });
    for (const input of [
      { operations: [] }, { operations: Array.from({ length: 21 }, () => edit) },
      { operations: [edit], approvalExpiresUtc: new Date().toISOString() },
      { operations: [{ ...edit, proposedText: "unreviewed" }] },
      { operations: [{ ...edit, previewId: "00000000-0000-0000-0000-000000000000" }] },
      { operations: [{ ...edit, baselineDigest: "A".repeat(64) }] },
      { operations: [{ ...create, kind: "property", createGet: true }] },
      { operations: [{ ...create, createSet: false }] },
      { operations: [{ ...create, name: "END_IF" }] },
      { operations: [{ ...create, approvalExpiresUtc: new Date().toISOString() }] },
      { operations: [{ ...create, parentPath: Array.from({ length: 32 }, () => "POUs").join("^") }] },
      { operations: Array.from({ length: 20 }, () => ({ ...create, declarationText: "x".repeat(65536) })) },
    ]) await expect(batch.execute(input)).rejects.toThrow();
    expect(dispatch).not.toHaveBeenCalled();
    const before = Date.now();
    const operations = [edit, create];
    await expect(batch.execute({ operations })).resolves.toMatchObject({ status: "unknown", error: expect.stringContaining("do not retry") });
    expect(dispatch).toHaveBeenCalledTimes(1);
    const [request, timeout] = dispatch.mock.calls[0]!;
    expect(timeout).toBe(125_000);
    const parsed = JSON.parse(request);
    expect(parsed).toMatchObject({ operation: "source.applyBatch", arguments: { operations }, expected: { projectFile: context.projectFile } });
    expect(Date.parse(parsed.arguments.approvalExpiresUtc)).toBeGreaterThanOrEqual(before + 90_000);
    expect(Date.parse(parsed.arguments.approvalExpiresUtc)).toBeLessThanOrEqual(Date.now() + 90_000);
  });

  it.each([
    { label: "missing result", status: "succeeded", modify: () => undefined },
    { label: "empty result", status: "succeeded", modify: () => ({}) },
    { label: "wrong operation ID", status: "succeeded", modify: (r: Record<string, unknown>) => ({ ...r, batchOperationId: targetOperationId }) },
    { label: "wrong total", status: "succeeded", modify: (r: Record<string, unknown>) => ({ ...r, totalCount: 1 }) },
    { label: "zero journal ID", status: "succeeded", row: { journalOperationId: "00000000-0000-0000-0000-000000000000" } },
    { label: "missing baseline digest", status: "succeeded", row: { baselineDigest: undefined } },
    { label: "missing proposed digest", status: "succeeded", row: { proposedDigest: undefined } },
    { label: "wrong baseline digest", status: "succeeded", row: { baselineDigest: "d".repeat(64) } },
    { label: "wrong proposed digest", status: "succeeded", row: { proposedDigest: "d".repeat(64) } },
    { label: "wrong index", status: "succeeded", row: { index: 1 } },
    { label: "wrong operation", status: "succeeded", row: { op: "create" } },
    { label: "wrong creation path", status: "succeeded", creation: { targetPath: "POUs^FB_Other" } },
    { label: "wrong creation kind", status: "succeeded", creation: { kind: "prg" } },
    { label: "invalid applied count", status: "conflict", modify: (r: Record<string, unknown>) => ({ ...r, appliedCount: 0 }) },
    { label: "invalid failed index", status: "refused", modify: (r: Record<string, unknown>) => ({ ...r, failedIndex: null }) },
    { label: "invalid row status", status: "unsupported", row: { status: "running" } },
    { label: "full receipt", status: "succeeded", valid: true },
    { label: "partial receipt", status: "conflict", valid: true },
    { label: "partial receipt with unknown outcome", status: "unknown", valid: true },
    { label: "refusal without receipt", status: "refused", valid: true, modify: () => null },
    { label: "conflict without receipt", status: "conflict", valid: true, modify: () => undefined },
    { label: "unsupported without receipt", status: "unsupported", valid: true, modify: () => undefined },
    { label: "running status", status: "running", modify: () => undefined },
  ])("validates the batch response with $label", async ({ status, modify, row, creation, valid }) => {
    const operations = [
      { op: "edit", previewId: targetOperationId, baselineDigest: "a".repeat(64),
        proposedDigest: "b".repeat(64), projectRevision: "c".repeat(64) },
      { op: "create", parentPath: "POUs", name: "FB_Helper", kind: "fb" },
    ];
    const { dispatch, tool } = setup((request) => {
      const succeeded = status === "succeeded";
      const receipt = {
        batchOperationId: request.operationId, totalCount: 2, appliedCount: succeeded ? 2 : 1,
        failedIndex: succeeded ? null : 1,
        results: [
          { index: 0, op: "edit", status: "succeeded", previewId: targetOperationId, journalOperationId: targetOperationId,
            baselineDigest: operations[0]!.baselineDigest, proposedDigest: operations[0]!.proposedDigest, ...row },
          { index: 1, op: "create", status, targetPath: "POUs^FB_Helper", kind: "fb", ...creation },
        ],
      };
      return {
        protocolVersion: 1, sessionId: request.sessionId, operationId: request.operationId, status,
        provenance: {}, result: modify ? modify(receipt) : receipt,
      };
    });

    const response = await tool("plc_source_apply_batch").execute({ operations });
    expect(dispatch).toHaveBeenCalledTimes(1);
    const sent = JSON.parse(dispatch.mock.calls[0]![0]);
    expect(response).toMatchObject({ status: valid ? status : "unknown", operationId: sent.operationId });
    if (!valid) expect(response).toMatchObject({ error: expect.stringContaining("do not retry") });
  });

  it.each([
    { label: "valid receipt", valid: true },
    { label: "swapped previews", swap: true },
    { label: "a disconnected baseline", row: { baselineDigest: "a".repeat(64) } },
    { label: "a malformed proposed digest", row: { proposedDigest: "invalid" } },
    { label: "a missing baseline digest", row: { baselineDigest: undefined } },
    { label: "a missing proposed digest", row: { proposedDigest: undefined } },
    { label: "a duplicate journal ID", row: { journalOperationId: "6690f643-ec71-46eb-a455-5df3a935fccf" } },
  ])("validates a chained XML batch with $label", async ({ valid, swap, row }) => {
    const approval = { baselineDigest: "a".repeat(64), projectRevision: "c".repeat(64) };
    const secondPreviewId = "2bfde713-60d4-404f-8ae4-fb238f10aa46";
    const operations = [
      { op: "edit", previewId: targetOperationId, proposedDigest: "b".repeat(64), ...approval },
      { op: "edit", previewId: secondPreviewId, proposedDigest: "d".repeat(64), ...approval },
    ];
    const { dispatch, tool } = setup(request => ({
      protocolVersion: 1, sessionId: request.sessionId, operationId: request.operationId, status: "succeeded",
      provenance: {}, result: {
        batchOperationId: request.operationId, totalCount: 2, appliedCount: 2, failedIndex: null,
        results: [
          { index: 0, op: "edit", status: "succeeded", previewId: swap ? secondPreviewId : targetOperationId,
            journalOperationId: "6690f643-ec71-46eb-a455-5df3a935fccf", source: "liveBuffer",
            objectId: "C:\\fixture\\Main.TcPOU|eb32662b-bd4d-4822-a760-3698501cf9e1|Main",
            baselineDigest: approval.baselineDigest, proposedDigest: "b".repeat(64) },
          { index: 1, op: "edit", status: "succeeded", previewId: swap ? targetOperationId : secondPreviewId,
            journalOperationId: "ced0ba4b-b1b4-45eb-9748-a902fe983738", source: "liveBuffer",
            objectId: "C:\\fixture\\Main.TcPOU|eb32662b-bd4d-4822-a760-3698501cf9e1|Main",
            baselineDigest: "b".repeat(64), proposedDigest: "e".repeat(64), ...row },
        ],
      },
    }));
    const response = await tool("plc_source_apply_batch").execute({ operations });
    expect(dispatch).toHaveBeenCalledTimes(1);
    const sent = JSON.parse(dispatch.mock.calls[0]![0]);
    expect(response).toMatchObject({ status: valid ? "succeeded" : "unknown", operationId: sent.operationId });
    if (!valid) expect(response).not.toHaveProperty("result");
  });

  it("supports 65536-unit source text and expanded before/after JSON while maintaining a response cap", async () => {
    const value = "\u0001".repeat(65536);
    const { dispatch, tool } = setup((request) => ({
      protocolVersion: 1, sessionId: request.sessionId, operationId: request.operationId,
      status: "succeeded", provenance: {},
      result: (request.arguments as { proposedText: string }).proposedText === "oversized"
        ? { beforeText: "x".repeat(1024 * 1024) } : { beforeText: value, proposedText: value },
    }));
    const preview = tool("plc_source_preview");
    const target = { objectId: "C:\\fixture\\Main.TcPOU|POUs^Main", section: "implementation" };
    expect(await preview.execute({ ...target, proposedText: value })).toMatchObject({ status: "succeeded", result: { beforeText: value, proposedText: value } });
    await expect(preview.execute({ ...target, proposedText: value + "x" })).rejects.toThrow();
    await expect(tool("plc_source_create").execute({ parentPath: "POUs", name: "A", kind: "fb", declarationText: value + "x" })).rejects.toThrow();
    expect(await preview.execute({ ...target, proposedText: "oversized" })).toMatchObject({ status: "unknown" });
    expect(dispatch).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["tc_ide_error_list", "ide.diagnostics.read", "ide_error_list_snapshot", { severity: "all", limit: 50 },
      { items: [], totalObserved: 0, truncated: false, severityFilter: "all" }],
    ["tc_ide_output_read", "ide.output.read", "ide_output_snapshot", {},
      { text: "latest IDE output", truncated: true, available: true }],
  ] as const)("routes %s as a bound IDE snapshot", async (name, operation, source, args, result) => {
    const { dispatch, tool } = setup((request) => ({
      protocolVersion: 1, sessionId: request.sessionId, operationId: request.operationId,
      status: "succeeded", provenance: { source }, result,
    }));
    expect(await tool(name).execute({})).toMatchObject({ status: "succeeded", provenance: { source }, result });
    expect(JSON.parse(dispatch.mock.calls[0]![0])).toMatchObject({
      operation, arguments: args, expected: { projectFile: context.projectFile },
    });
    expect(dispatch).toHaveBeenCalledOnce();
  });

  it("validates IDE snapshot arguments before dispatch", async () => {
    const { tool, dispatch } = setup();
    for (const args of [{ severity: "fatal" }, { limit: 101 }, { limit: 0 }, { limit: 2.5 }, { targetOperationId }])
      await expect(tool("tc_ide_error_list").execute(args)).rejects.toThrow();
    await expect(tool("tc_ide_output_read").execute({ targetOperationId })).rejects.toThrow();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it.each([
    ["tc_ide_error_list", { items: [], totalObserved: 0, truncated: false, severityFilter: "all" }],
    ["tc_ide_output_read", { text: "", truncated: false, available: true }],
  ] as const)("rejects build fields in %s", async (name, snapshot) => {
    for (const badFields of [
      (id: unknown) => ({ provenance: { buildOperationId: id } }),
      (id: unknown) => ({ result: { ...snapshot, buildOperationId: id } }),
      (id: unknown) => ({ buildOperationId: id }),
      () => ({ result: { ...snapshot, outputTruncated: true } }),
      () => ({ result: { ...snapshot, diagnosticsTruncated: false } }),
      () => ({ output: null }),
      () => ({ diagnostics: [] }),
      () => { throw new Error("transport secret"); },
    ]) {
      for (const nullOwner of [false, true]) {
        const { dispatch, tool } = setup(request => ({
          protocolVersion: 1, sessionId: request.sessionId, operationId: request.operationId,
          status: "succeeded", provenance: {}, result: snapshot, ...badFields(nullOwner ? null : request.operationId),
        }));
        const result = await tool(name).execute({});
        expect(result).toMatchObject({ status: "unknown", error: "Host observation could not be verified." });
        expect(result).not.toHaveProperty("provenance.buildOperationId");
        expect(result).not.toHaveProperty("result");
        expect(result).not.toHaveProperty("output");
        expect(result).not.toHaveProperty("diagnostics");
        expect(dispatch).toHaveBeenCalledOnce();
      }
    }
  });

  it.each([{ buildOperationId: null }, { provenance: { buildOperationId: null } }, { result: { buildOperationId: null } }])(
    "rejects a build ownership field in discovery responses", async extra => {
      const { tool } = setup(request => ({
        protocolVersion: 1, sessionId: request.sessionId, operationId: request.operationId,
        status: "succeeded", provenance: {}, ...extra,
      }));
      expect(await tool("tc_session_describe").execute({})).toMatchObject({ status: "unknown" });
    },
  );

  it("returns association evidence without treating it as a build result", async () => {
    const { dispatch, tool } = setup((request) => ({
      protocolVersion: 1, sessionId: request.sessionId, operationId: request.operationId,
      status: "succeeded", provenance: { source: "unknown", dirtyState: "unknown" },
      result: { solutionFile: context.solutionFile, plcProjectFile: context.projectFile,
        twinCatProjectFile: "C:\\fixture\\a.tsproj", associationCount: 1, owningTwinCatPlcChildCount: 2,
        mappingDigest: "a".repeat(64), observedAtUtc: "2026-11-12T09:00:00Z", observationConsistency: "selectedMappingRechecked",
        buildScopeStatus: "unknown", captureKind: "automationSnapshot", editorState: "unknown", dirtyState: "unknown" },
    }));
    expect(await tool("tc_project_association").execute({})).toMatchObject({
      status: "succeeded", result: { associationCount: 1, owningTwinCatPlcChildCount: 2, buildScopeStatus: "unknown",
        mappingDigest: "a".repeat(64), observationConsistency: "selectedMappingRechecked" },
    });
    expect(JSON.parse(dispatch.mock.calls[0]![0])).toMatchObject({ operation: "project.association", arguments: {} });
    expect(dispatch).toHaveBeenCalledTimes(1);
  });
  it("requires an explicitly selected existing configuration", async () => {
    const { dispatch, tool } = setup();
    await expect(tool("plc_build_project").execute({})).rejects.toThrow();
    expect(dispatch).not.toHaveBeenCalled();
  });
  it("submits the consolidated build exactly once without polling", async () => {
    const name = "plc_build_project";
    const { dispatch, tool } = setup();
    const response = await tool(name).execute(selectedBuild) as Record<string, unknown>;
    expect(response.status).toBe("accepted");
    expect(dispatch).toHaveBeenCalledTimes(1);
    const request = JSON.parse(dispatch.mock.calls[0]![0]);
    expect(request).toMatchObject({ protocolVersion: 1, sessionId: context.sessionId, operation: "build.start", arguments: selectedBuild, expected: { idePid: 1234, projectFile: context.projectFile } });
    expect(dispatch.mock.calls[0]![1]).toBe(125_000);
    expect(request.operationId).toBe(response.operationId);
    expect(Date.parse(request.arguments.approvalExpiresUtc)).toBeGreaterThan(Date.now());
    expect(request.operationId).toMatch(/^[0-9a-f-]{36}$/);
    expect(tool(name).annotations?.idempotentHint).toBe(false);
  });

  it.each([
    ["tc_error_list", "diagnostics.read"], ["tc_output_read", "output.read"],
    ["tc_operation_get", "operation.get"], ["tc_operation_cancel", "operation.cancel"],
  ])("routes %s to its explicit owner", async (name, operation) => {
    const { dispatch, tool } = setup();
    const result = await tool(name!).execute({ targetOperationId }) as Record<string, unknown>;
    expect(JSON.parse(dispatch.mock.calls[0]![0])).toMatchObject({ operation, arguments: { targetOperationId } });
    expect(dispatch.mock.calls[0]![1]).toBe(30_000);
    expect(result.provenance).toMatchObject({ buildOperationId: targetOperationId, dirtyState: "clean" });
    expect(result.result).toMatchObject({ diagnosticsTruncated: true, outputTruncated: true });
    expect(result.output).toBe("build output");
    expect(result.diagnostics).toEqual([{ File: "Main.TcPOU", Severity: "error", Message: "Example" }]);
  });

  it("rejects identity overrides, legacy filters, and missing read owner before dispatch", async () => {
    const { dispatch, tool } = setup();
    for (const args of [{ project: "other" }, { target: "Release" }, { timeoutMs: 1000 }, { sessionId: context.sessionId }, { limit: 1 }, { approval: "token" }])
      await expect(tool("plc_build_project").execute(args)).rejects.toThrow();
    for (const args of [{}, { targetOperationId, severity: "error" }, { targetOperationId, channel: "engineering" }, { targetOperationId, contains: "needle" }])
      await expect(tool("tc_error_list").execute(args)).rejects.toThrow();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("freezes a private context copy", async () => {
    const mutable = { ...context };
    const dispatch = vi.fn(async (_request: string): Promise<string> => { throw new Error("secret"); });
    const tools = createLiveEngineeringToolDefinitions({ context: mutable, dispatch });
    mutable.projectFile = "C:\\other\\other.plcproj";
    await tools[0]!.execute({});
    expect(JSON.parse(dispatch.mock.calls[0]![0]!).expected.projectFile).toBe(context.projectFile);
  });

  it("returns an unknown operation without retrying or leaking transport errors", async () => {
    const dispatch = vi.fn(async (_request: string): Promise<string> => { throw new Error("capability=secret"); });
    const tool = createLiveEngineeringToolDefinitions({ context, dispatch })[0]!;
    const response = await tool.execute({}) as Record<string, unknown>;
    expect(response).toMatchObject({ status: "unknown", sessionId: context.sessionId, provenance: { source: "unknown" } });
    expect(response.operationId).toBe(JSON.parse(dispatch.mock.calls[0]![0]).operationId);
    expect(JSON.stringify(response)).not.toContain("capability");
    expect(dispatch).toHaveBeenCalledTimes(1);
  });

  it.each(["session", "operation", "owner", "missing-owner", "version"])("rejects mismatched %s response", async (mismatch) => {
    const { tool } = setup((request) => ({
      protocolVersion: mismatch === "version" ? 2 : 1,
      sessionId: mismatch === "session" ? targetOperationId : request.sessionId,
      operationId: mismatch === "operation" ? targetOperationId : request.operationId,
      status: "succeeded", provenance: mismatch === "missing-owner" ? {} : { buildOperationId: mismatch === "owner" ? context.sessionId : targetOperationId },
    }));
    expect(await tool("tc_output_read").execute({ targetOperationId })).toMatchObject({ status: "unknown" });
  });

  it("preserves explicit provider refusals", async () => {
    const { tool } = setup((request) => ({ protocolVersion: 1, sessionId: request.sessionId, operationId: request.operationId, status: "refused", provenance: { source: "unknown", buildOperationId: null }, error: "approval_denied" }));
    expect(await tool("plc_build_project").execute(selectedBuild)).toMatchObject({ status: "refused", error: "approval_denied" });
  });

  it("does not return unowned evidence even for an unknown status", async () => {
    const { tool } = setup((request) => ({ protocolVersion: 1, sessionId: request.sessionId, operationId: request.operationId, status: "unknown", provenance: { source: "unknown" }, output: "unrelated stale output" }));
    const response = await tool("tc_output_read").execute({ targetOperationId });
    expect(response).toMatchObject({ status: "unknown" });
    expect(response).not.toHaveProperty("output");
  });
});
