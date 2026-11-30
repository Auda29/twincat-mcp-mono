using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Security;
using System.Reflection;
using System.Reflection.Emit;
using System.Runtime.InteropServices;
using System.Threading;
using System.Web.Script.Serialization;
using EnvDTE;
using TCatSysManagerLib;
using TwinCatMcp.Engineering.Host;
sealed class EventsFixture : Events, _dispBuildEvents_Event
{
    public object BuildEvents { get { return this; } }
    public event Action<string,string> OnBuildBegin;
    public event Action<string,string,string> OnBuildProjConfigBegin;
    private Action<string,string,string,string,bool> projectDone;
    internal bool FailThirdSubscription;
    public event Action<string,string,string,string,bool> OnBuildProjConfigDone { add { if (FailThirdSubscription) throw new InvalidOperationException("fixture subscription failure"); projectDone += value; } remove { projectDone -= value; } }
    public event Action<string,string> OnBuildDone;
    internal int HandlerCount { get { return (OnBuildBegin == null ? 0 : OnBuildBegin.GetInvocationList().Length) + (OnBuildProjConfigBegin == null ? 0 : OnBuildProjConfigBegin.GetInvocationList().Length) + (projectDone == null ? 0 : projectDone.GetInvocationList().Length) + (OnBuildDone == null ? 0 : OnBuildDone.GetInvocationList().Length); } }
    internal void Emit() { if (OnBuildBegin != null) OnBuildBegin("vsBuildScopeProject", "vsBuildActionBuild"); if (OnBuildProjConfigBegin != null) OnBuildProjConfigBegin("p","Debug","TwinCAT RT (x64)"); if (projectDone != null) projectDone("p","Debug","TwinCAT RT (x64)","",true); if (OnBuildDone != null) OnBuildDone("vsBuildScopeProject", "vsBuildActionBuild"); }
}
sealed class Collection : Projects, Documents, SolutionContexts
{
    internal readonly List<object> Values = new List<object>();
    public int Count { get { return Values.Count; } }
    public object Item(object index) { return Values[Convert.ToInt32(index) - 1]; }
}
sealed class DocumentFixture : Document { public bool Saved {get;set;} public string FullName {get;set;} }
sealed class ProjectFixture : Project
{
    public string FileName {get;set;} public string Kind {get;set;} public object Object {get;set;}
    public object ProjectItems {get { return null; }} public bool Saved {get;set;}
    internal Exception UniqueNameError;
    private string uniqueName;
    public string UniqueName {
        get { if (UniqueNameError != null) throw UniqueNameError; return uniqueName; }
        set { uniqueName = value; }
    }
    public string FullName {get;set;}
}
sealed class ContextFixture : SolutionContext { public string ProjectName {get;set;} public bool ShouldBuild {get;set;} public string ConfigurationName {get;set;} public string PlatformName {get;set;} }
sealed class Configuration : EnvDTE80.SolutionConfiguration2 { public string Name {get;set;} public string PlatformName {get;set;} public object SolutionContexts {get;set;} }
sealed class Dependency : BuildDependency { public object Project {get;set;} public object RequiredProjects {get;set;} }
sealed class Dependencies : BuildDependencies { public object Value; public object Item(object index) { return Value; } }
sealed class Build : SolutionBuild
{
    public string BuildState {get { return "vsBuildStateDone"; }} public int LastBuildInfo {get { return 0; }}
    public object ActiveConfiguration {get;set;} public object BuildDependencies {get;set;}
    internal string Configuration, Project; internal bool Wait; internal int Calls;
    public void BuildProject(string configuration, string project, bool wait) { Configuration = configuration; Project = project; Wait = wait; Calls++; }
}
sealed class SolutionFixture : Solution { public string FullName {get;set;} public bool Saved {get;set;} public Projects Projects {get;set;} public SolutionBuild SolutionBuild {get;set;} }
sealed class DteFixture : DTE, EnvDTE80.DTE2
{
    public Events Events {get;set;}
    public Solution Solution {get;set;}
    public Documents Documents {get;set;}
    public Windows Windows {get;set;}
    internal Func<EnvDTE80.ToolWindows> ReadToolWindows;
    public EnvDTE80.ToolWindows ToolWindows { get { return ReadToolWindows?.Invoke(); } }
}

sealed class OutputFixture : Windows, Window, OutputWindow, OutputWindowPanes, OutputWindowPane, TextDocument
{
    internal string Text;
    internal bool PaneAvailable = true;
    internal int LastReadLength;
    Window Windows.Item(object index) { return (string)index == "{34E76E81-EE4A-11D0-AE2E-00A0C90FFFC3}" ? this : null; }
    OutputWindowPane OutputWindowPanes.Item(object index) { return PaneAvailable && (string)index == "{1BD8A850-02D1-11D1-BEE7-00A0C913D1F8}" ? this : null; }
    public object Object { get { return this; } }
    public OutputWindowPanes OutputWindowPanes { get { return this; } }
    public TextDocument TextDocument { get { return this; } }
    public TextPoint StartPoint { get { return new Point(this, 1); } }
    public TextPoint EndPoint { get { return new Point(this, Text.Length + 1); } }

    private sealed class Point : EditPoint
    {
        private readonly OutputFixture output;
        public int AbsoluteCharOffset {get; private set;}
        internal Point(OutputFixture output, int offset) { this.output = output; AbsoluteCharOffset = offset; }
        public EditPoint CreateEditPoint() { return new Point(output, AbsoluteCharOffset); }
        public void MoveToAbsoluteOffset(int offset) { AbsoluteCharOffset = offset; }
        public string GetText(object point)
        {
            output.LastReadLength = ((TextPoint)point).AbsoluteCharOffset - AbsoluteCharOffset;
            return output.Text.Substring(AbsoluteCharOffset - 1, output.LastReadLength);
        }
    }
}

sealed class ErrorListFixture : EnvDTE80.ToolWindows, EnvDTE80.ErrorList, EnvDTE80.ErrorItems
{
    internal int ReadCount;
    internal Func<int, EnvDTE80.ErrorItem> ReadItem;
    public EnvDTE80.ErrorList ErrorList { get { return this; } }
    public EnvDTE80.ErrorItems ErrorItems { get { return this; } }
    public int Count {get;set;}
    public EnvDTE80.ErrorItem Item(object index) { ReadCount++; return ReadItem((int)index); }
}

sealed class DiagnosticFixture : EnvDTE80.ErrorItem
{
    public EnvDTE80.vsBuildErrorLevel ErrorLevel {get;set;}
    public string Description { get { return new string('d', 600); } }
    public string FileName { get { return "Main.TcPOU"; } }
    public int Line { get { return 42; } }
    public int Column { get { return 7; } }
    public string Project { get { return "FixturePLC"; } }
}
sealed class TcManager : ITcSysManager, ITcSysManager7, ITcSysManager2
{
    public object ConfigurationManager {get;set;}
    internal object Root;
    internal Func<string> ReadTarget = () => "1.2.3.4.5.6";
    public object LookupTreeItem(string name) { return name == "TIPC" ? Root : null; }
    public string GetTargetNetId() { return ReadTarget(); }
}
sealed class TcConfig : ITcConfigManager { public string ActiveTargetPlatform {get;set;} }
sealed class Tree : ITcSmTreeItem, ITcProjectRoot, ITcPlcOnline
{
    internal string Xml; internal object ChildItem;
    public int ChildCount { get { return ChildItem == null ? 0 : 1; } }
    public object this[int index] { get { return index == 1 ? ChildItem : null; } }
    public string ProduceXml(bool recursive) { if (recursive) throw new Exception("unexpected recursive traversal"); return Xml; }
    public ITcSmTreeItem NestedProject {get;set;}
    public bool IsLoggedIn {get;set;}
}
static class Checks
{
    sealed class Inline : SynchronizationContext { public override void Post(SendOrPostCallback callback, object state) { callback(state); } }
    static void CompetingInterface(string assemblyName, params string[] names) {
        var assembly = AppDomain.CurrentDomain.DefineDynamicAssembly(new AssemblyName(assemblyName), AssemblyBuilderAccess.Run);
        var module = assembly.DefineDynamicModule(assemblyName);
        foreach (var name in names) module.DefineType(name, TypeAttributes.Public | TypeAttributes.Interface | TypeAttributes.Abstract).CreateType();
    }
    static void Require(bool value, string name) { if (!value) throw new Exception(name); }
    static void Refused(Action a, string code) { try { a(); } catch (NativeBuildException e) { Require(e.Code == code, "expected " + code + " got " + e.Code); return; } throw new Exception("missing refusal " + code); }
    static void CheckDependencyIdentity(BuildDteAdapter adapter, string sln, string plc, ContextFixture context,
        ProjectFixture dependencyOwner, Dependency dependency)
    {
        dependencyOwner.FullName = plc;
        dependencyOwner.UniqueName = "Other.plcproj";
        Refused(() => adapter.Prepare(sln, plc, _ => false), "dependency_identity_mismatch");

        context.ProjectName = Path.GetFileName(plc);
        dependencyOwner.UniqueNameError = new COMException("Fixture UniqueName E_FAIL", unchecked((int)0x80004005));
        var target = adapter.Prepare(sln, plc, _ => false);
        Require(target.UniqueName == context.ProjectName && target.ProjectFile == plc, "reflected E_FAIL falls back to the exact PLC path");

        dependencyOwner.FullName = Path.Combine(Path.GetDirectoryName(plc), "Other", Path.GetFileName(plc));
        Refused(() => adapter.Prepare(sln, plc, _ => false), "dependency_identity_mismatch");
        dependencyOwner.FullName = plc;

        dependency.RequiredProjects = new object[] { new object() };
        Refused(() => adapter.Prepare(sln, plc, _ => false), "build_dependencies_not_supported");
        dependency.RequiredProjects = new object[0];

        dependencyOwner.UniqueNameError = new COMException("Fixture UniqueName E_ACCESSDENIED", unchecked((int)0x80070005));
        Refused(() => adapter.Prepare(sln, plc, _ => false), "build_dependency_evidence_unavailable");
        dependencyOwner.UniqueNameError = new InvalidOperationException("Fixture UniqueName failure");
        Refused(() => adapter.Prepare(sln, plc, _ => false), "build_dependency_evidence_unavailable");

        context.ProjectName = plc;
        dependencyOwner.UniqueName = plc;
        dependencyOwner.UniqueNameError = null;
    }

    static void CheckIdeSnapshots(DteFixture dte, EngineeringInteropTypes trusted, HostContext host, EventsFixture events)
    {
        var current = host;
        var levels = new[] { EnvDTE80.vsBuildErrorLevel.vsBuildErrorLevelHigh,
            EnvDTE80.vsBuildErrorLevel.vsBuildErrorLevelMedium, EnvDTE80.vsBuildErrorLevel.vsBuildErrorLevelLow };
        var errorList = new ErrorListFixture {
            Count = 4, ReadItem = index => new DiagnosticFixture { ErrorLevel = levels[(index - 1) % levels.Length] }
        };
        var output = new OutputFixture { Text = "small pane output" };
        dte.ReadToolWindows = () => errorList;
        dte.Windows = output;
        using (var provider = new EngineeringProvider(dte, _ => false, () => current,
            _ => throw new Exception("Snapshot must not request approval"), new Inline(), interopTypes: trusted))
        {
            var json = new JavaScriptSerializer();
            Dictionary<string, object> Dispatch(string operation, object arguments)
            {
                var request = json.Serialize(new { protocolVersion = 1, sessionId = host.SessionId, operationId = Guid.NewGuid(), operation,
                    expected = new { idePid = host.IdePid, ideStartedUtc = host.IdeStartedUtc.ToString("o"), solutionFile = host.SolutionFile,
                        projectFile = host.ProjectFile, contextEpoch = host.ContextEpoch }, arguments });
                var response = Fields(json.DeserializeObject(provider.DispatchAsync(request, CancellationToken.None).GetAwaiter().GetResult()));
                Require(!response.ContainsKey("diagnostics") && !response.ContainsKey("output") &&
                    !Fields(response["provenance"]).ContainsKey("buildOperationId"), "snapshots do not carry build evidence");
                return response;
            }
            var all = Dispatch("ide.diagnostics.read", new { });
            var allResult = Fields(all["result"]);
            var rows = ((object[])allResult["items"]).Select(Fields).ToArray();
            Require((string)all["status"] == "succeeded" && (string)Fields(all["provenance"])["source"] == "ide_error_list_snapshot" &&
                (string)allResult["severityFilter"] == "all" && !(bool)allResult["truncated"] && (int)allResult["totalObserved"] == 4,
                "default Error List snapshot");
            Require(rows.Select(r => (string)r["severity"]).SequenceEqual(new[] { "error", "warning", "message", "error" }) &&
                ((string)rows[0]["description"]).Length == 512 && (string)rows[0]["fileName"] == "Main.TcPOU" &&
                (int)rows[0]["line"] == 42 && (int)rows[0]["column"] == 7 && (string)rows[0]["project"] == "FixturePLC",
                "mapped and bounded Error List item fields");
            var filtered = Fields(Dispatch("ide.diagnostics.read", new { severity = "error", limit = 1 })["result"]);
            Require((string)filtered["severityFilter"] == "error" && ((object[])filtered["items"]).Length == 1 &&
                (int)filtered["totalObserved"] == 2 && (bool)filtered["truncated"], "filtered Error List reports another match");
            var exact = Fields(Dispatch("ide.diagnostics.read", new { severity = "warning", limit = 1 })["result"]);
            Require((int)exact["totalObserved"] == 1 && !(bool)exact["truncated"], "an exact filtered page is complete");
            errorList.Count = int.MaxValue; errorList.ReadCount = 0;
            errorList.ReadItem = _ => new DiagnosticFixture { ErrorLevel = EnvDTE80.vsBuildErrorLevel.vsBuildErrorLevelHigh };
            var budget = Fields(Dispatch("ide.diagnostics.read", new { severity = "message" })["result"]);
            Require((int)budget["totalObserved"] == 0 && (bool)budget["truncated"] && errorList.ReadCount == 500,
                "large Error List traversal is bounded even without matches");

            var pane = Dispatch("ide.output.read", new { });
            var paneResult = Fields(pane["result"]);
            Require((string)Fields(pane["provenance"])["source"] == "ide_output_snapshot" && (bool)paneResult["available"] &&
                !(bool)paneResult["truncated"] && (string)paneResult["text"] == output.Text, "short Build Output snapshot");
            output.Text = new string('a', 600000) + new string((char)0x00e9, 40000) + "latest";
            var tail = Fields(Dispatch("ide.output.read", new { })["result"]);
            Require((bool)tail["truncated"] && output.LastReadLength == 65536 &&
                (string)tail["text"] == new string((char)0x00e9, 32765) + "latest", "bounded UTF-8 tail retains latest output");
            Require(events.HandlerCount == 0, "reading IDE snapshots never subscribes to build events");
            using (var adapter = new BuildDteAdapter(dte, trusted))
            {
                Require(adapter.ReadOutput() == null, "build capture retains its original oversized output policy");
                output.Text = new string('a', 70000);
                Require(adapter.ReadOutput() == output.Text, "build capture still reads complete output within its own bound");
            }
            output.PaneAvailable = false;
            Require((string)Dispatch("ide.output.read", new { })["error"] == "ide_output_unavailable", "missing pane fails closed");
            dte.ReadToolWindows = () => null;
            Require((string)Dispatch("ide.diagnostics.read", new { })["error"] == "ide_error_list_unavailable", "missing ToolWindows fails closed");
            dte.ReadToolWindows = () => {
                current = new HostContext(host.SessionId, host.IdePid, host.IdeStartedUtc, host.SolutionFile, host.ProjectFile, "changed");
                return errorList;
            };
            Require((string)Dispatch("ide.diagnostics.read", new { limit = 1 })["status"] == "conflict",
                "changed context discards a completed snapshot");
            current = host;
            Require((string)Dispatch("diagnostics.read", new { })["status"] == "refused" &&
                (string)Dispatch("output.read", new { targetOperationId = Guid.NewGuid() })["status"] == "refused",
                "build-owned reads never fall back to the IDE snapshot");
        }
        dte.ReadToolWindows = null;
        dte.Windows = null;
    }

    static Dictionary<string, object> Fields(object value) { return (Dictionary<string, object>)value; }

    static void Main()
    {
        string dir = Path.Combine(Path.GetTempPath(), "build-adapter-" + Guid.NewGuid().ToString("N")); Directory.CreateDirectory(dir);
        try {
            string sln = Path.Combine(dir,"Test.sln"), plc = Path.Combine(dir,"PLC.plcproj"), tsproj = Path.Combine(dir,"Owner.tsproj");
            File.WriteAllText(plc, @"<Project><Import Project=""$(MSBuildExtensionsPath)\Beckhoff\TwinCAT\v3.1\TcPlcProject.targets"" /></Project>");
            var events = new EventsFixture(); var platform = new TcConfig { ActiveTargetPlatform = "TwinCAT RT (x64)" };
            var nestedPlc = new Tree { IsLoggedIn = true };
            var root = new Tree { ChildItem = new Tree { NestedProject = nestedPlc,
                Xml = "<TreeItem><ItemType>56</ItemType><ItemSubTypeName>Plc Project</ItemSubTypeName><PlcProjectDef><ProjectPath>" + SecurityElement.Escape(plc) + "</ProjectPath><ProjectType>Plc Project</ProjectType></PlcProjectDef></TreeItem>" } };
            var manager = new TcManager { ConfigurationManager = platform, Root = root };
            var owner = new ProjectFixture { FileName = tsproj, Saved = true, Object = manager, UniqueName = "Owner" };
            var projects = new Collection(); projects.Values.Add(owner);
            var documents = new Collection(); var document = new DocumentFixture { Saved = true, FullName = Path.Combine(dir,"Main.TcPOU") }; documents.Values.Add(document);
            var context = new ContextFixture { ProjectName = plc, ShouldBuild = true, ConfigurationName = "Debug", PlatformName = "TwinCAT RT (x64)" };
            var contexts = new Collection(); contexts.Values.Add(context);
            var config = new Configuration { Name = "Debug", PlatformName = "TwinCAT RT (x64)", SolutionContexts = contexts };
            var dependencyOwner = new ProjectFixture { UniqueName = plc }; var dependency = new Dependency { Project = dependencyOwner, RequiredProjects = new object[0] };
            var build = new Build { ActiveConfiguration = config, BuildDependencies = new Dependencies { Value = dependency } };
            var solution = new SolutionFixture { FullName = sln, Saved = true, Projects = projects, SolutionBuild = build };
            var dte = new DteFixture { Events = events, Solution = solution, Documents = documents };
            events.FailThirdSubscription = true;
            Refused(() => { using (var failed = new BuildDteAdapter(dte)) { } }, "build_events_unavailable");
            Require(events.HandlerCount == 0 && build.Calls == 0, "partial subscription failure cleans up the first two handlers without submitting a build");
            events.FailThirdSubscription = false;
            using (var adapter = new BuildDteAdapter(dte)) {
                bool begin = false, done = false; adapter.BuildBegin += x => begin = x; adapter.BuildDone += x => done = x;
                events.Emit(); Require(begin && done, "reflection event subscriptions");
                var target = adapter.Prepare(sln, plc, _ => false);
                Require(target.ProjectFile == plc && target.OwningProjectFile == tsproj && target.UniqueName == plc, "exact association");
                adapter.Start(target);
                Require(build.Calls == 1 && build.Project == plc && build.Project != tsproj && !build.Wait && build.Configuration == "Debug|TwinCAT RT (x64)", "only exact PLC build submitted without waiting");
                config.PlatformName = "TwinCAT RT (x86)"; Refused(() => adapter.Prepare(sln, plc, _ => false), "solution_platform_mismatch"); config.PlatformName = "TwinCAT RT (x64)";
                platform.ActiveTargetPlatform = "TwinCAT RT (x86)"; Refused(() => adapter.Prepare(sln, plc, _ => false), "solution_platform_mismatch"); platform.ActiveTargetPlatform = "TwinCAT RT (x64)";
                context.PlatformName = "TwinCAT RT (x86)"; Refused(() => adapter.Prepare(sln, plc, _ => false), "build_configuration_mismatch"); context.PlatformName = "TwinCAT RT (x64)";
                dependency.RequiredProjects = new object[] { new object() }; Refused(() => adapter.Prepare(sln, plc, _ => false), "build_dependencies_not_supported");
                dependency.RequiredProjects = null; Refused(() => adapter.Prepare(sln, plc, _ => false), "build_dependencies_not_supported"); dependency.RequiredProjects = new object[0];
                CheckDependencyIdentity(adapter, sln, plc, context, dependencyOwner, dependency);
                Refused(() => adapter.Prepare(sln, plc, null), "unknown_dirty_state");
                foreach (var path in new[] { plc, sln, tsproj })
                {
                    Refused(() => adapter.Prepare(sln, plc, file => file == path), "unsaved_project_changes");
                    Refused(() => adapter.Prepare(sln, plc, file => file == path ? (bool?)null : false), "unknown_dirty_state");
                }
                Refused(() => adapter.Prepare(sln, plc, file => file == plc ? (bool?)null : file == tsproj), "unsaved_project_changes");
                Refused(() => adapter.Prepare(sln, plc, file =>
                {
                    if (file == plc) throw new InvalidOperationException("fixture dirty-state callback failure");
                    return file == tsproj;
                }), "unsaved_project_changes");
                bool laterCallbackCalled = false;
                Refused(() => adapter.Prepare(sln, plc, file =>
                {
                    if (file == plc) return true;
                    laterCallbackCalled = true;
                    throw new InvalidOperationException("fixture dirty-state callback failure");
                }), "unsaved_project_changes");
                Require(!laterCallbackCalled, "confirmed dirty state stops later callbacks");
                Refused(() => adapter.Prepare(sln, plc, file =>
                {
                    if (file == sln) throw new InvalidOperationException("fixture dirty-state callback failure");
                    return false;
                }), "unknown_dirty_state");
                document.Saved = false; Refused(() => adapter.Prepare(sln, plc, _ => false), "dirty_or_unknown_document"); document.Saved = true;
                Refused(() => adapter.Prepare(sln, plc, path => path == document.FullName ? (bool?)null : false), "dirty_or_unknown_document");
                Require(build.Calls == 1, "rejected cases do not submit build");
            }
            Require(events.HandlerCount == 0, "baseline adapter unsubscribed");
            var envAssembly = typeof(DTE).Assembly; var tcAssembly = typeof(ITcSysManager).Assembly;
            var calls = new Dictionary<string, int>();
            Func<string, Type> binding = name => {
                int count; calls.TryGetValue(name, out count); calls[name] = count + 1;
                return (name.StartsWith("TCatSysManagerLib.", StringComparison.Ordinal) ? tcAssembly : envAssembly).GetType(name, false);
            };
            CompetingInterface("EnvDTE", "EnvDTE.DTE");
            CompetingInterface("Interop.TCatSysManagerLib", "TCatSysManagerLib.ITcSysManager", "TCatSysManagerLib.ITcSmTreeItem");
            try { using (var legacy = new BuildDteAdapter(dte)) { } throw new Exception("legacy adapter must refuse duplicate interop"); }
            catch (PlcProjectAssociationException e) { Require(e.Code == "association_interop_ambiguous_envdte_dte", "legacy ambiguity refused"); }
            var trusted = new EngineeringInteropTypes(binding);
            var bindingCount = calls.Count;
            using (var adapter = new BuildDteAdapter(dte, trusted)) {
                Require(events.HandlerCount == 4, "authoritative adapter subscribes four build events");
                int begins = 0, dones = 0, projectBegins = 0, projectDones = 0;
                adapter.BuildBegin += x => { if (x) begins++; }; adapter.BuildDone += x => { if (x) dones++; };
                adapter.ProjectBegin += (p, c, x) => { if (p == "p" && c == "Debug" && x == "TwinCAT RT (x64)") projectBegins++; };
                adapter.ProjectDone += (p, c, x, success) => { if (p == "p" && c == "Debug" && x == "TwinCAT RT (x64)" && success) projectDones++; };
                events.Emit(); Require(begins == 1 && dones == 1 && projectBegins == 1 && projectDones == 1, "all authoritative event subscriptions fire once with exact arguments");
                var target = adapter.Prepare(sln, plc, _ => false);
                Require(target.ProjectFile == plc && target.OwningProjectFile == tsproj && adapter.IsCurrent(target, sln, plc), "authoritative preflight and current association");
                Require(target.Configuration == "Debug" && target.Platform == "TwinCAT RT (x64)", "authoritative EnvDTE80 and TwinCAT platforms");
                adapter.Start(target);
                Require(build.Calls == 2 && build.Project == plc && build.Configuration == "Debug|TwinCAT RT (x64)" && !build.Wait, "authoritative exact PLC build invocation");
                Require(calls.Count == bindingCount && calls.Values.All(count => count == 1), "adapter never requeries authoritative callback");
            }
            Require(events.HandlerCount == 0, "authoritative adapter unsubscribes all events");
            int approvals = 0; var session = Guid.NewGuid(); var started = DateTime.UtcNow;
            var host = new HostContext(session, 123, started, sln, plc, "epoch");
            CheckIdeSnapshots(dte, trusted, host, events);
            calls.Clear();
            using (var provider = EngineeringProviderFactory.CreateWithInteropTypes(dte, _ => false, () => host, _ => { approvals++; return false; }, new Inline(), null, _ => false, null, binding)) {
                var captured = calls.Count;
                var json = new JavaScriptSerializer();
                Func<string, object, Dictionary<string, object>> dispatch = (operation, arguments) => {
                    var request = json.Serialize(new { protocolVersion = 1, sessionId = session.ToString("D"), operationId = Guid.NewGuid().ToString("D"), operation,
                        expected = new { idePid = 123, ideStartedUtc = started.ToString("o"), solutionFile = sln, projectFile = plc, contextEpoch = "epoch" }, arguments });
                    return (Dictionary<string, object>)json.DeserializeObject(provider.DispatchAsync(request, CancellationToken.None).GetAwaiter().GetResult());
                };
                var association = dispatch("project.association", new { });
                Require((string)association["status"] == "succeeded" && (string)((Dictionary<string, object>)association["result"])["twinCatProjectFile"] == tsproj, "public factory association with competing global types");
                var online = dispatch("project.online", new { });
                var observed = (Dictionary<string, object>)online["result"];
                Require((string)online["status"] == "succeeded" && (bool)observed["loggedIn"] &&
                    (string)observed["configuredAmsNetId"] == "1.2.3.4.5.6" && !(bool)observed["runtimeAddressVerified"],
                    "the selected nested PLC reports login separately from its configured Net ID");
                Require(observed.ContainsKey("configuredAdsPort") && observed["configuredAdsPort"] == null, "missing configured port is explicit null");
                var plcTree = (Tree)root.ChildItem;
                var originalXml = plcTree.Xml;
                plcTree.Xml = originalXml.Replace("</PlcProjectDef>", "<AdsPort>856</AdsPort></PlcProjectDef>");
                observed = (Dictionary<string, object>)dispatch("project.online", new { })["result"];
                Require((int)observed["configuredAdsPort"] == 856 && !(bool)observed["runtimeAddressVerified"], "configured port does not attest actual login endpoint");
                manager.ReadTarget = () => { plcTree.Xml = originalXml; return "1.2.3.4.5.6"; };
                Require((string)dispatch("project.online", new { })["status"] == "conflict", "mapping/port change during login observation discards result");
                manager.ReadTarget = () => "1.2.3.4.5.6";
                nestedPlc.IsLoggedIn = false;
                Require(!(bool)((Dictionary<string, object>)dispatch("project.online", new { })["result"])["loggedIn"], "logged-out observation");
                int targetReads = 0;
                manager.ReadTarget = () => ++targetReads == 1 ? "1.2.3.4.5.6" : "1.2.3.4.5.7";
                Require((string)dispatch("project.online", new { })["status"] == "unsupported", "changed target yields no observation");
                Require((string)dispatch("project.online", new { adsPort = 851 })["status"] == "refused", "no target arguments");
                var description = dispatch("session.describe", new { });
                var result = (Dictionary<string, object>)description["result"];
                var capabilities = (Dictionary<string, object>)result["capabilities"];
                Require((string)description["status"] == "succeeded" && (string)capabilities["plcBuild"] == "supported" && (string)result["configuration"] == "Debug" && (string)result["platform"] == "TwinCAT RT (x64)", "public factory describe performs trusted build preflight");
                var source = dispatch("source.read", new { objectId = "x", section = "implementation" });
                Require((string)source["status"] == "unsupported" && approvals == 0, "null editors keep source disabled without approval");
                Require(calls.Count == captured && calls.Values.All(count => count == 1), "provider never requeries callback");
            }
            Require(events.HandlerCount == 0, "provider disposal unsubscribes all events");
            Console.WriteLine("Build adapter reflection fixture checks passed");
        } finally {
            if (!Path.GetFullPath(dir).StartsWith(Path.Combine(Path.GetTempPath(), "build-adapter-"), StringComparison.OrdinalIgnoreCase)) throw new InvalidOperationException();
            Directory.Delete(dir, true);
        }
    }
}
