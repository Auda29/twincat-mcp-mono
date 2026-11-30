import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import { EngineeringService } from "../src/index.js";

vi.mock("node:fs", async importOriginal => {
  const fs = await importOriginal<typeof import("node:fs")>();
  return { ...fs, readFileSync: vi.fn(fs.readFileSync) };
});

describe("engineering project context", () => {
  it("reports unavailable read capabilities when engineering is disabled", () => {
    const engineering = new EngineeringService({
      enabled: false,
      backend: "configuredProjectFiles",
      projectFiles: [],
    });

    const workbenches = engineering.listWorkbenches();

    expect(workbenches.count).toBe(0);
    expect(workbenches.backendCapabilities[0]).toMatchObject({
      backend: "configuredProjectFiles",
      available: false,
      capabilities: {
        runtimeOnly: true,
        engineeringRead: false,
        engineeringWrite: false,
      },
    });
  });

  it("discovers configured project files and TwinCAT references in solutions", () => {
    const root = mkdtempSync(join(tmpdir(), "twincat-engineering-"));
    mkdirSync(join(root, "PlcProject"), { recursive: true });
    mkdirSync(join(root, "HmiProject"), { recursive: true });

    const solutionPath = join(root, "Machine.sln");
    const plcProjectPath = join(root, "PlcProject", "PlcProject.plcproj");
    const hmiProjectPath = join(root, "HmiProject", "HmiProject.hmiproj");
    writeFileSync(
      solutionPath,
      [
        'Project("{00000000-0000-0000-0000-000000000000}") = "PlcProject", "PlcProject\\PlcProject.plcproj", "{11111111-1111-1111-1111-111111111111}"',
        "EndProject",
        'Project("{00000000-0000-0000-0000-000000000000}") = "HmiProject", "HmiProject\\HmiProject.hmiproj", "{22222222-2222-2222-2222-222222222222}"',
        "EndProject",
      ].join("\n"),
    );
    writeFileSync(plcProjectPath, "<Project />");
    writeFileSync(hmiProjectPath, "<Project />");

    const engineering = new EngineeringService({
      enabled: true,
      backend: "configuredProjectFiles",
      workbenchName: "Machine",
      projectFiles: [{ path: solutionPath, type: "solution" }],
    });

    try {
      const workbenches = engineering.listWorkbenches();
      expect(workbenches.workbenches[0]).toMatchObject({
        name: "Machine",
        available: true,
        projectCount: 3,
      });

      const projects = engineering.listProjects();
      expect(projects.projects.map((project) => project.type).sort()).toEqual([
        "hmi",
        "plc",
        "solution",
      ]);

      const plcState = engineering.projectState({ project: "PlcProject" });
      expect(plcState.projects[0]).toMatchObject({
        project: {
          name: "PlcProject",
          type: "plc",
          exists: true,
          source: "solutionReference",
        },
        activeConnection: {
          available: false,
          source: "none",
        },
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("reads SysManager tree items and I/O topology from project XML", () => {
    const root = mkdtempSync(join(tmpdir(), "twincat-engineering-tree-"));
    const projectPath = join(root, "Machine.tsproj");
    const xtiPath = join(root, "Machine.xti");

    writeFileSync(
      projectPath,
      [
        '<Project Name="Machine">',
        "  <ItemGroup>",
        '    <TcSmProject Include="Machine.xti" />',
        "  </ItemGroup>",
        "</Project>",
      ].join("\n"),
    );
    writeFileSync(
      xtiPath,
      [
        '<TcSmProject Name="Machine">',
        '  <IoTree Name="I/O">',
        '    <Device Name="Device 1 (EtherCAT)" Type="EtherCAT Master" Comment="Main bus">',
        '      <Box Name="EK1100" Type="Box">',
        '        <Box Name="Term 2 (EL1008)" Type="EtherCAT Slave" Comment="Digital inputs">',
        '          <Channel Name="Input 1" />',
        "        </Box>",
        "      </Box>",
        "    </Device>",
        "  </IoTree>",
        "</TcSmProject>",
      ].join("\n"),
    );

    const engineering = new EngineeringService({
      enabled: true,
      backend: "configuredProjectFiles",
      workbenchName: "Machine",
      projectFiles: [{ path: projectPath, type: "sysManager" }],
    });

    try {
      const terminals = engineering.treeSearch({ type: "terminal" });
      expect(terminals.items).toHaveLength(1);
      expect(terminals.items[0]).toMatchObject({
        name: "Term 2 (EL1008)",
        type: "terminal",
        comment: "Digital inputs",
      });
      expect(terminals.items[0]?.resourceUri).toMatch(/^io:\/\/item\?/);

      const terminal = engineering.treeRead({ path: "Term 2 (EL1008)" });
      expect(terminal.item.settings).toMatchObject({
        Name: "Term 2 (EL1008)",
        Type: "EtherCAT Slave",
      });
      expect(terminal.item.children[0]).toMatchObject({
        name: "Input 1",
      });

      const terminalResource = engineering.tcResourceRead({
        uri: terminal.item.resourceUri!,
      });
      expect(terminalResource).toMatchObject({
        scheme: "io",
        kind: "ioItem",
        available: true,
        data: { item: { name: "Term 2 (EL1008)" } },
      });

      const topology = engineering.ioListTopology();
      expect(topology.devices[0]).toMatchObject({
        name: "Device 1 (EtherCAT)",
        type: "device",
        boxCount: 1,
        terminalCount: 1,
      });

      const device = engineering.ioDescribeDevice({
        device: "Device 1 (EtherCAT)",
      });
      expect(device.device.terminals[0]?.name).toBe("Term 2 (EL1008)");

      const describedTerminal = engineering.ioDescribeTerminal({
        terminal: "Term 2 (EL1008)",
      });
      expect(describedTerminal.terminal.comment).toBe("Digital inputs");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("attaches split TwinCAT 3.1 EtherCAT devices and boxes at their reference sites", () => {
    const root = mkdtempSync(join(tmpdir(), "twincat-split-io-"));
    try {
      const projectPath = join(root, "Machine.tsproj");
      const deviceName = "Device 1 (EtherCAT)";
      const couplerName = "Term 1 (EK1100)";
      const ioDir = join(root, "_Config", "IO");
      const deviceDir = join(ioDir, deviceName);
      const couplerDir = join(deviceDir, couplerName);
      mkdirSync(couplerDir, { recursive: true });
      writeFileSync(projectPath, `<TcSmProject TcVersion="3.1.4024.22"><Project><Io>
        <Device File="${deviceName}.xti" Id="1"/>
      </Io></Project></TcSmProject>`);
      writeFileSync(join(ioDir, deviceName + ".xti"), `<TcSmItem ClassName="CDevEtherCAT"><Device Id="1" DevType="111">
        <Name>__FILENAME__</Name><Box File="${couplerName}.xti" Id="1"/>
      </Device></TcSmItem>`);
      writeFileSync(join(deviceDir, couplerName + ".xti"), `<TcSmItem ClassName="CFlbTermDef"><Box Id="1">
        <Name>__FILENAME__</Name>
        <Box File="Term 2 (EL1008).xti" Id="2"><EtherCAT PortABoxInfo="#x01000001"/></Box>
        <Box File="Term 3 (EL2008).xti" Id="3"/>
      </Box></TcSmItem>`);
      const inputPath = join(couplerDir, "Term 2 (EL1008).xti");
      writeFileSync(inputPath, `<TcSmItem><Box Id="2"><Name>__FILENAME__</Name><Comment>Digital inputs</Comment>
        <EtherCAT Type="EL1008 Digital Input" ProductCode="#x03f03052">
          <Pdo Name="Channel 1" Index="#x1a00" SyncMan="0"><Entry Name="Input" Index="#x6000"><Type>BIT</Type></Entry></Pdo>
        </EtherCAT>
      </Box></TcSmItem>`);
      writeFileSync(join(couplerDir, "Term 3 (EL2008).xti"), `<TcSmItem><Box Id="3"><Name>__FILENAME__</Name>
        <EtherCAT Type="EL2008 Digital Output">
          <Pdo Name="Channel 1" Index="#x1600"><Entry Name="Output" Index="#x7000"><Type>BIT</Type></Entry></Pdo>
        </EtherCAT>
      </Box></TcSmItem>`);

      const engineering = new EngineeringService({
        enabled: true, backend: "configuredProjectFiles", projectFiles: [{ path: projectPath }],
      });

      const { devices, count } = engineering.ioListTopology();
      expect(count).toBe(1);
      expect(devices[0]).toMatchObject({
        name: deviceName, boxCount: 1, terminalCount: 2, boxes: [{ name: couplerName }],
        terminals: [{ name: "Term 2 (EL1008)" }, { name: "Term 3 (EL2008)" }],
      });
      expect(engineering.ioDescribeDevice({ device: deviceName }).device).toEqual(devices[0]);
      const { terminal } = engineering.ioDescribeTerminal({ terminal: "Term 2 (EL1008)" });
      expect(terminal).toMatchObject({
        comment: "Digital inputs", sourceFile: inputPath,
        channels: [{
          name: "Channel 1", settings: { Index: "#x1a00", SyncMan: "0" },
          entries: [{ name: "Input", settings: { Index: "#x6000", Type: "BIT" } }],
        }],
      });
      expect(terminal.path).toContain(`/Device:${deviceName}/Box:${couplerName}/Box:Term 2 (EL1008)`);
      expect(engineering.treeRead({ path: terminal.children.find(child => child.xmlElement === "EtherCAT")!.path }).item.settings)
        .toMatchObject({ ProductCode: "#x03f03052", PortABoxInfo: "#x01000001" });
      expect(engineering.ioDescribeTerminal({ terminal: "Term 3 (EL2008)" }).terminal.channels[0])
        .toMatchObject({ settings: { Index: "#x1600" }, children: [{ name: "Output" }] });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("refuses traversal and junction/symlink escapes in XML, PLC object and solution references", () => {
    const workspace = mkdtempSync(join(tmpdir(), "twincat-reference-boundary-"));
    try {
      const root = join(workspace, "project");
      const outside = join(workspace, "outside");
      mkdirSync(root);
      mkdirSync(outside);
      symlinkSync(outside, join(root, "external"), process.platform === "win32" ? "junction" : "dir");
      const tsproj = join(root, "Machine.tsproj");
      const plcproj = join(root, "MachinePlc.plcproj");
      const solution = join(root, "Machine.sln");
      writeFileSync(join(outside, "outside.xti"), '<TcSmItem><Device Name="Outside Device"/></TcSmItem>');
      writeFileSync(join(outside, "Outside.TcPOU"), '<TcPlcObject><POU Name="Outside"/></TcPlcObject>');
      writeFileSync(join(outside, "Outside.TcTTO"), '<TcPlcObject><Task Name="OutsideTask"/></TcPlcObject>');
      writeFileSync(join(outside, "Outside.plcproj"), '<Project/>');
      writeFileSync(join(root, "Inside.TcPOU"), '<TcPlcObject><POU Name="Inside"><Declaration>PROGRAM Inside</Declaration></POU></TcPlcObject>');
      writeFileSync(tsproj, `<TcSmProject><Project><Io>
        <Device Name="Inside Device"/>
        <Device File="..\\outside\\outside.xti"/>
        <Device File="external\\outside.xti"/>
      </Io><Plc><Project PrjFilePath="MachinePlc.plcproj"/></Plc></Project></TcSmProject>`);
      writeFileSync(plcproj, `<Project><ItemGroup>
        <Compile Include="Inside.TcPOU"/>
        <Compile Include="..\\outside\\Outside.TcPOU"/>
        <Compile Include="external\\Outside.TcPOU"/>
        <Compile Include="..\\outside\\Outside.TcTTO"/>
        <Compile Include="external\\Outside.TcTTO"/>
      </ItemGroup></Project>`);
      const projectLine = (name: string, path: string) =>
        `Project("{00000000-0000-0000-0000-000000000000}") = "${name}", "${path}", "{11111111-1111-1111-1111-111111111111}"`;
      writeFileSync(solution, [
        projectLine("Machine", "Machine.tsproj"),
        projectLine("MachinePlc", "MachinePlc.plcproj"),
        projectLine("Traversed", "..\\outside\\Outside.plcproj"),
        projectLine("Linked", "external\\Outside.plcproj"),
      ].join("\n"));

      const engineering = new EngineeringService({
        enabled: true, backend: "configuredProjectFiles", projectFiles: [{ path: solution }],
      });
      expect(engineering.listProjects().projects.map(project => project.name)).toEqual(["Machine", "Machine", "MachinePlc"]);
      expect(engineering.ioListTopology().devices.map(device => device.name)).toEqual(["Inside Device"]);
      expect(engineering.plcListPous().pous.map(pou => pou.name)).toEqual(["Inside"]);
      expect(engineering.plcListTasks().tasks).toEqual([]);
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  it("limits solution selection to projects referenced by the selected solution file", () => {
    const root = mkdtempSync(join(tmpdir(), "twincat-sibling-solutions-"));
    try {
      const a = join(root, "A.sln");
      const b = join(root, "B.sln");
      const projectLine = (name: string, path: string) =>
        `Project("{00000000-0000-0000-0000-000000000000}") = "${name}", "${path}", "{11111111-1111-1111-1111-111111111111}"\nEndProject`;
      for (const name of ["A", "B"]) {
        writeFileSync(join(root, `${name}.sln`), [
          projectLine(name === "B" ? "A" : "A System", `${name}.tsproj`), projectLine(`${name} PLC`, `${name}.plcproj`),
          projectLine("Shared PLC", "Shared.plcproj"),
        ].join("\n"));
        writeFileSync(join(root, `${name}.tsproj`), `<TcSmProject><Tasks><Task Name="${name}SystemTask"/></Tasks>
          <Mappings><Link VarA="TIPC^MAIN.${name}" VarB="TIID^Channel 1"/></Mappings></TcSmProject>`);
        writeFileSync(join(root, `${name}.plcproj`), `<Project><Task Name="${name}PlcTask"/></Project>`);
      }
      writeFileSync(join(root, "Shared.plcproj"), '<Project><Task Name="SharedTask"/></Project>');
      const engineering = new EngineeringService({
        enabled: true, backend: "configuredProjectFiles", projectFiles: [{ path: b }, { path: a }],
      });

      for (const project of [a, "A"]) {
        expect(engineering.plcListTasks({ project }).tasks.map(task => task.name))
          .toEqual(["ASystemTask", "APlcTask", "SharedTask"]);
        expect(engineering.tcListIoLinks({ project })).toMatchObject({
          total: 1, links: [{ plcVariable: "MAIN.A" }],
        });
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("reads task units, ordered program calls and uniquely identifiable PLC instance assignments", () => {
    const root = mkdtempSync(join(tmpdir(), "twincat-tasks-"));
    try {
      const project = join(root, "Machine.tsproj");
      const plc = join(root, "PLC", "PLC.plcproj");
      const task = join(root, "PLC", "PlcTask.TcTTO");
      const external = join(root, "External.xti");
      const plcConfig = join(root, "_Config", "PLC", "PLC.xti");
      mkdirSync(join(root, "PLC"));
      mkdirSync(join(root, "_Config", "PLC"), { recursive: true });
      writeFileSync(project, `<TcSmProject><Project><System><Tasks>
        <Task Id="3" Priority="20" CycleTime="100000" AmsPort="350" AutoStart="true"><Name>PlcTask</Name></Task>
        <Task Name="OtherTask" Priority="20" CycleTimeMs="1.5" Disable="1" Comment="Disabled sample"/>
        <Task Name="OidTask" OTCID="#x02010020" CycleTimeNs="500500"/>
      </Tasks></System><Plc><Project File="PLC.xti"/></Plc><External File="External.xti"/></Project></TcSmProject>`);
      writeFileSync(plcConfig, `<TcSmItem><Project PrjFilePath="PLC\\PLC.plcproj"><Instance Name="PLC Instance">
        <Contexts><Context><Name>PlcTask</Name><Priority>20</Priority></Context></Contexts>
        <TaskPouOids><TaskPouOid Prio="20" OTCID="#x08502001"/><TaskPouOid OTCID="0x02010020"/></TaskPouOids>
      </Instance><Instance Name="Ambiguous Instance">
        <TaskPouOids><TaskPouOid Prio="20" OTCID="#x08502002"/></TaskPouOids>
      </Instance></Project></TcSmItem>`);
      writeFileSync(plc, `<Project><ItemGroup><Compile Include="PlcTask.TcTTO"/></ItemGroup>
        <TaskPouOids><TaskPouOid Name="ExternalTask" Prio="25" OTCID="#x08502003"/></TaskPouOids>
      </Project>`);
      writeFileSync(task, `<TcPlcObject><Task Name="PlcTask" Id="{aaf6d565-110e-4d48-8aa9-beb7fc5b776e}">
        <CycleTime>10000</CycleTime><Priority>20</Priority>
        <PouCalls><PouCall><Name>MAIN</Name></PouCall><PouCall><Name>UpdateIO</Name></PouCall></PouCalls>
      </Task></TcPlcObject>`);
      writeFileSync(external, `<TcSmItem><Tasks><Task Name="ExternalTask" Priority="25" CycleTimeNs="500000" ContextId="4">
        <PouCall><Name>Poll</Name></PouCall>
      </Task></Tasks></TcSmItem>`);
      const engineering = new EngineeringService({
        enabled: true, backend: "configuredProjectFiles", projectFiles: [{ path: project }, { path: plc }],
      });

      const result = engineering.plcListTasks();
      expect(result).toMatchObject({
        count: 4, truncated: false, provenance: { source: "configuredProjectFile", editorState: "unknown" },
      });
      expect(result.tasks).toEqual(expect.arrayContaining([
        expect.objectContaining({
          name: "PlcTask", priority: 20, cycleTimeUs: 10000, cycleTimeMs: 10, autoStart: true,
          port: 350, contextId: "3", pouCalls: ["MAIN", "UpdateIO"], sourceFiles: [project, plcConfig, task],
          instances: [{ name: "PLC Instance", plcProjectFile: plc, taskPouOid: "#x08502001", sourceFile: plcConfig }],
          project: expect.objectContaining({ path: project }),
        }),
        expect.objectContaining({ name: "OtherTask", cycleTimeUs: 1500, cycleTimeMs: 1.5, disabled: true, comment: "Disabled sample", instances: [] }),
        expect.objectContaining({ name: "OidTask", cycleTimeUs: 500.5, instances: [expect.objectContaining({ taskPouOid: "0x02010020" })] }),
        expect.objectContaining({
          name: "ExternalTask", cycleTimeUs: 500, cycleTimeMs: 0.5, contextId: "4", pouCalls: ["Poll"],
          sourceFiles: [external, plc], instances: [expect.objectContaining({ plcProjectFile: plc, taskPouOid: "#x08502003" })],
        }),
      ]));
      expect(engineering.plcListTasks({ project: "PLC" }).tasks).toMatchObject([
        { name: "PlcTask", cycleTimeUs: 10000, cycleTimeMs: 10, sourceFiles: [task] },
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("bounds the saved task list and supports direct TcTTO references", () => {
    const root = mkdtempSync(join(tmpdir(), "twincat-task-limit-"));
    try {
      const project = join(root, "Machine.tsproj");
      const task = join(root, "PlcTask.TcTTO");
      const otherTasks = Array.from({ length: 200 }, (_, index) =>
        `<Task Name="Task${index}" CycleTimeMs="2"/>`).join("");
      writeFileSync(project, `<TcSmProject><Tasks>${otherTasks}</Tasks><External File="PlcTask.TcTTO"/></TcSmProject>`);
      writeFileSync(task, '<TcPlcObject><Task Name="PlcTask"><CycleTime>250</CycleTime><PouCall><Name>MAIN</Name></PouCall></Task></TcPlcObject>');
      const engineering = new EngineeringService({
        enabled: true, backend: "configuredProjectFiles", projectFiles: [{ path: project }, { path: task }],
      });
      expect(engineering.plcListTasks()).toMatchObject({ count: 200, truncated: true });
      expect(engineering.plcListTasks({ project: "PlcTask" }).tasks).toMatchObject([
        { name: "PlcTask", cycleTimeUs: 250, cycleTimeMs: 0.25, pouCalls: ["MAIN"], sourceFiles: [task] },
      ]);
      writeFileSync(project, '<TcSmProject><External File="PlcTask.TcTTO"/></TcSmProject>');
      expect(engineering.plcListTasks({ project: "Machine" }).tasks).toMatchObject([{ name: "PlcTask", sourceFiles: [task] }]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("reports truncated calls and instances on a merged task and keeps listing other projects", () => {
    const root = mkdtempSync(join(tmpdir(), "twincat-task-details-limit-"));
    try {
      const project = join(root, "Machine.tsproj");
      const other = join(root, "Other.tsproj");
      const calls = Array.from({ length: 101 }, (_, i) => `<PouCall><Name>Program${i}</Name></PouCall>`).join("");
      const instances = Array.from({ length: 101 }, (_, i) =>
        `<Instance Name="Instance${i}"><TaskPouOids><TaskPouOid Name="PlcTask"/></TaskPouOids></Instance>`).join("");
      writeFileSync(project, `<TcSmProject><Tasks><Task Name="PlcTask"/></Tasks>
        <External File="PlcTask.TcTTO"/>${instances}</TcSmProject>`);
      writeFileSync(join(root, "PlcTask.TcTTO"), `<TcPlcObject><Task Name="PlcTask">${calls}</Task></TcPlcObject>`);
      writeFileSync(other, '<TcSmProject><Tasks><Task Name="OtherTask"/></Tasks></TcSmProject>');
      const engineering = new EngineeringService({
        enabled: true, backend: "configuredProjectFiles", projectFiles: [{ path: project }, { path: other }],
      });

      const result = engineering.plcListTasks();
      expect(result).toMatchObject({ truncated: true, tasks: [
        { name: "PlcTask", pouCallsTruncated: true, instancesTruncated: true }, { name: "OtherTask" },
      ] });
      expect(result.tasks[0]?.pouCalls).toEqual(Array.from({ length: 100 }, (_, i) => "Program" + i));
      expect(result.tasks[0]?.instances.map(instance => instance.name))
        .toEqual(Array.from({ length: 100 }, (_, i) => "Instance" + i));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("caps saved project XML reads and reports when either listing omits referenced files", () => {
    const root = mkdtempSync(join(tmpdir(), "twincat-project-xml-limit-"));
    try {
      const project = join(root, "Machine.tsproj");
      const references = Array.from({ length: 512 }, (_, i) => `<External File="Part${i}.xti"/>`).join("");
      writeFileSync(project, `<TcSmProject><Tasks><Task Name="Included"/></Tasks><Mappings>
        <Link VarA="TIPC^MAIN.included" VarB="TIID^Channel 1"/></Mappings>${references}</TcSmProject>`);
      for (let i = 0; i < 511; i++) writeFileSync(join(root, `Part${i}.xti`), "<TcSmItem/>");

      const engineering = new EngineeringService({
        enabled: true, backend: "configuredProjectFiles", projectFiles: [{ path: project }],
      });
      const reads = vi.mocked(readFileSync);
      for (const list of [() => engineering.plcListTasks(), () => engineering.tcListIoLinks()]) {
        reads.mockClear();
        expect(list().truncated).toBe(false);
        expect(reads).toHaveBeenCalledTimes(512);
      }

      writeFileSync(join(root, "Part511.xti"), '<TcSmItem><Task Name="Omitted"/><VarLinks>' +
        '<Link VarA="TIPC^MAIN.omitted" VarB="TIID^Channel 2"/></VarLinks></TcSmItem>');
      reads.mockClear();
      expect(engineering.plcListTasks()).toMatchObject({ count: 1, truncated: true, tasks: [{ name: "Included" }] });
      expect(reads).toHaveBeenCalledTimes(512);
      reads.mockClear();
      expect(engineering.tcListIoLinks()).toMatchObject({
        total: 1, truncated: true, links: [{ plcVariable: "MAIN.included" }],
      });
      expect(reads).toHaveBeenCalledTimes(512);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("reads saved links in either orientation, filters before limiting, and leaves unclear directions unknown", () => {
    const root = mkdtempSync(join(tmpdir(), "twincat-io-mappings-"));
    try {
      const project = join(root, "Machine.tsproj");
      const external = join(root, "Links.xti");
      const io = "TIID^Device 1 (EtherCAT)^Term 2 (EL1008)";
      writeFileSync(project, `<TcSmProject><Mappings>
        <MappingInfo File="Links.xti"/>
        <MappingInfo><OwnerA Name="PLC Instance"><OwnerB Name="${io}">
          <Link VarA="PlcTask Inputs^MAIN.ready" VarB="Channel 1^Input"/>
          <Link VarA="PlcTask Inputs^MAIN.reset" VarB="Channel 2^Input"/>
        </OwnerB></OwnerA></MappingInfo>
      </Mappings></TcSmProject>`);
      writeFileSync(external, `<TcSmItem><VarLinks>
        <VarLink OwnerA="TIID^Device 1 (EtherCAT)^Term 3 (EL2008)" OwnerB="TIPC^PLC^PLC Instance" VarA="Channel 1^Output" VarB="PlcTask Outputs^MAIN.run"/>
        <Link VarA="TIPC^PLC^PLC Instance^MAIN.unknown" VarB="TIID^Device 2^Channel 1"/>
        <Link VarA="legacy.source" VarB="legacy.destination"/>
        <Link VarA="unknown.symbol" VarB="TIID^Device 3^Channel 3"/>
        <Link VarA="TIID^Device A^Channel 1" VarB="TIID^Device B^Channel 2"/>
        <Link VarA="missingPeer"/>
      </VarLinks></TcSmItem>`);
      const engineering = new EngineeringService({
        enabled: true, backend: "configuredProjectFiles", projectFiles: [{ path: project }],
      });

      expect(engineering.tcListIoLinks()).toMatchObject({
        total: 7, limit: 100, truncated: false,
        provenance: { source: "configuredProjectFile", editorState: "unknown" },
        links: [
          { ownerA: "PLC Instance", ownerB: io, varA: "PlcTask Inputs^MAIN.ready", varB: "Channel 1^Input",
            plcVariable: "MAIN.ready", ioChannel: io + "^Channel 1^Input", direction: "input", sourceFile: project },
          { plcVariable: "MAIN.reset", direction: "input" },
          { plcVariable: "MAIN.run", direction: "output", sourceFile: external },
          { plcVariable: "MAIN.unknown", ioChannel: "TIID^Device 2^Channel 1", direction: "unknown" },
          { varA: "legacy.source", varB: "legacy.destination", direction: "unknown" },
          { varA: "unknown.symbol", ioChannel: "TIID^Device 3^Channel 3" },
          { varA: "TIID^Device A^Channel 1", varB: "TIID^Device B^Channel 2", direction: "unknown" },
        ],
      });
      expect(engineering.tcListIoLinks({ project: "Machine", device: "el1008", direction: "input", limit: 1 }))
        .toMatchObject({ total: 2, truncated: true, links: [{ plcVariable: "MAIN.ready" }] });
      expect(engineering.tcListIoLinks({ symbol: "CHANNEL 1" })).toMatchObject({ total: 0, links: [] });
      expect(engineering.tcListIoLinks({ device: "CHANNEL 1" })).toMatchObject({ total: 4 });
      for (const device of ["device a", "device b"]) {
        expect(engineering.tcListIoLinks({ device })).toMatchObject({
          total: 1, links: [{ varA: "TIID^Device A^Channel 1", varB: "TIID^Device B^Channel 2" }],
        });
      }
      for (const symbol of ["MAIN.run", "PlcTask Outputs^MAIN.run"]) {
        expect(engineering.tcListIoLinks({ symbol, device: "El2008", direction: "output" }))
          .toMatchObject({ total: 1, links: [{ plcVariable: "MAIN.run" }] });
      }
      expect(engineering.tcListIoLinks({ symbol: "legacy.destination" })).toMatchObject({ total: 1 });
      expect(engineering.tcListIoLinks({ symbol: "unknown.symbol" })).toMatchObject({ total: 0 });
      expect(engineering.tcListIoLinks({ project: "Other" })).toMatchObject({ total: 0, links: [] });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("reads PLC POUs, code text, and library references from PLC project files", () => {
    const root = mkdtempSync(join(tmpdir(), "twincat-engineering-plc-"));
    mkdirSync(join(root, "POUs"), { recursive: true });
    mkdirSync(join(root, "GVLs"), { recursive: true });
    mkdirSync(join(root, "DUTs"), { recursive: true });

    const projectPath = join(root, "PlcProject.plcproj");
    const mainPath = join(root, "POUs", "MAIN.TcPOU");
    const fbPath = join(root, "POUs", "FB_Valve.TcPOU");
    const functionPath = join(root, "POUs", "F_Calc.TcPOU");
    const gvlPath = join(root, "GVLs", "GVL_Machine.TcGVL");
    const dutPath = join(root, "DUTs", "ST_Status.TcDUT");

    writeFileSync(
      projectPath,
      [
        "<Project>",
        "  <ItemGroup>",
        '    <Compile Include="POUs\\MAIN.TcPOU" />',
        '    <Compile Include="POUs\\FB_Valve.TcPOU" />',
        '    <Compile Include="POUs\\F_Calc.TcPOU" />',
        '    <Compile Include="GVLs\\GVL_Machine.TcGVL" />',
        '    <Compile Include="DUTs\\ST_Status.TcDUT" />',
        '    <PlaceholderReference Include="Tc2_Standard" Version="3.3.3.0" Namespace="Tc2_Standard" />',
        "  </ItemGroup>",
        "</Project>",
      ].join("\n"),
    );
    writeFileSync(
      fbPath,
      [
        "<TcPlcObject>",
        '  <POU Name="FB_Valve" SpecialFunc="None">',
        "    <Declaration><![CDATA[FUNCTION_BLOCK FB_Valve",
        "VAR_INPUT",
        "  bOpen : BOOL;",
        "END_VAR]]></Declaration>",
        "    <Implementation>",
        "      <ST><![CDATA[]]></ST>",
        "    </Implementation>",
        '    <Method Name="Reset">',
        "      <Declaration><![CDATA[METHOD Reset : BOOL",
        "VAR_INPUT",
        "  bForce : BOOL;",
        "END_VAR]]></Declaration>",
        "      <Implementation>",
        "        <ST><![CDATA[Reset := bForce;]]></ST>",
        "      </Implementation>",
        "    </Method>",
        "  </POU>",
        "</TcPlcObject>",
      ].join("\n"),
    );
    writeFileSync(
      functionPath,
      [
        "<TcPlcObject>",
        '  <POU Name="F_Calc" SpecialFunc="None">',
        "    <Declaration><![CDATA[FUNCTION F_Calc : INT",
        "VAR_INPUT",
        "  nValue : INT;",
        "END_VAR]]></Declaration>",
        "    <Implementation>",
        "      <ST><![CDATA[F_Calc := nValue + 1;]]></ST>",
        "    </Implementation>",
        "  </POU>",
        "</TcPlcObject>",
      ].join("\n"),
    );
    writeFileSync(
      mainPath,
      [
        "<TcPlcObject>",
        '  <POU Name="MAIN" SpecialFunc="PROGRAM">',
        "    <Declaration><![CDATA[PROGRAM MAIN",
        "VAR",
        "  fbValve : FB_Valve;",
        "END_VAR]]></Declaration>",
        "    <Implementation>",
        "      <ST><![CDATA[fbValve.Open();]]></ST>",
        "    </Implementation>",
        "  </POU>",
        "</TcPlcObject>",
      ].join("\n"),
    );
    writeFileSync(
      gvlPath,
      [
        "<TcPlcObject>",
        '  <GVL Name="GVL_Machine">',
        "    <Declaration><![CDATA[VAR_GLOBAL",
        "  bReady : BOOL;",
        "END_VAR]]></Declaration>",
        "  </GVL>",
        "</TcPlcObject>",
      ].join("\n"),
    );
    writeFileSync(
      dutPath,
      [
        "<TcPlcObject>",
        '  <DUT Name="ST_Status">',
        "    <Declaration><![CDATA[TYPE ST_Status :",
        "STRUCT",
        "  nCode : INT;",
        "END_STRUCT",
        "END_TYPE]]></Declaration>",
        "  </DUT>",
        "</TcPlcObject>",
      ].join("\n"),
    );

    const engineering = new EngineeringService({
      enabled: true,
      backend: "configuredProjectFiles",
      workbenchName: "Machine",
      projectFiles: [{ path: projectPath, type: "plc" }],
    });

    try {
      const pous = engineering.plcListPous();
      expect(pous.pous.map((pou) => pou.name).sort()).toEqual([
        "FB_Valve",
        "F_Calc",
        "GVL_Machine",
        "MAIN",
        "Reset",
        "ST_Status",
      ]);
      expect(pous.pous.find((pou) => pou.name === "MAIN")).toMatchObject({
        kind: "program",
      });
      expect(pous.pous.find((pou) => pou.name === "MAIN")?.resourceUri).toMatch(
        /^plcc:\/\/pou\?/,
      );
      expect(pous.pous.find((pou) => pou.name === "FB_Valve")).toMatchObject({
        kind: "functionBlock",
      });
      expect(pous.pous.find((pou) => pou.name === "F_Calc")).toMatchObject({
        kind: "function",
      });
      expect(pous.pous.find((pou) => pou.name === "Reset")).toMatchObject({
        qualifiedName: "FB_Valve.Reset",
        kind: "method",
      });

      const functionBlocks = engineering.plcListPous({
        kind: "functionBlock",
      });
      expect(functionBlocks.pous.map((pou) => pou.name)).toEqual(["FB_Valve"]);

      const methods = engineering.plcListPous({ kind: "method" });
      expect(methods.pous.map((pou) => pou.qualifiedName)).toEqual([
        "FB_Valve.Reset",
      ]);

      const main = engineering.plcReadPou({ pou: "MAIN" });
      expect(main.pou.provenance).toEqual({
        source: "configuredProjectFile",
        editorState: "unknown",
        fileDigestSha256: expect.stringMatching(/^[0-9a-f]{64}$/),
        textRepresentation: "normalizedSections",
      });
      writeFileSync(main.pou.sourceFile, Buffer.concat([readFileSync(main.pou.sourceFile), Buffer.from("\n")]));
      const changedFileSnapshot = engineering.plcReadPou({ pou: "MAIN" }).pou;
      expect(changedFileSnapshot.rawText).toBe(main.pou.rawText);
      expect(changedFileSnapshot.provenance.fileDigestSha256).not.toBe(main.pou.provenance.fileDigestSha256);
      expect(main.pou.declaration).toContain("PROGRAM MAIN");
      expect(main.pou.implementation).toContain("fbValve.Open");

      const mainResource = engineering.tcResourceRead({
        uri: main.pou.resourceUri!,
        limitBytes: 1024,
      });
      expect(mainResource).toMatchObject({
        scheme: "plcc",
        kind: "plcObject",
        available: true,
        data: { pou: { name: "MAIN", kind: "program" } },
      });
      expect(mainResource.text).toContain("PROGRAM MAIN");

      const reset = engineering.plcReadPou({ pou: "FB_Valve.Reset" });
      expect(reset.pou.declaration).toContain("METHOD Reset");
      expect(reset.pou.implementation).toContain("Reset := bForce");

      const matches = engineering.plcSearchCode({ query: "fbValve" });
      expect(matches.matches[0]).toMatchObject({
        pou: { name: "MAIN" },
        section: "declaration",
      });

      const limitedMatches = engineering.plcSearchCode({
        query: "fbValve.Open",
        limit: 1,
      });
      expect(limitedMatches).toMatchObject({
        count: 1,
        truncated: false,
      });

      const fbMatches = engineering.plcSearchCode({
        query: "bOpen",
        kind: "functionBlock",
      });
      expect(fbMatches.matches[0]).toMatchObject({
        pou: { name: "FB_Valve", kind: "functionBlock" },
      });

      const methodMatches = engineering.plcSearchCode({
        query: "bForce",
        kind: "method",
      });
      expect(methodMatches.matches[0]).toMatchObject({
        pou: { qualifiedName: "FB_Valve.Reset", kind: "method" },
      });

      const description = engineering.plcDescribePou({ pou: "GVL_Machine" });
      expect(description).toMatchObject({
        pou: { kind: "gvl" },
        declarationLineCount: 3,
      });

      const libraries = engineering.plcListLibraries();
      expect(libraries.libraries[0]).toMatchObject({
        name: "Tc2_Standard",
        version: "3.3.3.0",
        namespace: "Tc2_Standard",
        sourceFileUri: expect.stringMatching(/^tcfile:\/\/file\?/),
      });

      const library = engineering.plcDescribeLibrary({
        library: "Tc2_Standard",
      });
      expect(library.library.name).toBe("Tc2_Standard");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("reports bounded unavailable build and engineering error surfaces", () => {
    const root = mkdtempSync(join(tmpdir(), "twincat-engineering-build-"));
    const projectPath = join(root, "Machine.tsproj");
    writeFileSync(
      projectPath,
      [
        '<Project Name="Machine">',
        "  <ItemGroup>",
        '    <TcSmProject Include="Machine.xti" />',
        "  </ItemGroup>",
        "</Project>",
      ].join("\n"),
    );

    const engineering = new EngineeringService({
      enabled: true,
      backend: "configuredProjectFiles",
      workbenchName: "Machine",
      projectFiles: [{ path: projectPath, type: "sysManager" }],
    });

    try {
      const build = engineering.tcBuildProject({ project: "Machine" });
      expect(build).toMatchObject({
        scope: "twinCatProject",
        status: "unavailable",
        available: false,
        project: { name: "Machine" },
        safetyBoundary: {
          activateConfiguration: false,
          download: false,
          login: false,
          run: false,
          stop: false,
        },
      });
      expect(build.output.text).toContain("No Activate Configuration");

      const buildAndErrors = engineering.tcBuildAndGetErrors({ limit: 5 });
      expect(buildAndErrors).toMatchObject({
        build: { status: "unavailable" },
        errors: [],
        warnings: [],
        count: 0,
        truncated: false,
      });

      const errors = engineering.tcErrorList({
        severity: ["error", "warning"],
        limit: 5,
      });
      expect(errors).toMatchObject({
        available: false,
        issues: [],
        count: 0,
        truncated: false,
      });

      const output = engineering.tcOutputRead({
        channel: "build",
        limitBytes: 1024,
      });
      expect(output).toMatchObject({
        available: false,
        channel: "build",
        bytesRead: 0,
        truncated: false,
      });

      const context = engineering.tcErrorContext({
        file: projectPath,
        line: 2,
        contextLines: 1,
      });
      expect(context).toMatchObject({
        available: true,
        file: projectPath,
        line: 2,
        provenance: { source: "configuredProjectFile", editorState: "unknown" },
        context: {
          startLine: 1,
          endLine: 3,
        },
      });
      expect(context.context?.text).toContain("<ItemGroup>");
      expect(engineering.tcErrorContext({ file: projectPath, line: 999999 })).toMatchObject({
        available: false, line: 999999,
        provenance: { source: "configuredProjectFile", editorState: "unknown" },
      });

      const project = engineering.listProjects().projects[0]!;
      const fileResource = engineering.tcResourceRead({
        uri: project.resourceUri!,
        limitBytes: 1024,
      });
      expect(fileResource).toMatchObject({
        scheme: "tcfile",
        kind: "file",
        available: true,
      });
      expect(fileResource.text).toContain("<Project");

      const folderResource = engineering.tcResourceRead({
        uri: project.folderUri!,
      });
      expect(folderResource).toMatchObject({
        scheme: "tcfolder",
        kind: "folder",
        available: true,
        data: { entries: expect.arrayContaining([expect.objectContaining({ name: "Machine.tsproj" })]) },
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("explores HMI projects, preview metadata, and referenced artifacts read-only", () => {
    const root = mkdtempSync(join(tmpdir(), "twincat-engineering-hmi-"));
    mkdirSync(join(root, "Views"), { recursive: true });
    mkdirSync(join(root, "Controls"), { recursive: true });

    const projectPath = join(root, "HmiProject.hmiproj");
    const plcProjectPath = join(root, "PlcProject.plcproj");
    const viewPath = join(root, "Views", "Main.view");
    const controlPath = join(root, "Controls", "Valve.control");

    writeFileSync(
      projectPath,
      [
        '<Project Name="HmiProject">',
        "  <Settings>",
        "    <RouterPort>48898</RouterPort>",
        "    <ServerPort>1010</ServerPort>",
        "  </Settings>",
        "  <ItemGroup>",
        '    <View Include="Views\\Main.view" />',
        '    <Control Include="Controls\\Valve.control" />',
        "  </ItemGroup>",
        "</Project>",
      ].join("\n"),
    );
    writeFileSync(
      plcProjectPath,
      [
        '<Project Name="PlcProject">',
        "  <Settings>",
        "    <RouterPort>49999</RouterPort>",
        "    <ServerPort>2020</ServerPort>",
        "  </Settings>",
        "  <ItemGroup>",
        '    <View Include="Views\\Main.view" />',
        "  </ItemGroup>",
        "</Project>",
      ].join("\n"),
    );
    writeFileSync(viewPath, "<View Name=\"Main\" />");
    writeFileSync(controlPath, "<Control Name=\"Valve\" />");

    const engineering = new EngineeringService({
      enabled: true,
      backend: "configuredProjectFiles",
      workbenchName: "Machine",
      projectFiles: [
        { path: projectPath, type: "hmi" },
        { path: plcProjectPath, type: "plc" },
      ],
    });

    try {
      const state = engineering.hmiState();
      expect(state).toMatchObject({
        count: 1,
        activeConnection: { available: false },
        projects: [
          {
            project: { name: "HmiProject", type: "hmi" },
            routerPort: 48898,
            serverPort: 1010,
            artifactCount: 2,
            previewAvailable: false,
          },
        ],
      });

      const projects = engineering.hmiListProjects();
      expect(projects.projects[0]?.project.resourceUri).toMatch(/^tcfile:\/\/file\?/);

      const preview = engineering.hmiPreviewInfo({ project: "HmiProject" });
      expect(preview).toMatchObject({
        available: false,
        project: { name: "HmiProject" },
        routerPort: 48898,
        serverPort: 1010,
      });

      const controls = engineering.hmiListControls({ limit: 5 });
      expect(controls).toMatchObject({
        available: true,
        count: 2,
        truncated: false,
      });
      expect(controls.controls.map((entry) => entry.kind).sort()).toEqual([
        "control",
        "view",
      ]);
      expect(controls.controls[0]?.resourceUri).toMatch(/^tcfile:\/\/file\?/);

      const viewOnly = engineering.hmiListControls({ kind: "view" });
      expect(viewOnly.controls.map((entry) => entry.name)).toEqual(["Main"]);

      expect(engineering.hmiState({ project: "PlcProject" })).toMatchObject({
        count: 0,
        projects: [],
      });
      expect(
        engineering.hmiPreviewInfo({ project: "PlcProject" }),
      ).toMatchObject({
        available: false,
        reason: "No configured HMI project was found.",
      });
      expect(
        engineering.hmiListControls({ project: "PlcProject" }),
      ).toMatchObject({
        available: false,
        count: 0,
        controls: [],
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
