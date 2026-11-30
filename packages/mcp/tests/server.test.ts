import { describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import {
  callMcpTool,
  formatCliHelp,
  formatCliVersion,
  isCliEntryPoint,
  createMcpToolDefinitions,
  createMcpServer,
  createRuntimeFromConfig,
} from "../src/index.js";
import type { TwinCatAdsRuntime } from "twincat-mcp-core";

const packageJson = JSON.parse(
  readFileSync(resolve(process.cwd(), "package.json"), "utf8"),
) as { version: string };

describe("CLI metadata", () => {
  it("prints the package version for version flags", () => {
    expect(formatCliVersion()).toBe(packageJson.version);
  });

  it("prints usage for help flags", () => {
    expect(formatCliHelp()).toContain("Usage:");
    expect(formatCliHelp()).toContain("twincat-mcp [--config <file>]");
  });

  it("detects npm bin symlinks as CLI entry points", () => {
    const target = "/project/packages/mcp/dist/index.js";
    const link = "/project/node_modules/.bin/twincat-mcp";
    const resolveRealPath = (path: string) => (path === link ? target : path);

    expect(isCliEntryPoint(link, target, resolveRealPath)).toBe(true);
  });
});

function createRuntimeStub(
  overrides: Partial<Record<keyof TwinCatAdsRuntime, unknown>> = {},
): TwinCatAdsRuntime {
  const runtime = {
    connect: async () => ({ connected: true }),
    disconnect: async () => undefined,
    listSymbols: async () => [
      {
        name: "MAIN.value",
        type: "INT",
        size: 2,
        comment: "",
        flags: 0,
        indexGroup: 1,
        indexOffset: 2,
      },
    ],
    describeSymbol: async ({ name }: { name: string }) => ({
      name,
      type: "INT",
      size: 2,
      comment: "",
      flags: 0,
      indexGroup: 1,
      indexOffset: 2,
    }),
    readSymbol: async ({ name }: { name: string }) => ({
      name,
      value: 1,
      type: "INT",
      timestamp: "2026-01-01T00:00:00.000Z",
      symbol: { name, type: "INT" },
    }),
    readMany: async ({ names }: { names: readonly string[] }) =>
      names.map((name) => ({
        name,
        value: 1,
        type: "INT",
        timestamp: "2026-01-01T00:00:00.000Z",
        symbol: { name, type: "INT" },
      })),
    listGroups: () => [
      {
        name: "status",
        symbols: ["MAIN.value"],
        count: 1,
      },
    ],
    readGroup: async ({ group }: { group: string }) => ({
      group,
      symbols: ["MAIN.value"],
      results: [
        {
          name: "MAIN.value",
          value: 1,
          type: "INT",
          timestamp: "2026-01-01T00:00:00.000Z",
          symbol: { name: "MAIN.value", type: "INT" },
        },
      ],
      count: 1,
    }),
    ncState: async () => ({
      connection: { connected: true },
      adsState: "connected" as const,
      ncRuntimeState: { adsState: 5, deviceState: 0 },
      ncRuntimeStatus: {
        adsState: 5,
        adsStateName: "Run",
        deviceState: 0,
        isRun: true,
        isStop: false,
      },
      deviceInfo: { deviceName: "Mock NC" },
      axes: [{ name: "X", id: 1, targetAdsPort: 500 }],
    }),
    ncListAxes: () => [{ name: "X", id: 1, targetAdsPort: 500 }],
    ncReadAxisPosition: async ({ axis }: { axis: string | number }) => ({
      axis: { name: String(axis), id: 1, targetAdsPort: 500 },
      timestamp: "2026-01-01T00:00:00.000Z",
      online: {
        errorState: 0,
        actualPosition: 12.5,
        moduloActualPosition: 12.5,
        setPosition: 13.5,
        moduloSetPosition: 13.5,
        actualVelocity: 2.5,
        setVelocity: 3.5,
        velocityOverride: 1000000,
        lagErrorPosition: 0,
        controllerOutputPercent: 0,
        totalOutputPercent: 0,
        stateDWord: 0,
      },
    }),
    ncReadAxisStatus: async ({ axis }: { axis: string | number }) => ({
      axis: { name: String(axis), id: 1, targetAdsPort: 500 },
      timestamp: "2026-01-01T00:00:00.000Z",
      status: {
        ready: true,
        referenced: true,
        protectedMode: false,
        logicalStandstill: false,
        referencing: false,
        inPositionWindow: true,
        atTargetPosition: false,
        constantVelocity: true,
        busy: false,
      },
      warnings: [],
    }),
    ncReadAxis: async ({ axis }: { axis: string | number }) => ({
      axis: { name: String(axis), id: 1, targetAdsPort: 500 },
      timestamp: "2026-01-01T00:00:00.000Z",
      online: {
        errorState: 0,
        actualPosition: 12.5,
        moduloActualPosition: 12.5,
        setPosition: 13.5,
        moduloSetPosition: 13.5,
        actualVelocity: 2.5,
        setVelocity: 3.5,
        velocityOverride: 1000000,
        lagErrorPosition: 0,
        controllerOutputPercent: 0,
        totalOutputPercent: 0,
        stateDWord: 0,
      },
      status: {
        ready: true,
        referenced: true,
        protectedMode: false,
        logicalStandstill: false,
        referencing: false,
        inPositionWindow: true,
        atTargetPosition: false,
        constantVelocity: true,
        busy: false,
      },
      errorCode: 0,
      warnings: [],
    }),
    ncReadAxisMany: async ({ axes }: { axes: Array<string | number> }) => ({
      results: axes.map((axis) => ({
        axis: { name: String(axis), id: 1, targetAdsPort: 500 },
        timestamp: "2026-01-01T00:00:00.000Z",
        online: {
          errorState: 0,
          actualPosition: 12.5,
          moduloActualPosition: 12.5,
          setPosition: 13.5,
          moduloSetPosition: 13.5,
          actualVelocity: 2.5,
          setVelocity: 3.5,
          velocityOverride: 1000000,
          lagErrorPosition: 0,
          controllerOutputPercent: 0,
          totalOutputPercent: 0,
          stateDWord: 0,
        },
        status: {
          ready: true,
          referenced: true,
          protectedMode: false,
          logicalStandstill: false,
          referencing: false,
          inPositionWindow: true,
          atTargetPosition: false,
          constantVelocity: true,
          busy: false,
        },
        errorCode: 0,
        warnings: [],
      })),
      count: axes.length,
    }),
    ncReadError: async ({ axis }: { axis: string | number }) => ({
      axis: { name: String(axis), id: 1, targetAdsPort: 500 },
      timestamp: "2026-01-01T00:00:00.000Z",
      errorCode: 0,
      hasError: false,
      warnings: [],
    }),
    ioListGroups: () => ({
      groups: [{ name: "inputs", dataPoints: ["Input1"], count: 1 }],
      dataPoints: [
        {
          name: "Input1",
          indexGroup: 0xf020,
          indexOffset: 0x1f400,
          type: "BOOL",
          size: 1,
        },
      ],
      count: 1,
    }),
    ioRead: async ({ name }: { name: string }) => ({
      dataPoint: {
        name,
        indexGroup: 0xf020,
        indexOffset: 0x1f400,
        type: "BOOL",
        size: 1,
      },
      value: true,
      rawHex: "01",
      timestamp: "2026-01-01T00:00:00.000Z",
    }),
    ioReadMany: async ({ names }: { names: string[] }) => ({
      results: names.map((name) => ({
        dataPoint: {
          name,
          indexGroup: 0xf020,
          indexOffset: 0x1f400,
          type: "BOOL",
          size: 1,
        },
        value: true,
        rawHex: "01",
        timestamp: "2026-01-01T00:00:00.000Z",
      })),
      count: names.length,
    }),
    ioReadGroup: async ({ group }: { group: string }) => ({
      group,
      dataPoints: ["Input1"],
      results: [
        {
          dataPoint: {
            name: "Input1",
            indexGroup: 0xf020,
            indexOffset: 0x1f400,
            type: "BOOL",
            size: 1,
          },
          value: true,
          rawHex: "01",
          timestamp: "2026-01-01T00:00:00.000Z",
        },
      ],
      count: 1,
    }),
    tcState: async () => ({
      timestamp: "2026-01-01T00:00:00.000Z",
      adsState: "connected" as const,
      services: [],
      plc: {
        available: true,
        data: await runtime.readState(),
      },
      nc: {
        available: true,
        data: await runtime.ncState(),
      },
      diagnostics: {
        eventSources: [
          {
            id: "events",
            kind: "windowsEventLog",
            available: true,
          },
        ],
        logSources: [
          {
            id: "logs",
            kind: "file",
            available: true,
          },
        ],
      },
    }),
    tcEventList: async () => ({
      source: "events",
      available: true,
      capability: {
        id: "events",
        kind: "windowsEventLog",
        available: true,
      },
      events: [
        {
          timestamp: "2026-01-01T00:00:00.000Z",
          source: "TcSysSrv",
          severity: "warning" as const,
          id: 100,
          message: "Runtime warning",
        },
      ],
      count: 1,
      truncated: false,
      query: { limit: 50 },
    }),
    tcRuntimeErrorList: async () => ({
      source: "events",
      available: true,
      capability: {
        id: "events",
        kind: "windowsEventLog",
        available: true,
      },
      events: [
        {
          timestamp: "2026-01-01T00:00:00.000Z",
          source: "TcSysSrv",
          severity: "error" as const,
          id: 101,
          message: "Runtime error",
        },
      ],
      errors: [
        {
          timestamp: "2026-01-01T00:00:00.000Z",
          source: "TcSysSrv",
          severity: "error" as const,
          id: 101,
          message: "Runtime error",
        },
      ],
      count: 1,
      truncated: false,
      query: { limit: 50, severity: ["critical", "error"] },
    }),
    tcLogRead: async () => ({
      source: "logs",
      available: true,
      capability: {
        id: "logs",
        kind: "file",
        available: true,
      },
      text: "Runtime log",
      bytesRead: 11,
      truncated: false,
      query: { limitBytes: 1024 },
    }),
    tcDiagnoseErrors: async () => ({
      timestamp: "2026-01-01T00:00:00.000Z",
      summary: {
        runtimeErrorCount: 1,
        recentEventCount: 1,
        logBytesRead: 11,
        runtimeErrorsAvailable: true,
        recentEventsAvailable: true,
        runtimeLogAvailable: true,
        truncated: {
          runtimeErrors: false,
          recentEvents: false,
          runtimeLog: false,
        },
      },
      runtimeErrors: await runtime.tcRuntimeErrorList(),
      recentEvents: await runtime.tcEventList(),
      runtimeLog: await runtime.tcLogRead(),
    }),
    tcDiagnoseRuntime: async () => {
      const tcState = await runtime.tcState();
      return {
        timestamp: "2026-01-01T00:00:00.000Z",
        summary: {
          adsState: "connected" as const,
          plcAvailable: true,
          ncAvailable: true,
          ioAvailable: true,
          configuredIoDataPoints: 1,
          configuredIoGroups: 1,
          runtimeErrorCount: 1,
          runtimeErrorsAvailable: true,
        },
        tcState,
        plc: tcState.plc,
        nc: tcState.nc,
        io: {
          available: true,
          data: {
            connection: { connected: true },
            service: {
              name: "io" as const,
              targetAdsPort: 300,
              connected: false,
              state: "disconnected" as const,
            },
            groups: runtime.ioListGroups(),
          },
        },
        runtimeErrors: await runtime.tcRuntimeErrorList(),
      };
    },
    tcListWorkbenches: () => ({
      backendCapabilities: [
        {
          backend: "configuredProjectFiles" as const,
          available: true,
          capabilities: {
            runtimeOnly: false,
            engineeringRead: true,
            engineeringWrite: false,
          },
        },
      ],
      workbenches: [
        {
          id: "configured-project-files",
          name: "Machine",
          backend: "configuredProjectFiles" as const,
          available: true,
          capabilities: {
            runtimeOnly: false,
            engineeringRead: true,
            engineeringWrite: false,
          },
          projectCount: 1,
        },
      ],
      count: 1,
    }),
    tcListProjects: () => ({
      backendCapabilities: [],
      projects: [
        {
          id: "configuredProjectFiles:c:/machine/machine.tsproj",
          name: "Machine",
          path: "C:/Machine/Machine.tsproj",
          type: "sysManager" as const,
          exists: true,
          source: "configuredProjectFiles" as const,
          workbenchId: "configured-project-files",
        },
      ],
      count: 1,
    }),
    tcProjectState: () => ({
      backendCapabilities: [],
      projects: [
        {
          project: {
            id: "configuredProjectFiles:c:/machine/machine.tsproj",
            name: "Machine",
            path: "C:/Machine/Machine.tsproj",
            type: "sysManager" as const,
            exists: true,
            source: "configuredProjectFiles" as const,
            workbenchId: "configured-project-files",
          },
          backend: "configuredProjectFiles" as const,
          capabilities: {
            runtimeOnly: false,
            engineeringRead: true,
            engineeringWrite: false,
          },
          activeConnection: {
            available: false,
            source: "none" as const,
          },
        },
      ],
      count: 1,
    }),
    tcBuildProject: () => ({
      scope: "twinCatProject" as const,
      status: "unavailable" as const,
      available: false,
      backend: "configuredProjectFiles" as const,
      startedAt: "2026-01-01T00:00:00.000Z",
      completedAt: "2026-01-01T00:00:00.000Z",
      durationMs: 0,
      safetyBoundary: {
        activateConfiguration: false,
        download: false,
        login: false,
        run: false,
        stop: false,
      },
      reason: "No live XAE backend.",
      errors: [],
      warnings: [],
      output: { channel: "build" as const, text: "Build unavailable", truncated: false },
    }),
    plcBuildProject: () => ({
      scope: "plcProject" as const,
      status: "unavailable" as const,
      available: false,
      backend: "configuredProjectFiles" as const,
      startedAt: "2026-01-01T00:00:00.000Z",
      completedAt: "2026-01-01T00:00:00.000Z",
      durationMs: 0,
      safetyBoundary: {
        activateConfiguration: false,
        download: false,
        login: false,
        run: false,
        stop: false,
      },
      reason: "No live XAE backend.",
      errors: [],
      warnings: [],
      output: { channel: "build" as const, text: "Build unavailable", truncated: false },
    }),
    tcBuildAndGetErrors: async () => {
      const build = await runtime.tcBuildProject();
      return {
        build,
        errors: [],
        warnings: [],
        count: 0,
        truncated: false,
      };
    },
    tcErrorList: () => ({
      available: false,
      backend: "configuredProjectFiles" as const,
      errors: [],
      warnings: [],
      issues: [],
      count: 0,
      truncated: false,
      reason: "No live XAE backend.",
    }),
    tcErrorContext: () => ({
      available: false,
      backend: "configuredProjectFiles" as const,
      reason: "No error context.",
    }),
    tcOutputRead: () => ({
      available: false,
      backend: "configuredProjectFiles" as const,
      channel: "build" as const,
      text: "",
      bytesRead: 0,
      truncated: false,
      reason: "No live XAE backend.",
    }),
    tcResourceRead: ({ uri }: { uri: string }) => ({
      uri,
      scheme: "tcfile" as const,
      kind: "file" as const,
      available: true,
      contentType: "text/plain",
      text: "Project file",
      bytesRead: 12,
      truncated: false,
    }),
    hmiState: () => ({
      backendCapabilities: [],
      projects: [
        {
          project: {
            id: "configuredProjectFiles:c:/machine/hmi.hmiproj",
            name: "HMI",
            path: "C:/Machine/HMI.hmiproj",
            type: "hmi" as const,
            exists: true,
            source: "configuredProjectFiles" as const,
            workbenchId: "configured-project-files",
          },
          artifactCount: 1,
          routerPort: 48898,
          serverPort: 1010,
          previewAvailable: false,
          previewReason: "No live HMI preview endpoint.",
        },
      ],
      count: 1,
      activeConnection: {
        available: false,
        source: "none" as const,
      },
    }),
    hmiListProjects: async () => {
      const state = await runtime.hmiState();
      return { projects: state.projects, count: state.count };
    },
    hmiPreviewInfo: async () => {
      const state = await runtime.hmiState();
      return {
        available: false,
        project: state.projects[0]!.project,
        routerPort: 48898,
        serverPort: 1010,
        reason: "No live HMI preview endpoint.",
      };
    },
    hmiListControls: () => ({
      controls: [
        {
          id: "hmi:view",
          resourceUri: "tcfile://file?path=C%3A%5C%5CMachine%5C%5CMain.view",
          name: "Main",
          kind: "view" as const,
          path: "/HMI/Main",
          sourceFile: "C:/Machine/Main.view",
          project: {
            id: "configuredProjectFiles:c:/machine/hmi.hmiproj",
            name: "HMI",
            path: "C:/Machine/HMI.hmiproj",
            type: "hmi" as const,
            exists: true,
            source: "configuredProjectFiles" as const,
            workbenchId: "configured-project-files",
          },
        },
      ],
      count: 1,
      truncated: false,
      available: true,
    }),
    tcTreeRead: async () => ({
      item: {
        id: "tree:terminal",
        path: "/Machine/Machine.xti/TcSmProject:Machine/IoTree:I/O/Device:Device 1/Terminal:EL1008",
        name: "EL1008",
        type: "terminal" as const,
        xmlElement: "Terminal",
        sourceFile: "C:/Machine/Machine.xti",
        project: {
          id: "configuredProjectFiles:c:/machine/machine.tsproj",
          name: "Machine",
          path: "C:/Machine/Machine.tsproj",
          type: "sysManager" as const,
          exists: true,
          source: "configuredProjectFiles" as const,
          workbenchId: "configured-project-files",
        },
        comment: "Digital inputs",
        childCount: 0,
        settings: { Name: "EL1008", Type: "Terminal" },
        children: [],
      },
    }),
    tcTreeSearch: async () => ({
      items: [
        {
          id: "tree:terminal",
          path: "/Machine/Machine.xti/TcSmProject:Machine/IoTree:I/O/Device:Device 1/Terminal:EL1008",
          name: "EL1008",
          type: "terminal" as const,
          xmlElement: "Terminal",
          sourceFile: "C:/Machine/Machine.xti",
          project: {
            id: "configuredProjectFiles:c:/machine/machine.tsproj",
            name: "Machine",
            path: "C:/Machine/Machine.tsproj",
            type: "sysManager" as const,
            exists: true,
            source: "configuredProjectFiles" as const,
            workbenchId: "configured-project-files",
          },
          comment: "Digital inputs",
          childCount: 0,
        },
      ],
      count: 1,
      truncated: false,
    }),
    tcTreeDescribeItem: async () => ({
      item: {
        id: "tree:device",
        path: "/Machine/Machine.xti/TcSmProject:Machine/IoTree:I/O/Device:Device 1",
        name: "Device 1",
        type: "device" as const,
        xmlElement: "Device",
        sourceFile: "C:/Machine/Machine.xti",
        project: {
          id: "configuredProjectFiles:c:/machine/machine.tsproj",
          name: "Machine",
          path: "C:/Machine/Machine.tsproj",
          type: "sysManager" as const,
          exists: true,
          source: "configuredProjectFiles" as const,
          workbenchId: "configured-project-files",
        },
        childCount: 1,
        settings: { Name: "Device 1", Type: "EtherCAT Master" },
        children: [],
      },
    }),
    ioListTopology: async () => ({
      devices: [
        {
          id: "tree:device",
          path: "/Machine/Machine.xti/TcSmProject:Machine/IoTree:I/O/Device:Device 1",
          name: "Device 1",
          type: "device" as const,
          xmlElement: "Device",
          sourceFile: "C:/Machine/Machine.xti",
          project: {
            id: "configuredProjectFiles:c:/machine/machine.tsproj",
            name: "Machine",
            path: "C:/Machine/Machine.tsproj",
            type: "sysManager" as const,
            exists: true,
            source: "configuredProjectFiles" as const,
            workbenchId: "configured-project-files",
          },
          childCount: 1,
          boxes: [],
          terminals: [],
          boxCount: 0,
          terminalCount: 1,
        },
      ],
      count: 1,
    }),
    ioDescribeDevice: async () => {
      const topology = await runtime.ioListTopology();
      return { device: topology.devices[0]! };
    },
    ioDescribeTerminal: async () => {
      const treeRead = await runtime.tcTreeRead({ path: "EL1008" });
      return { terminal: treeRead.item };
    },
    plcListPous: async () => ({
      pous: [
        {
          id: "pou:main",
          name: "MAIN",
          qualifiedName: "MAIN",
          kind: "program" as const,
          path: "/PlcProject/MAIN",
          sourceFile: "C:/Machine/POUs/MAIN.TcPOU",
          project: {
            id: "configuredProjectFiles:c:/machine/plcproject.plcproj",
            name: "PlcProject",
            path: "C:/Machine/PlcProject.plcproj",
            type: "plc" as const,
            exists: true,
            source: "configuredProjectFiles" as const,
            workbenchId: "configured-project-files",
          },
        },
      ],
      count: 1,
    }),
    plcReadPou: async () => ({
      pou: {
        id: "pou:main",
        name: "MAIN",
        qualifiedName: "MAIN",
        kind: "program" as const,
        path: "/PlcProject/MAIN",
        sourceFile: "C:/Machine/POUs/MAIN.TcPOU",
        project: {
          id: "configuredProjectFiles:c:/machine/plcproject.plcproj",
          name: "PlcProject",
          path: "C:/Machine/PlcProject.plcproj",
          type: "plc" as const,
          exists: true,
          source: "configuredProjectFiles" as const,
          workbenchId: "configured-project-files",
        },
        declaration: "PROGRAM MAIN",
        implementation: "fbValve.Open();",
        rawText: "PROGRAM MAIN\nfbValve.Open();",
      },
    }),
    plcSearchCode: async () => ({
      matches: [
        {
          pou: (await runtime.plcListPous()).pous[0]!,
          section: "implementation" as const,
          line: 1,
          snippet: "fbValve.Open();",
        },
      ],
      count: 1,
      truncated: false,
    }),
    plcDescribePou: async () => ({
      pou: (await runtime.plcListPous()).pous[0]!,
      declarationLineCount: 1,
      implementationLineCount: 1,
      declarationPreview: "PROGRAM MAIN",
      implementationPreview: "fbValve.Open();",
    }),
    plcListLibraries: async () => ({
      libraries: [
        {
          id: "library:tc2_standard",
          name: "Tc2_Standard",
          version: "3.3.3.0",
          namespace: "Tc2_Standard",
          sourceFile: "C:/Machine/PlcProject.plcproj",
          project: {
            id: "configuredProjectFiles:c:/machine/plcproject.plcproj",
            name: "PlcProject",
            path: "C:/Machine/PlcProject.plcproj",
            type: "plc" as const,
            exists: true,
            source: "configuredProjectFiles" as const,
            workbenchId: "configured-project-files",
          },
        },
      ],
      count: 1,
    }),
    plcDescribeLibrary: async () => ({
      library: (await runtime.plcListLibraries()).libraries[0]!,
    }),
    writeSymbol: async ({ name, value }: { name: string; value: unknown }) => ({
      name,
      value,
      type: "INT",
      timestamp: "2026-01-01T00:00:00.000Z",
    }),
    watchSymbol: async ({ name }: { name: string }) => ({
      name,
      notificationHandle: 123,
      cycleTimeMs: 250,
      mode: "on-change" as const,
      active: true,
      unsubscribe: async () => undefined,
    }),
    waitUntil: async ({ timeoutMs }: { timeoutMs: number }) => ({
      status: "fulfilled" as const,
      conditionMatched: true,
      startedAt: "2026-01-01T00:00:00.000Z",
      completedAt: "2026-01-01T00:00:00.010Z",
      durationMs: 10,
      timeoutMs,
      stableForMs: 0,
      values: [],
    }),
    unwatchSymbol: async ({ name }: { name: string }) => ({
      name,
      notificationHandle: 123,
      cycleTimeMs: 250,
      mode: "on-change" as const,
      active: false,
    }),
    listWatches: () => [],
    readState: async () => ({
      connection: { connected: true },
      adsState: "connected" as const,
      writeMode: "read-only" as const,
      watchCount: 0,
      writePolicy: {
        configReadOnly: true,
        runtimeWriteEnabled: false,
        allowlistCount: 0,
      },
      plcRuntimeState: { adsState: 5, deviceState: 0 },
      plcRuntimeStatus: {
        adsState: 5,
        adsStateName: "Run",
        deviceState: 0,
        isRun: true,
        isStop: false,
      },
      tcSystemState: { adsState: 5, deviceState: 0 },
      tcSystemStatus: {
        adsState: 5,
        adsStateName: "Run",
        deviceState: 0,
        isRun: true,
        isStop: false,
      },
      tcSystemExtendedState: {
        adsState: 5,
        deviceState: 0,
        restartIndex: 1,
        version: 3,
        revision: 1,
        build: 4026,
        platform: 1,
        osType: 1,
      },
      deviceInfo: {
        majorVersion: 1,
        minorVersion: 0,
        versionBuild: 1,
        deviceName: "Mock PLC",
      },
    }),
    setWriteMode: async ({ mode }: { mode: "read-only" | "enabled" }) => ({
      writeMode: mode,
      runtimeWriteEnabled: mode === "enabled",
      configReadOnly: false,
      writesAllowed: mode === "enabled",
      message: "ok",
    }),
    getWriteModeState: () => ({
      writeMode: "read-only" as const,
      runtimeWriteEnabled: false,
      configReadOnly: false,
      writesAllowed: false,
      message: "blocked",
    }),
    evaluateWriteAccess: (symbolName: string) => ({
      allow: symbolName === "MAIN.value",
    }),
  };

  return { ...runtime, ...overrides } as unknown as TwinCatAdsRuntime;
}

describe("mcp tool definitions", () => {
  it("exposes core operations as MCP tools with JSON object schemas", () => {
    const tools = createMcpToolDefinitions(createRuntimeStub());
    const names = tools.map((tool) => tool.name);

    expect(names).toEqual([
      "ads_connect",
      "ads_disconnect",
      "plc_list_symbols",
      "plc_describe_symbol",
      "plc_read",
      "plc_read_many",
      "plc_list_groups",
      "plc_read_group",
      "nc_state",
      "nc_list_axes",
      "nc_read_axis",
      "nc_read_axis_position",
      "nc_read_axis_status",
      "nc_read_axis_many",
      "nc_read_error",
      "io_list_groups",
      "io_read",
      "io_read_many",
      "io_read_group",
      "tc_state",
      "tc_event_list",
      "tc_runtime_error_list",
      "tc_log_read",
      "tc_diagnose_errors",
      "tc_diagnose_runtime",
      "tc_list_workbenches",
      "tc_list_projects",
      "tc_project_state",
      "tc_build_project",
      "plc_build_project",
      "tc_build_and_get_errors",
      "tc_error_list",
      "tc_error_context",
      "tc_output_read",
      "tc_resource_read",
      "hmi_state",
      "hmi_list_projects",
      "hmi_preview_info",
      "hmi_list_controls",
      "tc_tree_read",
      "tc_tree_search",
      "tc_tree_describe_item",
      "io_list_topology",
      "tc_list_io_links",
      "io_describe_device",
      "io_describe_terminal",
      "plc_list_tasks",
      "plc_find_references",
      "plc_get_call_hierarchy",
      "plc_list_pous",
      "plc_read_pou",
      "plc_search_code",
      "plc_describe_pou",
      "plc_list_libraries",
      "plc_describe_library",
      "plc_write",
      "plc_watch",
      "plc_wait_until",
      "plc_unwatch",
      "plc_list_watches",
      "plc_state",
      "plc_set_write_mode",
      "plc_get_write_mode",
      "plc_evaluate_write_access",
    ]);
  });

  it("dispatches tool calls through the runtime and returns structured JSON", async () => {
    const tools = createMcpToolDefinitions(createRuntimeStub());
    const result = await callMcpTool(tools, "plc_read", {
      name: "MAIN.value",
    });

    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toEqual({
      result: {
        name: "MAIN.value",
        value: 1,
        type: "INT",
        timestamp: "2026-01-01T00:00:00.000Z",
        symbol: { name: "MAIN.value", type: "INT" },
      },
    });
  });

  it("serializes PLC bigint values as strings in MCP results", async () => {
    const tools = createMcpToolDefinitions(
      createRuntimeStub({
        readSymbol: async ({ name }: { name: string }) => ({
          name,
          value: 9_223_372_036_854_775_807n,
          type: "LINT",
          timestamp: "2026-01-01T00:00:00.000Z",
          symbol: { name, type: "LINT" },
        }),
      }),
    );
    const result = await callMcpTool(tools, "plc_read", {
      name: "MAIN.large",
    });

    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toEqual({
      result: {
        name: "MAIN.large",
        value: "9223372036854775807",
        type: "LINT",
        timestamp: "2026-01-01T00:00:00.000Z",
        symbol: { name: "MAIN.large", type: "LINT" },
      },
    });
    expect(result.content[0]).toMatchObject({
      type: "text",
      text: expect.stringContaining('"9223372036854775807"'),
    });
  });

  it("returns MCP tool errors for invalid input", async () => {
    const tools = createMcpToolDefinitions(createRuntimeStub());
    const result = await callMcpTool(tools, "plc_read_many", { names: [] });

    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      error: { code: "TOOL_INPUT_INVALID" },
    });
  });

  it("serializes watch snapshots without function values", async () => {
    const tools = createMcpToolDefinitions(createRuntimeStub());
    const result = await callMcpTool(tools, "plc_watch", {
      name: "MAIN.watch",
    });

    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toMatchObject({
      watch: {
        name: "MAIN.watch",
        notificationHandle: 123,
        active: true,
      },
    });
    expect(
      "unsubscribe" in
        (result.structuredContent as { watch: Record<string, unknown> }).watch,
    ).toBe(false);
  });

  it("dispatches NC and IO read-only tools", async () => {
    const tools = createMcpToolDefinitions(createRuntimeStub());

    const ncResult = await callMcpTool(tools, "nc_read_axis", { axis: "X" });
    expect(ncResult.isError).toBeUndefined();
    expect(ncResult.structuredContent).toMatchObject({
      result: {
        axis: { name: "X" },
        online: { actualPosition: 12.5 },
        warnings: [],
      },
    });

    const ncPosition = await callMcpTool(tools, "nc_read_axis_position", {
      axis: "X",
    });
    expect(ncPosition.isError).toBeUndefined();
    expect(ncPosition.structuredContent).toMatchObject({
      position: {
        axis: { name: "X" },
        online: { actualPosition: 12.5 },
      },
    });

    const ncStatus = await callMcpTool(tools, "nc_read_axis_status", {
      axis: "X",
    });
    expect(ncStatus.isError).toBeUndefined();
    expect(ncStatus.structuredContent).toMatchObject({
      status: {
        axis: { name: "X" },
        status: { ready: true, referenced: true },
        warnings: [],
      },
    });

    const ioResult = await callMcpTool(tools, "io_read_group", {
      group: "inputs",
    });
    expect(ioResult.isError).toBeUndefined();
    expect(ioResult.structuredContent).toMatchObject({
      group: {
        results: [{ value: true }],
      },
    });
  });

  it("validates and forwards offline task and I/O link requests", async () => {
    const runtime = createRuntimeStub({
      plcListTasks: (input: unknown) => ({ tasks: [], count: 0, input }),
      tcListIoLinks: (input: unknown) => ({ links: [], total: 0, input }),
    });
    const tools = createMcpToolDefinitions(runtime);
    for (const name of ["plc_list_tasks", "tc_list_io_links"]) {
      expect(tools.find(tool => tool.name === name)?.annotations)
        .toEqual({ readOnlyHint: true, openWorldHint: false });
    }
    expect((await callMcpTool(tools, "plc_list_tasks", { project: "PLC" })).structuredContent)
      .toMatchObject({ count: 0, input: { project: "PLC" } });
    expect((await callMcpTool(tools, "plc_list_tasks", { symbol: "MAIN.ready" })).isError).toBe(true);
    const filters = { project: "Machine", symbol: "MAIN.ready", device: "EL1008", direction: "input" };
    expect((await callMcpTool(tools, "tc_list_io_links", filters)).structuredContent)
      .toMatchObject({ total: 0, input: { ...filters, limit: 100 } });
    for (const input of [
      { extra: true }, { limit: 0 }, { limit: 201 }, { limit: 2.5 },
      { direction: "both" }, { symbol: "x".repeat(257) }, { device: "x".repeat(257) },
    ]) {
      expect((await callMcpTool(tools, "tc_list_io_links", input)).isError).toBe(true);
    }
  });

  it("advertises and executes saved semantic queries through the MCP protocol", async () => {
    const root = mkdtempSync(join(tmpdir(), "twincat-mcp-semantics-"));
    const client = new Client({ name: "semantic-queries-test", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const project = join(root, "Test.plcproj");
    let server: ReturnType<typeof createMcpServer> | undefined;
    try {
      const runtime = createRuntimeFromConfig({
        targetAmsNetId: "127.0.0.1.1.1",
        engineering: { enabled: true, projectFiles: [{ path: project }] },
      });
      server = createMcpServer(runtime);
      writeFileSync(project, '<Project><ItemGroup><Compile Include="Main.TcPOU"/><Compile Include="Tick.TcPOU"/></ItemGroup></Project>');
      writeFileSync(join(root, "Main.TcPOU"), '<TcPlcObject><POU Name="MAIN"><Declaration><![CDATA[PROGRAM MAIN]]>' +
        '</Declaration><Implementation><ST><![CDATA[Tick();]]></ST></Implementation></POU></TcPlcObject>');
      writeFileSync(join(root, "Tick.TcPOU"), '<TcPlcObject><POU Name="Tick"><Declaration><![CDATA[PROGRAM Tick]]>' +
        '</Declaration></POU></TcPlcObject>');
      await server.connect(serverTransport);
      await client.connect(clientTransport);
      const { tools } = await client.listTools();
      const names = ["plc_find_references", "plc_get_call_hierarchy"];
      for (const name of names) {
        const registered = tools.filter(tool => tool.name === name || tool.name === "engineering_" + name);
        expect(registered.map(tool => "engineering_" + tool.name)).toEqual(["engineering_" + name]);
        expect(registered[0]).toMatchObject({
          annotations: { readOnlyHint: true, openWorldHint: false },
          inputSchema: { type: "object", additionalProperties: false, properties: {
            target: { anyOf: [
              { required: ["symbolId"], additionalProperties: false },
              { required: ["name"], additionalProperties: false },
            ] },
          } },
        });
        const args = name === "plc_get_call_hierarchy" ? { direction: "callers" } : {};
        for (const target of [{ symbolId: "x", name: "Tick" }, {}, { symbolId: "x", scopeObjectId: "s" },
          { symbolId: " " }, { name: " " }, { name: "Tick", extra: true }]) {
          const result = await client.callTool({ name, arguments: { ...args, target } });
          expect(result.isError).toBe(true);
        }
        for (const extra of [{ limit: 0 }, { limit: 201 }, { limit: 2.5 }, { extra: true }]) {
          const result = await client.callTool({ name, arguments: { ...args, target: { name: "Tick" }, ...extra } });
          expect(result.isError).toBe(true);
        }
      }
      const references = await client.callTool({ name: "plc_find_references", arguments: { target: { name: "Tick" } } });
      expect(references.isError).not.toBe(true);
      expect(references.structuredContent).toMatchObject({
        total: 2, targetResolution: { status: "resolved", symbol: { qualifiedName: "Tick" } },
        items: expect.arrayContaining([{ binding: "exact_semantic", usageKind: "call", snippet: "Tick();",
          sourceFile: join(root, "Main.TcPOU"), objectId: expect.any(String), fromQualifiedName: "MAIN",
          section: "implementation", spelling: "Tick", fromSymbolId: expect.any(String), line: 1, column: 1,
          fileDigestSha256: expect.stringMatching(/^[a-f0-9]{64}$/) }]),
      });
      const hierarchy = await client.callTool({ name: "plc_get_call_hierarchy",
        arguments: { project: "Test", target: { name: "Tick" }, direction: "callers" } });
      expect(hierarchy.isError).not.toBe(true);
      expect(hierarchy.structuredContent).toMatchObject({
        total: 1, direction: "callers",
        items: [{ binding: "exact_semantic", edgeKind: "call", caller: { qualifiedName: "MAIN" },
          callee: { qualifiedName: "Tick" }, snippet: "Tick();" }],
        unresolvedNotes: [],
      });
      const invalidDirection = await client.callTool({ name: "plc_get_call_hierarchy",
        arguments: { target: { name: "Tick" }, direction: "both" } });
      expect(invalidDirection.isError).toBe(true);
    } finally {
      await client.close();
      await server?.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("dispatches TwinCAT-wide diagnostic tools", async () => {
    const tools = createMcpToolDefinitions(createRuntimeStub());

    const state = await callMcpTool(tools, "tc_state", {});
    expect(state.isError).toBeUndefined();
    expect(state.structuredContent).toMatchObject({
      adsState: "connected",
      diagnostics: {
        eventSources: [{ id: "events" }],
      },
    });

    const events = await callMcpTool(tools, "tc_event_list", {
      severity: "warning",
    });
    expect(events.isError).toBeUndefined();
    expect(events.structuredContent).toMatchObject({
      events: [{ source: "TcSysSrv", severity: "warning" }],
      count: 1,
    });

    const errors = await callMcpTool(tools, "tc_runtime_error_list", {});
    expect(errors.isError).toBeUndefined();
    expect(errors.structuredContent).toMatchObject({
      errors: [{ severity: "error" }],
      count: 1,
    });

    const log = await callMcpTool(tools, "tc_log_read", {
      limitBytes: 1024,
    });
    expect(log.isError).toBeUndefined();
    expect(log.structuredContent).toMatchObject({
      text: "Runtime log",
      bytesRead: 11,
    });

    const diagnoseErrors = await callMcpTool(tools, "tc_diagnose_errors", {
      limit: 5,
      logLimitBytes: 1024,
    });
    expect(diagnoseErrors.isError).toBeUndefined();
    expect(diagnoseErrors.structuredContent).toMatchObject({
      summary: {
        runtimeErrorCount: 1,
        recentEventCount: 1,
        logBytesRead: 11,
      },
    });

    const diagnoseRuntime = await callMcpTool(tools, "tc_diagnose_runtime", {
      limit: 5,
    });
    expect(diagnoseRuntime.isError).toBeUndefined();
    expect(diagnoseRuntime.structuredContent).toMatchObject({
      summary: {
        plcAvailable: true,
        ncAvailable: true,
        configuredIoDataPoints: 1,
        runtimeErrorCount: 1,
      },
    });

    const workbenches = await callMcpTool(tools, "tc_list_workbenches", {});
    expect(workbenches.isError).toBeUndefined();
    expect(workbenches.structuredContent).toMatchObject({
      workbenches: [{ name: "Machine" }],
      count: 1,
    });

    const projects = await callMcpTool(tools, "tc_list_projects", {
      type: "sysManager",
    });
    expect(projects.isError).toBeUndefined();
    expect(projects.structuredContent).toMatchObject({
      projects: [{ name: "Machine", type: "sysManager" }],
      count: 1,
    });

    const projectState = await callMcpTool(tools, "tc_project_state", {
      project: "Machine",
    });
    expect(projectState.isError).toBeUndefined();
    expect(projectState.structuredContent).toMatchObject({
      projects: [
        {
          project: { name: "Machine" },
          activeConnection: { available: false },
        },
      ],
    });

    const build = await callMcpTool(tools, "tc_build_project", {
      project: "Machine",
    });
    expect(build.isError).toBeUndefined();
    expect(build.structuredContent).toMatchObject({
      scope: "twinCatProject",
      status: "unavailable",
      safetyBoundary: { activateConfiguration: false, download: false },
    });

    const plcBuild = await callMcpTool(tools, "plc_build_project", {});
    expect(plcBuild.isError).toBeUndefined();
    expect(plcBuild.structuredContent).toMatchObject({
      scope: "plcProject",
      status: "unavailable",
    });

    const buildErrors = await callMcpTool(
      tools,
      "tc_build_and_get_errors",
      { limit: 5 },
    );
    expect(buildErrors.isError).toBeUndefined();
    expect(buildErrors.structuredContent).toMatchObject({
      build: { status: "unavailable" },
      count: 0,
      truncated: false,
    });

    const engineeringErrors = await callMcpTool(tools, "tc_error_list", {
      severity: ["error", "warning"],
    });
    expect(engineeringErrors.isError).toBeUndefined();
    expect(engineeringErrors.structuredContent).toMatchObject({
      available: false,
      count: 0,
    });

    const errorContext = await callMcpTool(tools, "tc_error_context", {
      error: "err://missing",
    });
    expect(errorContext.isError).toBeUndefined();
    expect(errorContext.structuredContent).toMatchObject({
      available: false,
    });

    const output = await callMcpTool(tools, "tc_output_read", {
      channel: "build",
    });
    expect(output.isError).toBeUndefined();
    expect(output.structuredContent).toMatchObject({
      available: false,
      channel: "build",
    });

    const resource = await callMcpTool(tools, "tc_resource_read", {
      uri: "tcfile://file?path=C%3A%5C%5CMachine%5C%5CMachine.tsproj",
    });
    expect(resource.isError).toBeUndefined();
    expect(resource.structuredContent).toMatchObject({
      uri: expect.stringContaining("tcfile://file"),
      available: true,
      kind: "file",
    });

    const hmiState = await callMcpTool(tools, "hmi_state", {});
    expect(hmiState.isError).toBeUndefined();
    expect(hmiState.structuredContent).toMatchObject({
      projects: [{ project: { name: "HMI" }, serverPort: 1010 }],
      count: 1,
    });

    const hmiProjects = await callMcpTool(tools, "hmi_list_projects", {});
    expect(hmiProjects.isError).toBeUndefined();
    expect(hmiProjects.structuredContent).toMatchObject({
      projects: [{ project: { type: "hmi" } }],
      count: 1,
    });

    const hmiPreview = await callMcpTool(tools, "hmi_preview_info", {
      project: "HMI",
    });
    expect(hmiPreview.isError).toBeUndefined();
    expect(hmiPreview.structuredContent).toMatchObject({
      available: false,
      serverPort: 1010,
    });

    const hmiControls = await callMcpTool(tools, "hmi_list_controls", {
      kind: "view",
    });
    expect(hmiControls.isError).toBeUndefined();
    expect(hmiControls.structuredContent).toMatchObject({
      controls: [{ name: "Main", kind: "view" }],
      count: 1,
    });

    const treeSearch = await callMcpTool(tools, "tc_tree_search", {
      type: "terminal",
    });
    expect(treeSearch.isError).toBeUndefined();
    expect(treeSearch.structuredContent).toMatchObject({
      items: [{ name: "EL1008", type: "terminal" }],
      count: 1,
    });

    const treeRead = await callMcpTool(tools, "tc_tree_read", {
      path: "EL1008",
    });
    expect(treeRead.isError).toBeUndefined();
    expect(treeRead.structuredContent).toMatchObject({
      item: { name: "EL1008", settings: { Type: "Terminal" } },
    });

    const topology = await callMcpTool(tools, "io_list_topology", {});
    expect(topology.isError).toBeUndefined();
    expect(topology.structuredContent).toMatchObject({
      devices: [{ name: "Device 1", terminalCount: 1 }],
      count: 1,
    });

    const pous = await callMcpTool(tools, "plc_list_pous", {});
    expect(pous.isError).toBeUndefined();
    expect(pous.structuredContent).toMatchObject({
      pous: [{ name: "MAIN", kind: "program" }],
      count: 1,
    });

    const pou = await callMcpTool(tools, "plc_read_pou", { pou: "MAIN" });
    expect(pou.isError).toBeUndefined();
    expect(pou.structuredContent).toMatchObject({
      pou: { declaration: "PROGRAM MAIN" },
    });

    const libraries = await callMcpTool(tools, "plc_list_libraries", {});
    expect(libraries.isError).toBeUndefined();
    expect(libraries.structuredContent).toMatchObject({
      libraries: [{ name: "Tc2_Standard" }],
      count: 1,
    });
  });
});
