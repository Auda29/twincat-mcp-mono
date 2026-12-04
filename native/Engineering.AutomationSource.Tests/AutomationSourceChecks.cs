using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using EnvDTE;
using TCatSysManagerLib;
using TwinCatMcp.Engineering.Host;

internal sealed class AutomationSourceChecks : IDisposable
{
    private readonly JavaScriptSerializer serializer = new JavaScriptSerializer { MaxJsonLength = 1024 * 1024 };
    private readonly HostContext context;
    private readonly object expected;
    private readonly Plc plc;
    private readonly TreeNode root, pous, duts, gvls, folder;
    private readonly FullSource main, method, ladder;
    private readonly Collection documents = new Collection();
    private readonly OpenDocument document;
    private readonly HashSet<string> dirtyPaths = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
    private readonly IEngineeringProvider provider;
    private readonly string mainId, methodId;
    private bool grant = true;
    private Action onApproval;
    private readonly List<ApprovalRequest> approvals = new List<ApprovalRequest>();
    private static int assertions;

    private AutomationSourceChecks(bool enable = true, bool nestedProjectDirectory = false)
    {
        var directory = Path.GetFullPath(Path.Combine(Path.GetTempPath(), "automation-source-fixture-" + Guid.NewGuid().ToString("N")));
        if (nestedProjectDirectory) directory = Path.Combine(directory, "PLC");
        context = new HostContext(Guid.NewGuid(), 1234, DateTime.UtcNow, Path.Combine(directory, "Fixture.sln"),
            Path.Combine(directory, "Fixture.plcproj"), "epoch");
        expected = new { idePid = context.IdePid, ideStartedUtc = context.IdeStartedUtc.ToString("o"),
            solutionFile = context.SolutionFile, projectFile = context.ProjectFile, contextEpoch = context.ContextEpoch };
        root = new TreeNode { Name = "Application", ItemType = 600 };
        plc = new Plc { Name = "Fixture", ItemType = 56, ProjectFile = context.ProjectFile, NestedProject = root };
        var tipc = new TreeNode { Name = "TIPC", ItemType = 1 };
        tipc.Add(plc);
        pous = root.Add(Folder("POUs", directory));
        pous.PhysicalFile = Path.Combine(directory, "POUs;Sources");
        duts = root.Add(Folder("DUTs", directory));
        gvls = root.Add(Folder("GVLs", directory));
        folder = pous.Add(Folder("SubFolder", pous.PhysicalFile));
        main = (FullSource)pous.Add(new FullSource { Name = "Main", ItemType = 604,
            PhysicalFile = Path.Combine(pous.PhysicalFile, "Main.TcPOU"), Written = MarkDirty });
        method = (FullSource)main.Add(new FullSource { Name = "Run", ItemType = 609, PhysicalFile = main.PhysicalFile, Written = MarkDirty });
        main.Add(new ImplementationNode { Name = "Tick", ItemType = 608 });
        var property = main.Add(new DeclarationNode { Name = "Value", ItemType = 611 });
        property.Add(new FullSource { Name = "Get", ItemType = 613 });
        property.Add(new FullSource { Name = "Set", ItemType = 614 });
        ladder = (FullSource)pous.Add(new FullSource { Name = "Graphical", ItemType = 602, Language = LanguageType.LD,
            PhysicalFile = Path.Combine(pous.PhysicalFile, "Graphical.TcPOU") });
        ladder.Add(new FullSource { Name = "LooksST", ItemType = 609 });
        pous.Add(new DeclarationNode { Name = "I_Device", ItemType = 618, PhysicalFile = Path.Combine(pous.PhysicalFile, "I_Device.TcIO") });
        duts.Add(new DeclarationNode { Name = "E_Mode", ItemType = 605, PhysicalFile = Path.Combine(duts.PhysicalFile, "E_Mode.TcDUT") });
        gvls.Add(new DeclarationNode { Name = "Globals", ItemType = 615, PhysicalFile = Path.Combine(gvls.PhysicalFile, "Globals.TcGVL") });
        mainId = main.PhysicalFile + "|POUs^Main";
        methodId = mainId + "^Run";
        document = new OpenDocument { FullName = main.PhysicalFile + ";Run" };
        documents.Values.Add(document);
        var projects = new Collection();
        projects.Values.Add(new ActiveProject { FileName = Path.Combine(directory, "Fixture.tsproj"), Object = new Manager { Tipc = tipc } });
        var dte = new ActiveDte { Documents = documents, Solution = new ActiveSolution { FullName = context.SolutionFile, Projects = projects } };
        provider = EngineeringProviderFactory.CreateWithInteropTypes(dte, file => dirtyPaths.Contains(file), () => context, request => {
            approvals.Add(request);
            var callback = onApproval;
            onApproval = null;
            callback?.Invoke();
            return grant;
        }, new Immediate(), enable ? new Func<string, object>(_ => null) : null, _ => false, null,
            name => typeof(AutomationSourceChecks).Assembly.GetType(name));
    }

    private TreeNode Folder(string name, string parent) => new TreeNode {
        Name = name, ItemType = 601, PhysicalFile = Path.Combine(parent, name), Written = MarkDirty
    };

    private void MarkDirty(string file)
    {
        dirtyPaths.Add(file);
        if (file == main.PhysicalFile) document.Saved = false;
    }

    private void Clean()
    {
        dirtyPaths.Clear();
        document.Saved = true;
    }

    private static void Expect(bool value, string message)
    {
        if (!value) throw new Exception(message);
        assertions++;
    }

    private Dictionary<string, object> Call(string operation, object args, Guid? id = null)
    {
        var raw = serializer.Serialize(new { protocolVersion = 1, sessionId = context.SessionId.ToString("D"),
            operationId = (id ?? Guid.NewGuid()).ToString("D"), operation, expected, arguments = args });
        var count = approvals.Count;
        var response = Map(serializer.DeserializeObject(provider.DispatchAsync(raw, CancellationToken.None).GetAwaiter().GetResult()));
        if (approvals.Count > count)
            Expect(approvals.Last().RawRequestJson == raw && approvals.Last().CanonicalRequestDigest == Hash(raw), "Approval must preserve exact raw request and digest");
        return response;
    }

    private static Dictionary<string, object> Map(object value) => (Dictionary<string, object>)value;
    private static Dictionary<string, object> Result(Dictionary<string, object> response) => Map(response["result"]);
    private static string Hash(string value)
    {
        using (var hash = SHA256.Create())
            return BitConverter.ToString(hash.ComputeHash(Encoding.UTF8.GetBytes(value))).Replace("-", "").ToLowerInvariant();
    }
    private static void Status(Dictionary<string, object> response, string status, string error = null)
    {
        Expect(response["status"].Equals(status) && (error == null || response["error"].Equals(error)),
            "Expected " + status + "/" + error + ", received " + new JavaScriptSerializer().Serialize(response));
    }
    private Dictionary<string, object> Preview(string target, string text, string section = "implementation")
    {
        var response = Call("source.preview", new { objectId = target, section, proposedText = text });
        Status(response, "succeeded");
        return Result(response);
    }
    private static object ApplyArgs(Dictionary<string, object> p, string expiry = null, Guid? previewId = null) => new {
        previewId = previewId?.ToString("D") ?? p["previewOperationId"],
        approvalExpiresUtc = expiry ?? Expiry(), baselineDigest = p["baselineDigest"], proposedDigest = p["proposedDigest"], projectRevision = p["projectRevision"] };
    private static object RollbackArgs(Dictionary<string, object> p, Guid applyId) => new { journalId = applyId.ToString("D"),
        approvalExpiresUtc = Expiry(), baselineDigest = p["proposedDigest"], proposedDigest = p["baselineDigest"], projectRevision = p["projectRevision"] };
    private static string Expiry() => DateTime.UtcNow.AddSeconds(90).ToString("o");

    private void Discover()
    {
        var describe = Result(Call("session.describe", new { }));
        Expect((string)describe["sourceEditorKind"] == "automationInterfaceAndOpenXmlBuffer" &&
            (string)Map(describe["capabilities"])["sourceCreate"] == "conditional" &&
            Equals(Map(describe["capabilities"])["sourceApplyBatch"], Map(describe["capabilities"])["sourceApply"]), "Describe editor capabilities");
        var response = Call("source.targets", new { });
        Status(response, "succeeded");
        var rows = ((object[])Result(response)["targets"]).Select(Map).ToArray();
        Expect(rows.Length == 9 && rows.All(row => !((string)row["objectId"]).Contains("Graphical") &&
            (string)row["sourceMode"] == "automationInterface" && (string)row["language"] == "ST" && (bool)row["applySupported"]), "Discover only supported ST and declarations");
        var methodRow = rows.Single(row => (string)row["objectId"] == methodId);
        Expect((string)methodRow["qualifiedName"] == "Main.Run" && (string)methodRow["treePath"] == "POUs^Main^Run" &&
            (string)methodRow["kind"] == "method" && ((object[])methodRow["sections"]).Length == 2, "Method identity and two sections");
        Expect(rows.Single(row => (string)row["kind"] == "action")["sections"] is object[] action && action.SequenceEqual(new[] { "implementation" }), "Actions expose implementation only");
        Expect(rows.Single(row => (string)row["kind"] == "property")["sections"] is object[] property && property.SequenceEqual(new[] { "declaration" }), "Properties expose declaration only");
        Expect(rows.Any(row => (string)row["kind"] == "property_get") && rows.Any(row => (string)row["kind"] == "property_set"), "Discover accessors");
        Expect((int)Result(Call("source.targets", new { moniker = main.PhysicalFile }))["count"] == 6, "Moniker includes nested members of the same file");
        Status(Call("source.targets", new { moniker = "relative.TcPOU" }), "refused", "invalid_source_moniker");
        Status(Call("source.read", new { objectId = ladder.PhysicalFile + "|POUs^Graphical", section = "implementation" }), "refused");
        Status(Call("source.read", new { objectId = mainId + "^Tick", section = "declaration" }), "refused");
        for (int i = 0; i < 510; i++)
            pous.Add(new FullSource { Name = "Large_" + i, ItemType = 604, PhysicalFile = Path.Combine(pous.PhysicalFile, "Large_" + i + ".TcPOU") });
        var bounded = Result(Call("source.targets", new { }));
        Expect((int)bounded["count"] == 512 && (bool)bounded["truncated"], "Discovery returns at most 512 targets");
    }

    private void Edit()
    {
        var read = Call("source.read", new { objectId = methodId, section = "implementation" });
        Status(read, "succeeded");
        var content = Result(read);
        Expect((string)content["text"] == "a := 0;\n" && (string)content["digest"] == Hash("a := 0;\n") &&
            ((string)content["projectRevision"]).Length == 64 && (string)Map(read["provenance"])["persistence"] == "mayPersistToDisk", "Normalized read, digest, and provenance");
        var p = Preview(methodId, "a := 1;\r\n");
        Expect((string)p["proposedText"] == "a := 1;\n" && (string)p["proposedDigest"] == Hash("a := 1;\n"), "Preview normalizes before approval");
        document.Saved = false;
        Status(Call("source.apply", ApplyArgs(p)), "conflict", "unsaved_editor_changes");
        Expect(approvals.Count == 0, "DTE member moniker with a semicolon in the physical path refuses before approval");
        document.FullName = main.PhysicalFile;
        Status(Call("source.apply", ApplyArgs(p)), "conflict", "unsaved_editor_changes");
        Expect(approvals.Count == 0, "The exact physical moniker with a semicolon also refuses before approval");
        document.FullName += ";";
        Status(Call("source.apply", ApplyArgs(p)), "conflict", "unsaved_editor_changes");
        Expect(dirtyPaths.Count == 0 && approvals.Count == 0, "A bare semicolon moniker refuses before approval with a clean host");
        document.FullName += "Run";
        Clean();
        dirtyPaths.Add(main.PhysicalFile);
        Status(Call("source.apply", ApplyArgs(p)), "conflict", "unsaved_editor_changes");
        Clean();
        grant = false;
        Status(Call("source.apply", ApplyArgs(p)), "refused", "approval_required");
        grant = true;
        var applyId = Guid.NewGuid();
        var request = ApplyArgs(p);
        var applied = Call("source.apply", request, applyId);
        Status(applied, "succeeded");
        Expect((string)Result(applied)["source"] == "automationInterface" && method.Impl == "a := 1;\n" && !document.Saved, "Apply writes and verifies the method");
        var approval = approvals.Last();
        Expect(approval.Operation == "source.apply" && approval.OperationId == applyId && approval.SessionId == context.SessionId &&
            approval.BeforeText == "a := 0;\n" && approval.ProposedText == "a := 1;\n" && approval.TargetObjectId == methodId &&
            approval.Section == "implementation" && approval.PreviewId == (string)p["previewOperationId"] &&
            approval.JournalId == null && approval.BaselineDigest == (string)p["baselineDigest"] &&
            approval.ProposedDigest == (string)p["proposedDigest"], "Approval carries exact source, binding, digests and preview");
        var approvalCount = approvals.Count;
        Status(Call("source.apply", request, applyId), "succeeded");
        Status(Call("source.apply", request), "refused", "preview_already_submitted");
        Expect(approvals.Count == approvalCount, "A submitted preview never approves or writes again");
        var next = Preview(methodId, "a := 2;\r\n");
        document.LiveText = "An unsaved change outside the Automation Interface model";
        Status(Call("source.apply", ApplyArgs(next)), "conflict", "unsaved_editor_changes");
        document.LiveText = "";
        document.ExposeText = false;
        Status(Call("source.apply", ApplyArgs(next)), "conflict", "unsaved_editor_changes");
        document.ExposeText = true;
        var nextId = Guid.NewGuid();
        Status(Call("source.apply", ApplyArgs(next), nextId), "succeeded");
        Status(Call("source.rollback", RollbackArgs(p, applyId)), "conflict", "baseline_changed");
        Status(Call("source.rollback", RollbackArgs(next, nextId)), "succeeded");
        Expect(method.Impl == "a := 1;\n" && approvals.Last().JournalId == nextId.ToString("D") && !document.Saved, "Rollback allows the automation-owned dirty post-image");
        var journal = Result(Call("source.journal", new { journalId = nextId.ToString("D") }));
        Expect((string)journal["outcome"] == "succeeded" && (string)journal["rollbackOutcome"] == "succeeded" &&
            (string)journal["persistence"] == "mayPersistToDisk", "Inspect apply and rollback journal");
        Status(Call("source.rollback", RollbackArgs(p, applyId)), "succeeded");
        Expect(method.Impl == "a := 0;\n", "Consecutive rollback accepts a verified journal post-image restored by our own rollback");

        Clean();
        p = Preview(mainId, "PROGRAM Main\r\nVAR\r\nEND_VAR", "declaration");
        onApproval = () => document.Saved = false;
        var refusedId = Guid.NewGuid();
        Status(Call("source.apply", ApplyArgs(p), refusedId), "conflict", "unsaved_editor_changes");
        Status(Call("source.journal", new { journalId = refusedId.ToString("D") }), "refused", "journal_not_found");
        Clean();
        Status(Call("source.apply", ApplyArgs(p)), "succeeded");
        Clean();
        p = Preview(mainId, "valid fresh preview", "declaration");
        method.Impl = "different sibling";
        approvalCount = approvals.Count;
        Status(Call("source.apply", ApplyArgs(p)), "conflict", "baseline_changed");
        Expect(approvals.Count == approvalCount, "Changed owning object is detected before approval");
        p = Preview(mainId, "new mapping", "declaration");
        var baselineMapping = plc.MappingMarker;
        var conflictedApply = Guid.NewGuid();
        var conflictArgs = ApplyArgs(p);
        onApproval = () => plc.MappingMarker = "changed";
        Status(Call("source.apply", conflictArgs, conflictedApply), "conflict", "source_exchange_conflict");
        Status(Call("source.journal", new { journalId = conflictedApply.ToString("D") }), "refused", "journal_not_found");
        plc.MappingMarker = baselineMapping;
        Status(Call("source.apply", conflictArgs, conflictedApply), "conflict", "source_exchange_conflict");
        var freshApply = Guid.NewGuid();
        Status(Call("source.apply", conflictArgs, freshApply), "succeeded");
        var conflictedRollback = Guid.NewGuid();
        var rollback = RollbackArgs(p, freshApply);
        onApproval = () => plc.MappingMarker = "changed";
        Status(Call("source.rollback", rollback, conflictedRollback), "conflict", "source_exchange_conflict");
        Expect(!(bool)Result(Call("source.journal", new { journalId = freshApply.ToString("D") }))["rollbackSubmitted"],
            "Final Automation Interface comparison releases the rollback claim");
        plc.MappingMarker = baselineMapping;
        Status(Call("source.rollback", rollback, conflictedRollback), "conflict", "source_exchange_conflict");
        Status(Call("source.rollback", rollback), "succeeded");
        Clean();

        p = Preview(mainId, "unverified", "declaration");
        main.FailReadback = true;
        var unknownId = Guid.NewGuid();
        request = ApplyArgs(p);
        Status(Call("source.apply", request, unknownId), "unknown");
        Status(Call("source.apply", request, unknownId), "unknown");
        Expect((string)Result(Call("source.journal", new { journalId = unknownId.ToString("D") }))["outcome"] == "unknown", "Readback mismatch must stay unknown in journal");
        Status(Call("source.rollback", RollbackArgs(p, unknownId)), "refused", "apply_outcome_unresolved");
        main.FailReadback = false;
        Clean();
        Status(Call("source.apply", request), "refused", "preview_already_submitted");

        method.Impl = new string('\x0001', 65536);
        p = Preview(methodId, new string('\x0002', 65536));
        Expect(((string)p["beforeText"]).Length == 65536 && ((string)p["proposedText"]).Length == 65536, "Before and after fit with worst-case JSON expansion");
        Status(Call("source.preview", new { objectId = methodId, section = "implementation", proposedText = new string('x', 65537) }), "refused", "invalid_source_text");
    }

    private void DirtyRollback()
    {
        documents.Values.Clear();
        var first = Preview(methodId, "a := 1;");
        var applyId = Guid.NewGuid();
        Status(Call("source.apply", ApplyArgs(first), applyId), "succeeded");
        Expect(dirtyPaths.Contains(main.PhysicalFile) && documents.Count == 0, "Host dirty without a matching DTE document");

        var second = Preview(methodId, "a := 2;");
        var approvalCount = approvals.Count;
        Status(Call("source.apply", ApplyArgs(second)), "conflict", "unsaved_editor_changes");
        var rollback = RollbackArgs(first, applyId);
        Status(Call("source.rollback", rollback), "conflict", "unsaved_editor_changes");
        documents.Values.Add(document);
        document.ExposeText = false;
        Status(Call("source.rollback", rollback), "conflict", "unsaved_editor_changes");
        Expect(approvals.Count == approvalCount && method.Impl == "a := 1;", "Unverifiable dirty state refuses before approval or write");
        var journalArgs = new { journalId = applyId.ToString("D") };
        Expect(!(bool)Result(Call("source.journal", journalArgs))["rollbackSubmitted"], "Dirty preflight leaves rollback available");

        Clean();
        onApproval = () => document.Saved = false;
        var refusedId = Guid.NewGuid();
        Status(Call("source.rollback", rollback, refusedId), "conflict", "unsaved_editor_changes");
        Expect(!(bool)Result(Call("source.journal", journalArgs))["rollbackSubmitted"], "Dirty final comparison releases the rollback claim");
        Clean();
        Status(Call("source.rollback", rollback, refusedId), "conflict", "unsaved_editor_changes");
        Status(Call("source.rollback", rollback), "succeeded");
        Expect(method.Impl == "a := 0;\n", "Rollback restores the pre-image after saving and retrying with a fresh operation ID");
    }

    private void MixedOwner()
    {
        var first = Preview(methodId, "a := 1;");
        var applyId = Guid.NewGuid();
        Status(Call("source.apply", ApplyArgs(first), applyId), "succeeded");
        Clean();
        var second = Preview(methodId, "a := 2;");
        var graphical = new ImplementationNode { Name = "MixedAction", ItemType = 608, Language = LanguageType.LD };
        onApproval = () => main.Add(graphical);
        const string error = "mixed_language_owner_unsupported";
        Status(Call("source.apply", ApplyArgs(second)), "unsupported", error);
        var approvalCount = approvals.Count;
        var rows = ((object[])Result(Call("source.targets", new { moniker = main.PhysicalFile }))["targets"]).Select(Map).ToArray();
        Expect(rows.Length == 6 && rows.All(row => !((string)row["treePath"]).EndsWith("^MixedAction", StringComparison.Ordinal)), "Discovery omits graphical members");
        Status(Call("source.read", new { objectId = mainId, section = "declaration" }), "unsupported", error);
        Status(Call("source.preview", new { objectId = methodId, section = "implementation", proposedText = "a := 3;" }), "unsupported", error);
        Status(Call("source.apply", ApplyArgs(second)), "unsupported", error);
        Status(Call("source.rollback", RollbackArgs(first, applyId)), "unsupported", error);
        Status(Call("source.create", CreateArgs("POUs^Main", "A_Mixed", "action")), "unsupported", error);
        Expect(approvals.Count == approvalCount && main.CreateCount == 0 && method.Impl == "a := 1;", "Mixed owner refuses without approval or mutation");

        main.Children.Remove(graphical);
        var getter = (FullSource)main.Children.Single(child => child.ItemType == 611).Children[0];
        getter.Language = LanguageType.LD;
        Status(Call("source.read", new { objectId = mainId, section = "implementation" }), "unsupported", error);
    }

    private void UnrelatedDocument()
    {
        var directory = Path.GetDirectoryName(main.PhysicalFile);
        Directory.CreateDirectory(directory);
        try
        {
            var backup = main.PhysicalFile + ";backup.TcPOU";
            File.WriteAllText(backup, "separate file");
            document.FullName = backup;
            document.Saved = false;
            var p = Preview(methodId, "different implementation");
            var apply = Guid.NewGuid();
            Status(Call("source.apply", ApplyArgs(p), apply), "succeeded");
            Expect(dirtyPaths.Contains(main.PhysicalFile) && !document.Saved, "Only the host marks the owner dirty");
            Status(Call("source.rollback", RollbackArgs(p, apply)), "conflict", "unsaved_editor_changes");

            Clean();
            File.Delete(backup);
            document.Saved = false;
            var next = Preview(methodId, "next implementation");
            Status(Call("source.apply", ApplyArgs(next)), "conflict", "unsaved_editor_changes");
            Clean();
            var unresolved = Guid.NewGuid();
            Status(Call("source.apply", ApplyArgs(next), unresolved), "succeeded");
            Status(Call("source.rollback", RollbackArgs(next, unresolved)), "conflict", "unsaved_editor_changes");

            Clean();
            document.FullName = main.PhysicalFile + ";POUs^Main^Run";
            var known = Preview(methodId, "known member implementation");
            var knownApply = Guid.NewGuid();
            Status(Call("source.apply", ApplyArgs(known), knownApply), "succeeded");
            Status(Call("source.rollback", RollbackArgs(known, knownApply)), "succeeded");
        }
        finally { Directory.Delete(Path.GetDirectoryName(context.ProjectFile), true); }
    }

    private void PreviewReplayBudget()
    {
        var first = Preview(methodId, "a := 1;");
        var apply = Guid.NewGuid();
        Status(Call("source.apply", ApplyArgs(first), apply), "succeeded");
        method.Impl = new string('\x0001', 65536);
        var args = new { objectId = methodId, section = "implementation", proposedText = new string('\x0002', 65536) };
        var refusals = 0;
        for (int i = 0; i < 23; i++)
        {
            var id = Guid.NewGuid();
            var response = Call("source.preview", args, id);
            if ((string)response["status"] == "succeeded")
            {
                Expect(refusals == 0 && serializer.Serialize(response).Length > 780000, "Large replay must count against the shared budget");
                continue;
            }
            Status(response, "refused", "source_session_memory_limit");
            Status(Call("source.preview", args, id), "refused", "source_session_memory_limit");
            Status(Call("source.apply", ApplyArgs(first, previewId: id)), "refused", "preview_not_found");
            refusals++;
        }
        Expect(refusals >= 7, "Automation preview replay and source images hit the limit within 16 large responses");
        method.Impl = "a := 1;";
        Preview(methodId, "small preview still fits after discarding the refused images");
        Status(Call("source.journal", new { journalId = apply.ToString("D") }), "succeeded");
        Status(Call("source.rollback", RollbackArgs(first, apply)), "succeeded");
        Status(Call("source.create", CreateArgs("POUs", "SmallReceipt", "fb")), "succeeded");
    }

    private void CreationDiskBoundary()
    {
        var projectDirectory = Path.GetDirectoryName(context.ProjectFile);
        Directory.CreateDirectory(folder.PhysicalFile);
        try
        {
            var existing = Path.Combine(folder.PhysicalFile, "EXISTING.TcPOU");
            File.WriteAllText(existing, "unreferenced fixture file");
            Status(Call("source.create", CreateArgs("POUs^SubFolder", "Existing", "fb")), "conflict", "target_file_already_exists");
            Expect(File.ReadAllText(existing) == "unreferenced fixture file" && approvals.Count == 0 && folder.CreateCount == 0,
                "An unreferenced case-insensitive disk collision refuses before approval");

            var mappedDirectory = Path.Combine(projectDirectory, "MappedDUTs");
            Directory.CreateDirectory(mappedDirectory);
            duts.PhysicalFile = mappedDirectory;
            Directory.CreateDirectory(Path.Combine(mappedDirectory, "Existing.TcDUT"));
            Status(Call("source.create", CreateArgs("DUTs", "Existing", "dut_struct")), "conflict", "target_file_already_exists");
            Expect(approvals.Count == 0 && duts.CreateCount == 0, "Directory collision uses the XML folder FullPath");

            Directory.CreateDirectory(gvls.PhysicalFile);
            gvls.OmitPhysicalPath = true;
            File.WriteAllText(Path.Combine(gvls.PhysicalFile, "Existing.TcGVL"), "unreferenced GVL");
            var unverified = CreateArgs("GVLs", "Existing", "gvl");
            Status(Call("source.create", unverified), "refused", "creation_parent_path_unverified");
            foreach (var invalid in new[] {
                "<Compile Include='GVLs\\Globals.TcGVL'><Link>Globals.TcGVL</Link></Compile>",
                "<Compile Include='GVLs\\..\\Globals.TcGVL'/>",
                "<Folder Include='" + gvls.PhysicalFile + "'/>"
            })
            {
                File.WriteAllText(context.ProjectFile, "<Project><ItemGroup>" + invalid + "</ItemGroup></Project>");
                Status(Call("source.create", unverified), "refused", "creation_parent_path_unverified");
            }
            File.WriteAllText(context.ProjectFile, "<!DOCTYPE Project [<!ENTITY folder 'GVLs'>]><Project><ItemGroup><Folder Include='&folder;'/></ItemGroup></Project>");
            Status(Call("source.create", unverified), "refused", "creation_parent_path_unverified");
            File.WriteAllText(context.ProjectFile, "<Project><ItemGroup><Folder Include='GVLs'/></ItemGroup></Project>" + new string(' ', 1024 * 1024));
            Status(Call("source.create", unverified), "refused", "creation_parent_path_unverified");

            const string attestedFolder = "<ItemGroup><Folder Include='GVLs'/></ItemGroup>";
            foreach (var item in new[] {
                "<ItemGroup><Folder Remove='GVLs'/></ItemGroup>",
                "<ItemGroup><Folder Update='GVLs'><Name>Other</Name></Folder></ItemGroup>",
                "<Target Name='Modify'><ItemGroup><Compile Include='Other.TcGVL' Exclude='Unrelated.TcGVL'/></ItemGroup></Target>",
                "<ItemGroup Condition='false'><Folder Include='GVLs'/></ItemGroup>",
                "<ItemGroup><Compile Include='./GVLs/Globals.TcGVL' Condition='false'/></ItemGroup>",
                "<ItemGroup><Compile Include='Other/Globals.TcGVL'><Link>GVLs/Globals.TcGVL</Link></Compile></ItemGroup>",
                "<ItemGroup><Compile Include='Other/Globals.TcGVL'><link>GVLs/Globals.TcGVL</link></Compile></ItemGroup>",
                "<ItemGroup><compile Include='Other/Globals.TcGVL' link='GVLs/Globals.TcGVL'/></ItemGroup>",
                "<ItemGroup><Folder remove='GVLs'/></ItemGroup>",
                "<ItemGroup><Folder update='GVLs'/></ItemGroup>",
                "<ItemGroup><Compile Include='Other/Globals.TcGVL' exclude='Other/Globals.TcGVL'/></ItemGroup>",
                "<itemgroup condition='false'><Compile include='./GVLs/Globals.TcGVL'/></itemgroup>",
                "<ItemGroup><Compile include='./GVLs/Globals.TcGVL' condition='false'/></ItemGroup>",
                "<ItemGroup><Folder Include='Other' include='GVLs'/></ItemGroup>"
            })
            {
                File.WriteAllText(context.ProjectFile, "<Project>" + attestedFolder + item + "</Project>");
                Status(Call("source.create", unverified), "refused", "creation_parent_path_unverified");
            }

            const string folderProject = "<Project xmlns='http://schemas.microsoft.com/developer/msbuild/2003'><ItemGroup><Folder Include='gvls\\'/></ItemGroup>" +
                "<Import Project='Beckhoff.targets'/><PropertyGroup Condition='false'><Mode>Debug</Mode></PropertyGroup>" +
                "<ItemGroup Condition='false'><Compile Include='Other/Globals.TcGVL'/></ItemGroup></Project>";
            File.WriteAllText(context.ProjectFile, folderProject);
            var sibling = gvls.Children.Single();
            var siblingPath = sibling.PhysicalFile;
            sibling.PhysicalFile = Path.Combine(mappedDirectory, "Globals.TcGVL");
            Status(Call("source.create", unverified), "refused", "creation_parent_path_unverified");
            sibling.PhysicalFile = siblingPath;
            Status(Call("source.create", unverified), "conflict", "target_file_already_exists");
            File.WriteAllText(context.ProjectFile, "<Project><ItemGroup><Compile Include='GVLs/Globals.TcGVL'/></ItemGroup></Project>");
            Status(Call("source.create", unverified), "conflict", "target_file_already_exists");
            File.WriteAllText(context.ProjectFile, "<project><itemgroup><folder include='GVLs'/></itemgroup></project>");
            Status(Call("source.create", unverified), "conflict", "target_file_already_exists");
            Expect(approvals.Count == 0 && gvls.CreateCount == 0, "Project evidence and sibling corroboration precede approval");

            onApproval = () => File.WriteAllText(context.ProjectFile, "<Project />");
            Status(Call("source.create", CreateArgs("GVLs", "Late", "gvl")), "refused", "creation_parent_path_unverified");
            Expect(approvals.Count == 1 && gvls.CreateCount == 0, "Project evidence is rechecked after approval");

            onApproval = () => File.WriteAllText(Path.Combine(folder.PhysicalFile, "Late.TcPOU"), "appeared during approval");
            Status(Call("source.create", CreateArgs("POUs^SubFolder", "Late", "fb")), "conflict", "target_file_already_exists");
            Expect(approvals.Count == 2 && folder.CreateCount == 0, "Recheck disk right before CreateChild");

            main.PhysicalFile = Path.Combine(projectDirectory + "-linked", "Main.TcPOU");
            Status(Call("source.create", CreateArgs("POUs^Main", "A_Linked", "action")), "refused", "creation_path_outside_project");
            folder.PhysicalFile = projectDirectory + "-linked";
            Status(Call("source.create", CreateArgs("POUs^SubFolder", "Outside", "fb")), "refused", "creation_path_outside_project");
            Expect(approvals.Count == 2 && main.CreateCount == 0 && folder.CreateCount == 0, "Linked owner and mapped folder outside the PLC project refuse before approval");
        }
        finally
        {
            if (!Path.GetFullPath(projectDirectory).StartsWith(Path.Combine(Path.GetTempPath(), "automation-source-fixture-"), StringComparison.OrdinalIgnoreCase))
                throw new InvalidOperationException();
            Directory.Delete(projectDirectory, true);
        }
    }

    private void CaseSensitiveCreationBoundary()
    {
        var projectDirectory = Path.GetDirectoryName(context.ProjectFile);
        var container = Path.GetDirectoryName(projectDirectory);
        Directory.CreateDirectory(container);
        try
        {
            var alternateRoot = Path.Combine(container, "plc");
            var actualFolder = pous.PhysicalFile;
            pous.PhysicalFile = Path.Combine(alternateRoot, Path.GetFileName(actualFolder));
            Status(Call("source.create", CreateArgs("POUs", "WrongRoot", "fb")), "refused", "creation_path_outside_project");

            if (!EnableCaseSensitivity(container))
            {
                Console.WriteLine("Case-distinct Windows directory fixture requires an NTFS directory with case sensitivity support.");
                return;
            }
            Directory.CreateDirectory(actualFolder);
            Directory.CreateDirectory(pous.PhysicalFile);
            Expect(Directory.GetDirectories(container).Length == 2, "PLC and plc are separate physical directories");
            Status(Call("source.create", CreateArgs("POUs", "WrongRoot", "fb")), "refused", "creation_path_outside_project");
            pous.PhysicalFile = actualFolder;

            if (!EnableCaseSensitivity(actualFolder))
                throw new InvalidOperationException("The nested NTFS directory must support case-sensitive names.");
            File.WriteAllText(Path.Combine(actualFolder, "Collision.TcPOU"), "existing physical entry");
            Expect(!File.Exists(Path.Combine(actualFolder, "COLLISION.TcPOU")), "Windows lookup distinguishes case in the destination");
            Status(Call("source.create", CreateArgs("POUs", "COLLISION", "fb")), "conflict", "target_file_already_exists");
            Expect(approvals.Count == 0 && pous.CreateCount == 0, "Neither case-distinct location reaches approval");
        }
        finally { Directory.Delete(container, true); }
    }

    private static bool EnableCaseSensitivity(string directory)
    {
        var start = new ProcessStartInfo(Path.Combine(Environment.SystemDirectory, "fsutil.exe"),
            "file setCaseSensitiveInfo \"" + directory + "\" enable") { UseShellExecute = false, RedirectStandardOutput = true };
        using (var process = Process.Start(start))
        {
            var output = process.StandardOutput.ReadToEnd();
            process.WaitForExit();
            if (process.ExitCode == 0) return true;
            Console.WriteLine(output);
            return false;
        }
    }

    private Dictionary<string, object> CreateArgs(string parent, string name, string kind)
    {
        return new Dictionary<string, object> { { "parentPath", parent }, { "name", name }, { "kind", kind }, { "approvalExpiresUtc", Expiry() } };
    }

    private void Create()
    {
        foreach (var item in new[] {
            new { Kind = "fb", Parent = "POUs^SubFolder", Name = "FB_New", Type = 604, Owner = folder, Info = new[] { "ST" } },
            new { Kind = "prg", Parent = "POUs", Name = "PRG_New", Type = 602, Owner = pous, Info = new[] { "ST" } },
            new { Kind = "fun", Parent = "POUs", Name = "F_New", Type = 603, Owner = pous, Info = new[] { "ST", "INT" } },
            new { Kind = "method", Parent = "POUs^Main", Name = "M_New", Type = 609, Owner = (TreeNode)main, Info = new[] { "ST", "pVoId", "PUBLIC" } },
            new { Kind = "method", Parent = "POUs^Main", Name = "M_Void", Type = 609, Owner = (TreeNode)main, Info = new[] { "ST", "", "PUBLIC" } },
            new { Kind = "action", Parent = "POUs^Main", Name = "A_New", Type = 608, Owner = (TreeNode)main, Info = new[] { "ST" } },
            new { Kind = "property", Parent = "POUs^Main", Name = "P_New", Type = 611, Owner = (TreeNode)main, Info = new[] { "ST", "ST_Result", "PROTECTED" } },
            new { Kind = "dut_struct", Parent = "DUTs", Name = "ST_New", Type = 606, Owner = duts, Info = (string[])null },
            new { Kind = "gvl", Parent = "GVLs", Name = "GVL_New", Type = 615, Owner = gvls, Info = (string[])null }
        })
        {
            Clean();
            var args = CreateArgs(item.Parent, item.Name, item.Kind);
            if (item.Type == 603 || item.Type == 611 || item.Name == "M_New") args["returnType"] = item.Info[1];
            if (item.Type == 611)
            {
                args["access"] = "PROTECTED";
                args["createGet"] = true;
                args["createSet"] = true;
            }
            if (item.Type != 608) args["declarationText"] = "VAR\r\nEND_VAR";
            if (item.Type != 606 && item.Type != 615 && item.Type != 611) args["implementationText"] = "a := 3;\r\n";
            var id = Guid.NewGuid();
            var response = Call("source.create", args, id);
            Status(response, "succeeded");
            var result = Result(response);
            var child = item.Owner.Children.Last();
            var path = item.Parent + "^" + item.Name;
            Expect(child.ItemType == item.Type && child.Name == item.Name &&
                (item.Info == null ? item.Owner.LastCreateInfo == null : item.Owner.LastCreateInfo.SequenceEqual(item.Info)), "Exact COM CreateChild arguments for " + item.Kind);
            Expect((string)result["treePath"] == path && (string)result["objectId"] == child.PhysicalFile + "|" + path &&
                (string)Map(response["provenance"])["persistence"] == "fileWrittenProjectPendingSave", "Creation exposes identity and actual persistence");
            if (args.ContainsKey("declarationText")) Expect(((ITcPlcDeclaration)child).DeclarationText == "VAR\nEND_VAR", "Initial declaration readback");
            if (args.ContainsKey("implementationText")) Expect(((ITcPlcImplementation)child).ImplementationText == "a := 3;\n", "Initial implementation readback");
            if (item.Type == 611)
                Expect(child.Children.Select(x => x.ItemType).SequenceEqual(new[] { 613, 614 }) &&
                    child.Children.Select(x => x.Name).SequenceEqual(new[] { "Get", "Set" }) &&
                    child.LastCreateInfo.SequenceEqual(new[] { "ST", "PROTECTED" }), "Property accessor creation and access");
            var approval = approvals.Last();
            Expect(approval.Operation == "source.create" && approval.OperationId == id && approval.TargetObjectId == path &&
                approval.Section == item.Kind && approval.BeforeText == "" && approval.BaselineDigest == Hash("") &&
                approval.ProposedDigest == Hash(approval.ProposedText) && approval.PreviewId == null && approval.JournalId == null, "Creation prompt binds exact normalized payload");
            var count = item.Owner.CreateCount;
            Status(Call("source.create", args, id), "succeeded");
            Expect(item.Owner.CreateCount == count, "Creation replay is single-use");
        }

        Clean();
        var approvalCount = approvals.Count;
        Status(Call("source.create", CreateArgs("POUs", "main", "fb")), "conflict", "object_already_exists");
        Status(Call("source.create", CreateArgs("DUTs", "BadParent", "fb")), "refused", "invalid_creation_parent_kind");
        Status(Call("source.create", CreateArgs("POUs^Missing", "BadParent", "fb")), "refused", "creation_parent_not_found");
        Status(Call("source.create", CreateArgs("POUs^Graphical", "A_No", "action")), "refused", "invalid_creation_parent_kind");
        foreach (var parent in new[] { "POUs^^Test", "POUs^..", "POUs^x/y", "POUs^ x", "POUs^x\n" })
            Status(Call("source.create", CreateArgs(parent, "BadParent", "fb")), "refused", "invalid_source_create_arguments");
        foreach (var name in new[] { "1motor", "invalid.name", "name\n", new string('x', 65), "WHILE", "vAr_InPuT", "public", "True", "dInT", "aCtIoN", "sizeof", "AND_THEN", "OR_ELSE" })
            Status(Call("source.create", CreateArgs("POUs", name, "fb")), "refused", "invalid_source_create_arguments");
        Status(Call("source.create", CreateArgs("POUs", "NoReturnType", "fun")), "refused", "invalid_source_create_arguments");
        Status(Call("source.create", CreateArgs("POUs^Main", "P_NoType", "property")), "refused", "invalid_source_create_arguments");
        foreach (var returnType in new[] { "END_IF", "while", "VAR", "TRUE", "false", "PUBLIC", "AND_THEN", "OR_ELSE", null, "" })
        {
            var args = CreateArgs("POUs^Main", "M_Invalid", "method");
            args["returnType"] = returnType;
            Status(Call("source.create", args), "refused", "invalid_source_create_arguments");
        }
        var invalid = CreateArgs("POUs^Main", "A_Invalid", "action");
        invalid["declarationText"] = "VAR";
        Status(Call("source.create", invalid), "refused", "invalid_source_create_arguments");
        invalid = CreateArgs("POUs", "TooLong", "fb");
        invalid["declarationText"] = new string('x', 65537);
        Status(Call("source.create", invalid), "refused", "invalid_source_create_arguments");
        invalid = CreateArgs("POUs", "Expired", "fb");
        invalid["approvalExpiresUtc"] = DateTime.UtcNow.AddSeconds(-10).ToString("o");
        Status(Call("source.create", invalid), "refused", "invalid_approval_expiry");
        document.Saved = false;
        Status(Call("source.create", CreateArgs("POUs^Main", "A_Dirty", "action")), "conflict", "unsaved_editor_changes");
        Expect(approvals.Count == approvalCount, "Validate creation before requesting approval");
        Clean();

        var argsDenied = CreateArgs("POUs", "Denied", "fb");
        grant = false;
        Status(Call("source.create", argsDenied), "refused", "approval_required");
        Expect(pous.Children.All(child => child.Name != "Denied"), "Approval denial leaves tree unchanged");
        grant = true;
        onApproval = () => pous.Add(new TreeNode { ItemType = 604, Name = "Denied" });
        Status(Call("source.create", argsDenied), "conflict", "object_already_exists");
        var uncertain = CreateArgs("POUs", "Uncertain", "fb");
        var uncertainId = Guid.NewGuid();
        pous.FailAfterCreate = true;
        Status(Call("source.create", uncertain, uncertainId), "unknown", "source_create_outcome_unknown");
        var creations = pous.CreateCount;
        Status(Call("source.create", uncertain, uncertainId), "unknown", "source_create_outcome_unknown");
        uncertain["name"] = "Other";
        Status(Call("source.create", uncertain, uncertainId), "refused", "operation_id_reused");
        Expect(pous.CreateCount == creations, "Unknown creation must not resubmit");
    }

    private void CreationApprovalExpiresBeforeSubmission()
    {
        Status(Call("source.targets", new { }), "succeeded");
        // Inject authorization at the editor boundary to exercise expiry without depending on the wall clock.
        const BindingFlags instance = BindingFlags.Instance | BindingFlags.NonPublic;
        var editor = provider.GetType().GetField("automationEditor", instance).GetValue(provider);
        var create = editor.GetType().GetMethod("Create", instance);
        var parse = create.GetParameters()[0].ParameterType.GetMethod("Parse", BindingFlags.Static | BindingFlags.NonPublic);
        var request = parse.Invoke(null, new object[] { CreateArgs("POUs", "ExpiredBeforeSubmission", "fb") });
        int authorizationChecks = 0;
        var result = create.Invoke(editor, new object[] { request, (Func<bool>)(() => true), (Func<bool>)(() => ++authorizationChecks < 3) });
        var resultType = result.GetType();
        Expect((string)resultType.GetProperty("Status", instance).GetValue(result) == "refused" &&
            (string)resultType.GetProperty("ErrorCode", instance).GetValue(result) == "approval_expired" && pous.CreateCount == 0,
            "Expiry on the final authorization check refuses before CreateChild");
    }

    private static object EditItem(Dictionary<string, object> preview) => new {
        op = "edit", previewId = preview["previewOperationId"], baselineDigest = preview["baselineDigest"],
        proposedDigest = preview["proposedDigest"], projectRevision = preview["projectRevision"]
    };

    private Dictionary<string, object> BatchCreateArgs(string parent, string name, string kind)
    {
        var item = CreateArgs(parent, name, kind);
        item.Remove("approvalExpiresUtc");
        item.Add("op", "create");
        return item;
    }

    private Dictionary<string, object> Batch(params object[] operations)
    {
        return Call("source.applyBatch", new { operations, approvalExpiresUtc = Expiry() });
    }

    private void ApplyBatch()
    {
        var declaration = Preview(mainId, "VAR\r\ncount : INT;\r\nEND_VAR", "declaration");
        var implementation = Preview(mainId, "count := 42;");
        var create = BatchCreateArgs("POUs", "FB_Helper", "fb");
        create["declarationText"] = "FUNCTION_BLOCK FB_Helper\r\nVAR\r\nEND_VAR";
        var createMethod = BatchCreateArgs("POUs^FB_Helper", "Start", "method");
        documents.Values.Add(new OpenDocument { FullName = Path.Combine(pous.PhysicalFile, "FB_Helper.TcPOU"),
            Saved = false, LiveText = "FUNCTION_BLOCK FB_Helper\nVAR\nEND_VAR" });
        object[] operations = { create, createMethod, EditItem(declaration), EditItem(implementation) };

        Status(Batch(EditItem(declaration), EditItem(declaration)), "refused", "duplicate_batch_preview");
        Status(Batch(EditItem(declaration), EditItem(Preview(mainId, "VAR\nEND_VAR", "declaration"))), "refused", "duplicate_batch_target");
        Status(Batch(create, BatchCreateArgs("POUs", "fb_helper", "fb")), "refused", "duplicate_batch_target");
        Status(Batch(createMethod, create), "refused", "creation_parent_not_found");
        var collidingMember = BatchCreateArgs("POUs^Main", "M_New", "method");
        Status(Batch(EditItem(declaration), collidingMember), "refused", "conflicting_batch_targets");
        Status(Batch(collidingMember, EditItem(declaration)), "refused", "conflicting_batch_targets");
        Status(Batch(), "refused", "invalid_source_arguments");
        Status(Batch(Enumerable.Repeat<object>(create, 21).ToArray()), "refused", "invalid_source_arguments");
        var oversizedText = new string('\x0001', 65536);
        main.Decl = main.Impl = oversizedText;
        var oversizedDecl = Preview(mainId, oversizedText, "declaration");
        var oversizedImpl = Preview(mainId, oversizedText);
        Status(Batch(EditItem(oversizedDecl), EditItem(oversizedImpl)), "refused", "source_batch_review_too_large");
        main.Decl = declaration["beforeText"].ToString();
        main.Impl = implementation["beforeText"].ToString();
        Expect(approvals.Count == 0 && pous.CreateCount == 0, "Batch preflight refuses without approval or writes");

        grant = false;
        Status(Batch(operations), "refused", "approval_required");
        Expect(approvals.Count == 1 && pous.CreateCount == 0 && main.Impl == implementation["beforeText"].ToString(),
            "Batch denial leaves source and tree unchanged");
        grant = true;
        var response = Batch(operations);
        Status(response, "succeeded");
        var result = Result(response);
        Expect(approvals.Count == 2 && pous.CreateCount == 1 && main.Decl == declaration["proposedText"].ToString() &&
            main.Impl == implementation["proposedText"].ToString(), "One approval for four operations, including chained sections");
        var helper = pous.Children.Single(child => child.Name == "FB_Helper");
        Expect(helper.Children.Single().Name == "Start" && ((FullSource)helper).Decl == "FUNCTION_BLOCK FB_Helper\nVAR\nEND_VAR",
            "The exact reviewed source is used for the pending parent and its method");

        var approval = approvals.Last();
        string expectedReview = serializer.Serialize(new object[] {
            new { index = 0, op = "create", targetPath = "POUs^FB_Helper", parentPath = "POUs", name = "FB_Helper", kind = "fb",
                returnType = (string)null, access = (string)null, createGet = false, createSet = false,
                declarationText = "FUNCTION_BLOCK FB_Helper\nVAR\nEND_VAR", implementationText = (string)null,
                baselineDigest = (string)null, parentBatchIndex = (int?)null },
            new { index = 1, op = "create", targetPath = "POUs^FB_Helper^Start", parentPath = "POUs^FB_Helper", name = "Start", kind = "method",
                returnType = (string)null, access = "PUBLIC", createGet = false, createSet = false,
                declarationText = (string)null, implementationText = (string)null,
                baselineDigest = (string)null, parentBatchIndex = 0 },
            new { index = 2, op = "edit", previewId = declaration["previewOperationId"], objectId = mainId, section = "declaration",
                source = "automationInterface", baselineDigest = declaration["baselineDigest"], proposedDigest = declaration["proposedDigest"],
                projectRevision = declaration["projectRevision"], beforeText = declaration["beforeText"], proposedText = declaration["proposedText"] },
            new { index = 3, op = "edit", previewId = implementation["previewOperationId"], objectId = mainId, section = "implementation",
                source = "automationInterface", baselineDigest = implementation["baselineDigest"], proposedDigest = implementation["proposedDigest"],
                projectRevision = implementation["projectRevision"], beforeText = implementation["beforeText"], proposedText = implementation["proposedText"] }
        });
        string expectedBaseline = serializer.Serialize(new[] {
            new { index = 0, op = "create", target = "POUs^FB_Helper", baselineDigest = (string)null, parentBatchIndex = (int?)null },
            new { index = 1, op = "create", target = "POUs^FB_Helper^Start", baselineDigest = (string)null, parentBatchIndex = (int?)0 },
            new { index = 2, op = "edit", target = mainId, baselineDigest = (string)declaration["baselineDigest"], parentBatchIndex = (int?)null },
            new { index = 3, op = "edit", target = mainId, baselineDigest = (string)implementation["baselineDigest"], parentBatchIndex = (int?)null }
        });
        Expect(approval.Operation == "source.applyBatch" && approval.TargetObjectId == context.ProjectFile && approval.Section == "batch" &&
            approval.PreviewId == null && approval.JournalId == null && approval.BeforeText == "" && approval.ProposedText == expectedReview &&
            approval.BaselineDigest == Hash(expectedBaseline) && approval.ProposedDigest == Hash(expectedReview), "Exact ordered batch review and digests");
        var rows = ((object[])result["results"]).Select(Map).ToArray();
        Expect(result["batchOperationId"].Equals(approval.OperationId.ToString("D")) && (int)result["totalCount"] == 4 &&
            (int)result["appliedCount"] == 4 && result["failedIndex"] == null && result["source"].Equals("automationInterface") &&
            rows.All(row => row["status"].Equals("succeeded")) && rows[1]["physicalFile"].Equals(helper.PhysicalFile),
            "Batch report contains every item and its observed identity");
        var firstJournalId = (string)rows[2]["journalOperationId"];
        var secondJournalId = (string)rows[3]["journalOperationId"];
        Expect(firstJournalId != secondJournalId && firstJournalId != approval.OperationId.ToString("D"), "Distinct per-edit journals");
        foreach (var journalId in new[] { secondJournalId, firstJournalId })
        {
            var journal = Result(Call("source.journal", new { journalId }));
            Expect(journal["outcome"].Equals("succeeded"), "Batch edit journal resolves");
            Status(Call("source.rollback", RollbackArgs(journal, Guid.Parse(journalId))), "succeeded");
        }
        Expect(main.Decl == declaration["beforeText"].ToString() && main.Impl == implementation["beforeText"].ToString() &&
            helper.Children.Single().Name == "Start", "Reverse-order rollback restores both edits");
    }

    private void ApplyBatchMembers()
    {
        var parent = BatchCreateArgs("POUs", "FB_Members", "fb");
        parent["declarationText"] = "FUNCTION_BLOCK FB_Members";
        var first = BatchCreateArgs("POUs^FB_Members", "Start", "method");
        first["implementationText"] = "a := 1;";
        var second = BatchCreateArgs("POUs^FB_Members", "Reset", "method");
        documents.Values.Add(new OpenDocument { FullName = Path.Combine(pous.PhysicalFile, "FB_Members.TcPOU"),
            Saved = false, LiveText = "FUNCTION_BLOCK FB_Members" });
        var response = Batch(parent, first, second);
        Status(response, "succeeded");
        var owner = pous.Children.Single(child => child.Name == "FB_Members");
        Expect(owner.Children.Select(child => child.Name).SequenceEqual(new[] { "Start", "Reset" }) &&
            approvals.Count == 1, "Multiple pending-parent members use verified post-creation evidence");

        onApproval = () => main.Impl = "changed outside the batch";
        Status(Batch(BatchCreateArgs("POUs^Main", "Late", "method")), "conflict", "creation_parent_changed");
        Expect(main.CreateCount == 0, "Member creation rechecks the approved owner baseline");
    }

    private void ApplyBatchMembersWithUnexplainedDirtyOwner()
    {
        documents.Values.Clear();
        var first = BatchCreateArgs("POUs^Main", "Start", "method");
        first["implementationText"] = "a := 1;";
        var second = BatchCreateArgs("POUs^Main", "Reset", "method");

        var response = Batch(first, second);
        Status(response, "conflict", "unsaved_editor_changes");
        var result = Result(response);
        var rows = ((object[])result["results"]).Select(Map).ToArray();
        Expect(dirtyPaths.Contains(main.PhysicalFile) && documents.Count == 0 &&
            main.CreateCount == 1 && main.Children.All(child => child.Name != "Reset") &&
            (int)result["appliedCount"] == 1 && (int)result["failedIndex"] == 1 &&
            rows[0]["status"].Equals("succeeded") && rows[1]["status"].Equals("conflict"),
            "A dirty owner with no unsaved document evidence blocks the second write");
        Expect(rows[0]["dirtyState"].Equals("dirty") && result["dirtyState"].Equals("unknown"),
            "The successful item reports dirty and the batch has mixed dirty-state evidence");

        Clean();
        var last = BatchCreateArgs("POUs^Main", "Finish", "method");
        last["implementationText"] = "a := 2;";
        response = Batch(last);
        Status(response, "succeeded");
        result = Result(response);
        var row = Map(((object[])result["results"]).Single());
        Expect(row["dirtyState"].Equals("dirty") && result["dirtyState"].Equals("dirty") &&
            Map(response["provenance"])["dirtyState"].Equals("dirty"),
            "Even the final member reports the observed post-write dirty state in the receipt and provenance");
    }

    private void ApplyBatchMembersWithUnverifiedPostWriteDirtyState()
    {
        int observationFailures = 0;
        main.Written = file => {
            MarkDirty(file);
            documents.BeforeCount = () => {
                documents.BeforeCount = null;
                observationFailures++;
                throw new InvalidOperationException("Document enumeration failed.");
            };
        };
        var first = BatchCreateArgs("POUs^Main", "Start", "method");
        first["implementationText"] = "a := 1;";
        var second = BatchCreateArgs("POUs^Main", "Reset", "method");

        var response = Batch(first, second);
        Status(response, "conflict", "unsaved_editor_changes");
        var result = Result(response);
        var rows = ((object[])result["results"]).Select(Map).ToArray();
        var created = (FullSource)main.Children.Single(child => child.Name == "Start");
        Expect(observationFailures == 1 && created.Impl == "a := 1;" && main.CreateCount == 1 &&
            (int)result["appliedCount"] == 1 && (int)result["failedIndex"] == 1 &&
            rows[0]["status"].Equals("succeeded") && rows[0]["dirtyState"].Equals("unknown") &&
            rows[1]["status"].Equals("conflict"),
            "A post-write document enumeration failure preserves the verified creation and blocks the next member");
    }

    private void ApplyBatchReportsMemberDirtyState()
    {
        var member = BatchCreateArgs("POUs^Main", "Start", "method");
        member["implementationText"] = "a := 1;";
        var response = Batch(member);
        Status(response, "succeeded");
        var result = Result(response);
        var row = Map(((object[])result["results"]).Single());
        Expect(row["dirtyState"].Equals("dirty") && result["dirtyState"].Equals("dirty") &&
            Map(response["provenance"])["dirtyState"].Equals("dirty"),
            "A standalone member creation reports the post-write owner state in its row, summary and provenance");
    }

    private void ApplyBatchBindsExistingOwner()
    {
        grant = false;
        var member = BatchCreateArgs("POUs^Main", "Start", "method");
        Status(Batch(member), "refused", "approval_required");
        main.Impl = "a := 9;";
        Status(Batch(member), "refused", "approval_required");
        Expect(main.CreateCount == 0 && approvals[0].BaselineDigest != approvals[1].BaselineDigest,
            "The batch baseline digest binds the staged owner contents");
        foreach (var approval in approvals)
        {
            var review = Map(((object[])serializer.DeserializeObject(approval.ProposedText)).Single());
            var digest = (string)review["baselineDigest"];
            Expect(System.Text.RegularExpressions.Regex.IsMatch(digest, @"\A[0-9a-f]{64}\z") &&
                review["parentBatchIndex"] == null, "An existing owner has a fingerprint and no predecessor index");
            var baseline = serializer.Serialize(new[] {
                new { index = 0, op = "create", target = "POUs^Main^Start", baselineDigest = digest, parentBatchIndex = (int?)null }
            });
            Expect(approval.BaselineDigest == Hash(baseline) && approval.ProposedDigest == Hash(approval.ProposedText),
                "Both approval digests can be reconstructed from the existing-owner review");
        }
    }

    public static int Main()
    {
        using (var fixture = new AutomationSourceChecks())
        {
            fixture.Discover();
            fixture.Edit();
        }
        using (var fixture = new AutomationSourceChecks()) fixture.DirtyRollback();
        using (var fixture = new AutomationSourceChecks()) fixture.UnrelatedDocument();
        using (var fixture = new AutomationSourceChecks()) fixture.PreviewReplayBudget();
        using (var fixture = new AutomationSourceChecks()) fixture.MixedOwner();
        using (var fixture = new AutomationSourceChecks()) fixture.Create();
        using (var fixture = new AutomationSourceChecks()) fixture.ApplyBatch();
        using (var fixture = new AutomationSourceChecks()) fixture.ApplyBatchMembers();
        using (var fixture = new AutomationSourceChecks()) fixture.ApplyBatchMembersWithUnexplainedDirtyOwner();
        using (var fixture = new AutomationSourceChecks()) fixture.ApplyBatchMembersWithUnverifiedPostWriteDirtyState();
        using (var fixture = new AutomationSourceChecks()) fixture.ApplyBatchReportsMemberDirtyState();
        using (var fixture = new AutomationSourceChecks()) fixture.ApplyBatchBindsExistingOwner();
        using (var fixture = new AutomationSourceChecks()) fixture.CreationApprovalExpiresBeforeSubmission();
        using (var fixture = new AutomationSourceChecks()) fixture.CreationDiskBoundary();
        using (var fixture = new AutomationSourceChecks(nestedProjectDirectory: true)) fixture.CaseSensitiveCreationBoundary();
        using (var disabled = new AutomationSourceChecks(enable: false))
        {
            Status(disabled.Call("source.targets", new { }), "unsupported", "source_features_disabled");
            Status(disabled.Call("source.create", disabled.CreateArgs("POUs", "Disabled", "fb")), "unsupported", "source_features_disabled");
            Expect(disabled.approvals.Count == 0, "Build/Debug hosts cannot approve source");
        }
        Console.WriteLine("Automation source fixture passed " + assertions + " assertions.");
        return 0;
    }

    public void Dispose() => provider.Dispose();
    private sealed class Immediate : SynchronizationContext
    {
        public override void Post(SendOrPostCallback callback, object state) => callback(state);
    }
}
