using System;
using System.Collections.Generic;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using TwinCatMcp.Engineering.Host;
using Microsoft.VisualStudio.Text;

namespace Microsoft.VisualStudio.Text
{
    public interface ITextBuffer { bool CheckEditAccess(); ITextEdit CreateEdit(); ITextSnapshot CurrentSnapshot { get; } }
    public interface ITextBufferEdit { ITextSnapshot Snapshot { get; } ITextSnapshot Apply(); }
    public interface ITextEdit : ITextBufferEdit, IDisposable { bool Replace(int start, int length, string text); bool HasFailedChanges { get; } }
    public interface ITextSnapshot { int Length { get; } string GetText(); }
    namespace Projection { public interface IProjectionBufferBase : ITextBuffer { } }
}
sealed class Snapshot : ITextSnapshot
{
    readonly string text;
    internal Snapshot(string value) { text = value; }
    public int Length { get { return text.Length; } }
    public string GetText() { return text; }
}
sealed class Buffer : ITextBuffer
{
    internal string Text;
    internal int Applies;
    internal Action AfterApply;
    public bool CheckEditAccess() { return true; }
    public ITextSnapshot CurrentSnapshot { get { return new Snapshot(Text); } }
    public ITextEdit CreateEdit() { return new Edit(this); }
    sealed class Edit : ITextEdit
    {
        readonly Buffer buffer; readonly ITextSnapshot snapshot; string replacement;
        internal Edit(Buffer b) { buffer = b; snapshot = b.CurrentSnapshot; }
        public ITextSnapshot Snapshot { get { return snapshot; } }
        public bool Replace(int start, int length, string text) { replacement = text; return true; }
        public bool HasFailedChanges { get { return false; } }
        public ITextSnapshot Apply() { buffer.Text = replacement; buffer.Applies++; var result = buffer.CurrentSnapshot; if (buffer.AfterApply != null) buffer.AfterApply(); return result; }
        public void Dispose() { }
    }
}
static class Checks
{
    sealed class Inline : SynchronizationContext { public override void Post(SendOrPostCallback cb, object state) { cb(state); } }
    static void Require(bool value, string text) { if (!value) throw new Exception(text); }
    static string Hash(string text) { using (var sha = SHA256.Create()) return BitConverter.ToString(sha.ComputeHash(Encoding.UTF8.GetBytes(text))).Replace("-", "").ToLowerInvariant(); }
    static Dictionary<string, object> Result(Dictionary<string, object> response) { return (Dictionary<string, object>)response["result"]; }
    static string Status(Dictionary<string, object> response) { return (string)response["status"]; }
    static void CheckBatch(string dir, string project, string projectXml, string source, string original, HostContext context)
    {
        const string suffix = "|11111111-1111-1111-1111-111111111111|Main";
        var secondPath = Path.Combine(dir, "Second.TcPOU");
        File.WriteAllText(secondPath, "untouched second fixture");
        File.WriteAllText(project, projectXml.Replace("</ItemGroup>", "<Compile Include=\"Second.TcPOU\" /></ItemGroup>"));
        var first = new Buffer { Text = original };
        var second = new Buffer { Text = original };
        bool secondVisible = true;
        int approvals = 0;
        var json = new JavaScriptSerializer();
        string lastRequest = null;
        using (var provider = EngineeringProviderFactory.CreateWithEditorAccess(new object(), path => path != project,
            () => context, _ => { approvals++; return true; }, new Inline(),
            path => path == source ? first : path == secondPath && secondVisible ? second : null))
        {
            Dictionary<string, object> Call(string operation, object args, Guid? id = null)
            {
                var request = json.Serialize(new { protocolVersion = 1, sessionId = context.SessionId.ToString("D"),
                    operationId = (id ?? Guid.NewGuid()).ToString("D"), operation, expected = new {
                        idePid = context.IdePid, ideStartedUtc = context.IdeStartedUtc.ToString("o"),
                        solutionFile = context.SolutionFile, projectFile = context.ProjectFile, contextEpoch = context.ContextEpoch
                    }, arguments = args });
                lastRequest = request;
                return (Dictionary<string, object>)json.DeserializeObject(provider.DispatchAsync(request, CancellationToken.None).GetAwaiter().GetResult());
            }
            object Stage(string file, string section, string text)
            {
                var response = Call("source.preview", new { objectId = file + suffix, section, proposedText = text });
                Require(Status(response) == "succeeded", json.Serialize(response));
                var p = Result(response);
                return new { op = "edit", previewId = p["previewOperationId"], baselineDigest = p["baselineDigest"],
                    proposedDigest = p["proposedDigest"], projectRevision = p["projectRevision"] };
            }
            Dictionary<string, object> Batch(Guid id, params object[] operations)
            {
                return Call("source.applyBatch", new { operations, approvalExpiresUtc = DateTime.UtcNow.AddSeconds(90).ToString("o") }, id);
            }
            Dictionary<string, object> Row(Dictionary<string, object> response, int index) =>
                (Dictionary<string, object>)((object[])Result(response)["results"])[index];
            Dictionary<string, object> ReadJournal(Dictionary<string, object> row)
            {
                var response = Call("source.journal", new { journalId = row["journalOperationId"] });
                Require(Status(response) == "succeeded", json.Serialize(response));
                return Result(response);
            }
            void Undo(Dictionary<string, object> row)
            {
                var journal = ReadJournal(row);
                var response = Call("source.rollback", new { journalId = row["journalOperationId"],
                    baselineDigest = journal["proposedDigest"], proposedDigest = journal["baselineDigest"],
                    projectRevision = journal["projectRevision"], approvalExpiresUtc = DateTime.UtcNow.AddSeconds(90).ToString("o") });
                Require(Status(response) == "succeeded", json.Serialize(response));
            }

            var declaration = Stage(source, "declaration", "PROGRAM Main\nVAR x : INT; END_VAR");
            var implementation = Stage(source, "implementation", "x := 2;");
            var applied = Batch(Guid.NewGuid(), declaration, implementation);
            Require(Status(applied) == "succeeded" && first.Applies == 2 && approvals == 1, json.Serialize(applied));
            Require(first.Text == original.Replace("PROGRAM Main", "PROGRAM Main\nVAR x : INT; END_VAR").Replace("a := 1;", "x := 2;"),
                "Both XML changes are applied to the same buffer");
            Require(Row(applied, 1)["baselineDigest"].Equals(Row(applied, 0)["proposedDigest"]),
                "The second journal uses the first journal's verified whole-buffer post-image");
            Undo(Row(applied, 1));
            Undo(Row(applied, 0));
            Require(first.Text == original && first.Applies == 4, "Both XML changes can be rolled back");

            declaration = Stage(source, "declaration", "PROGRAM Main\nVAR y : INT; END_VAR");
            var secondEdit = Stage(secondPath, "implementation", "a := 3;");
            var skippedEdit = Stage(secondPath, "declaration", "PROGRAM Main\nVAR z : INT; END_VAR");
            first.AfterApply = () => second.Text = original.Replace("a := 1;", "a := 99;");
            var conflict = Batch(Guid.NewGuid(), declaration, secondEdit, skippedEdit);
            Require(Status(conflict) == "conflict" && (int)Result(conflict)["appliedCount"] == 1 &&
                (int)Result(conflict)["failedIndex"] == 1 && Row(conflict, 1)["error"].Equals("baseline_changed") &&
                Row(conflict, 2)["status"].Equals("skipped") && Row(conflict, 2)["error"].Equals("prior_batch_operation_failed") &&
                Row(conflict, 2)["journalOperationId"] == null && second.Applies == 0, json.Serialize(conflict));
            first.AfterApply = null;
            Undo(Row(conflict, 0));
            second.Text = original;
            var recovered = Batch(Guid.NewGuid(), secondEdit, skippedEdit);
            Require(Status(recovered) == "succeeded" && second.Applies == 2, "Conflicting and skipped previews were not consumed");
            Undo(Row(recovered, 1));
            Undo(Row(recovered, 0));

            declaration = Stage(source, "declaration", "PROGRAM Main\nVAR p : INT; END_VAR");
            secondEdit = Stage(secondPath, "implementation", "a := 4;");
            skippedEdit = Stage(source, "implementation", "a := 5;");
            second.AfterApply = () => secondVisible = false;
            var uncertainId = Guid.NewGuid();
            var uncertain = Batch(uncertainId, declaration, secondEdit, skippedEdit);
            var exactRequest = lastRequest;
            Require(Status(uncertain) == "unknown" && (int)Result(uncertain)["appliedCount"] == 1 &&
                (int)Result(uncertain)["failedIndex"] == 1 && Row(uncertain, 2)["status"].Equals("skipped"), json.Serialize(uncertain));
            Require(ReadJournal(Row(uncertain, 0))["outcome"].Equals("succeeded") &&
                ReadJournal(Row(uncertain, 1))["outcome"].Equals("unknown"), "Both the prior success and uncertain submission retain journals");
            var appliedCount = first.Applies + second.Applies;
            var approvalCount = approvals;
            var sameRequest = provider.DispatchAsync(exactRequest, CancellationToken.None).GetAwaiter().GetResult();
            Require(sameRequest == json.Serialize(uncertain), "An exact replay returns the cached unknown response");
            var replay = Call("source.applyBatch", new { operations = Array.Empty<object>(), approvalExpiresUtc = DateTime.UtcNow.AddSeconds(90).ToString("o") }, uncertainId);
            Require(Status(replay) == "refused" && replay["error"].Equals("operation_id_reused") &&
                approvals == approvalCount && first.Applies + second.Applies == appliedCount, "Reusing the batch ID never dispatches more writes");
            Undo(Row(uncertain, 0));
            Require(Status(Batch(Guid.NewGuid(), skippedEdit)) == "succeeded", "An unknown leaves skipped previews usable after baseline restoration");
            Require(File.ReadAllText(source) == "untouched fixture" && File.ReadAllText(secondPath) == "untouched second fixture", "XML batch does not save either file");
        }
    }

    static void Main()
    {
        string dir = Path.Combine(Path.GetTempPath(), "provider-source-" + Guid.NewGuid().ToString("D"));
        Directory.CreateDirectory(dir);
        try {
            string project = Path.Combine(dir, "Test.plcproj"), source = Path.Combine(dir, "Main.TcPOU"), solution = Path.Combine(dir, "Test.sln");
            string projectXml = @"<Project xmlns=""http://schemas.microsoft.com/developer/msbuild/2003""><ItemGroup><Compile Include=""Main.TcPOU"" /></ItemGroup><Import Project=""$(MSBuildExtensionsPath)\Beckhoff\TwinCAT\v3.1\TcPlcProject.targets"" /></Project>";
            File.WriteAllText(project, projectXml); File.WriteAllText(source, "untouched fixture");
            string original = "<TcPlcObject><POU Name=\"Main\" Id=\"{11111111-1111-1111-1111-111111111111}\"><Declaration><![CDATA[PROGRAM Main]]></Declaration><Implementation><ST><![CDATA[a := 1;]]></ST></Implementation></POU></TcPlcObject>";
            var buffer = new Buffer { Text = original }; object active = buffer;
            string target = source + "|11111111-1111-1111-1111-111111111111|Main";
            var session = Guid.NewGuid(); var started = DateTime.UtcNow;
            var context = new HostContext(session, 123, started, solution, project, "epoch");
            var json = new JavaScriptSerializer(); ApprovalRequest observed = null;
            string lastRequest = null; int approvals = 0;
            bool suspended = false;
            Guid expectedOperation = Guid.Empty; string expectedOperationName = null, expectedPreview = null, expectedJournal = null;
            string expectedBaseline = null, expectedProposed = null; DateTime expectedExpiry = default(DateTime);
            using (var provider = EngineeringProviderFactory.CreateWithEditorAccess(new object(), p => p == project ? (bool?)false : true,
                () => context, approval => {
                    observed = approval; approvals++;
                    return !suspended && approval.SessionId == session && approval.OperationId == expectedOperation && approval.Operation == expectedOperationName &&
                        ReferenceEquals(approval.Expected, context) && approval.TargetObjectId == target && approval.Section == "implementation" &&
                        approval.PreviewId == expectedPreview && approval.JournalId == expectedJournal && approval.BaselineDigest == expectedBaseline &&
                        approval.ProposedDigest == expectedProposed && approval.CanonicalRequestDigest == Hash(lastRequest) &&
                        approval.RawRequestJson == lastRequest && Hash(approval.RawRequestJson) == approval.CanonicalRequestDigest &&
                        approval.ExpiresUtc == expectedExpiry && approval.ExpiresUtc > DateTime.UtcNow;
                }, new Inline(), _ => active)) {
                Func<Guid, string, object, Dictionary<string, object>> call = (id, operation, args) => {
                    lastRequest = json.Serialize(new { protocolVersion = 1, sessionId = session.ToString("D"), operationId = id.ToString("D"), operation,
                        expected = new { idePid = 123, ideStartedUtc = started.ToString("o"), solutionFile = solution, projectFile = project, contextEpoch = "epoch" }, arguments = args });
                    return (Dictionary<string, object>)json.DeserializeObject(provider.DispatchAsync(lastRequest, CancellationToken.None).GetAwaiter().GetResult());
                };
                var discovered = call(Guid.NewGuid(), "source.targets", new { moniker = source });
                Require(Status(discovered) == "succeeded", "source.targets: " + json.Serialize(discovered));
                var targets = (object[])Result(discovered)["targets"];
                Require(targets.Length == 1 && (string)((Dictionary<string, object>)targets[0])["objectId"] == target, "source targets owns GUID/name mapping");
                var read = call(Guid.NewGuid(), "source.read", new { objectId = target, section = "implementation" });
                Require(Status(read) == "succeeded" && (string)Result(read)["text"] == "a := 1;", "source.read: " + json.Serialize(read));
                File.WriteAllText(project, projectXml.Replace("Include=\"Main.TcPOU\"", "Include=\"Main.TcPOU\" Exclude=\"Main.TcPOU\""));
                Require(Status(call(Guid.NewGuid(), "source.read", new { objectId = target, section = "implementation" })) == "refused", "Exclude rejected");
                File.WriteAllText(project, projectXml.Replace("</Project>", "<Target Name=\"Alter\" /></Project>"));
                Require(Status(call(Guid.NewGuid(), "source.read", new { objectId = target, section = "implementation" })) == "refused", "Target rejected");
                File.WriteAllText(project, projectXml);
                Require(Status(call(Guid.NewGuid(), "source.preview", new { objectId = target, section = "implementation", proposedText = new string('x', 65537) })) == "refused", "section limit");
                Guid previewId = Guid.NewGuid();
                var preview = call(previewId, "source.preview", new { objectId = target, section = "implementation", proposedText = "a := 2;" });
                Require(Status(preview) == "succeeded", "preview: " + json.Serialize(preview));
                var p = Result(preview);
                string baseline = (string)p["baselineDigest"], proposed = (string)p["proposedDigest"], projectRevision = (string)p["projectRevision"];
                Require((string)p["beforeText"] == "a := 1;" && (string)p["proposedText"] == "a := 2;", "preview images");
                Require(baseline == Hash(original) && proposed == Hash(original.Replace("a := 1;", "a := 2;")), "whole-buffer digest");
                int priorApprovals = approvals;
                var rejectedDigest = call(Guid.NewGuid(), "source.apply", new { previewId = previewId.ToString("D"), approvalExpiresUtc = DateTime.UtcNow.AddSeconds(90).ToString("o"), baselineDigest = new string('0', 64), proposedDigest = proposed, projectRevision });
                Require(Status(rejectedDigest) == "refused" && approvals == priorApprovals, "wrong digest rejected");
                var expired = call(Guid.NewGuid(), "source.apply", new { previewId = previewId.ToString("D"), approvalExpiresUtc = DateTime.UtcNow.AddSeconds(-1).ToString("o"), baselineDigest = baseline, proposedDigest = proposed, projectRevision });
                Require(Status(expired) == "refused" && approvals == priorApprovals, "expired approval rejected");
                var applyId = Guid.NewGuid(); var expiry = DateTime.UtcNow.AddSeconds(90);
                expectedOperation = applyId; expectedOperationName = "source.apply"; expectedPreview = previewId.ToString("D"); expectedJournal = null;
                expectedBaseline = baseline; expectedProposed = proposed; expectedExpiry = expiry;
                var applied = call(applyId, "source.apply", new { previewId = previewId.ToString("D"), approvalExpiresUtc = expiry.ToString("o"), baselineDigest = baseline, proposedDigest = proposed, projectRevision });
                Require(Status(applied) == "succeeded", "apply: " + json.Serialize(applied));
                Require(observed != null && observed.SessionId == session && observed.OperationId == applyId && observed.Operation == "source.apply" &&
                    observed.TargetObjectId == target && observed.Section == "implementation" && observed.PreviewId == previewId.ToString("D") && observed.JournalId == null &&
                    observed.BaselineDigest == baseline && observed.ProposedDigest == proposed && observed.CanonicalRequestDigest == Hash(lastRequest) &&
                    observed.ExpiresUtc == expiry && observed.ExpiresUtc > DateTime.UtcNow, "apply approval binding");
                Require(buffer.Text == original.Replace("a := 1;", "a := 2;") && buffer.Applies == 1, "apply exact content");
                Require(observed.BeforeText == "a := 1;" && observed.ProposedText == "a := 2;", "approval diff comes from trusted cached preview");
                var undoId = Guid.NewGuid(); expiry = DateTime.UtcNow.AddSeconds(90);
                expectedOperation = undoId; expectedOperationName = "source.rollback"; expectedJournal = applyId.ToString("D");
                expectedBaseline = proposed; expectedProposed = baseline; expectedExpiry = expiry;
                var rollback = call(undoId, "source.rollback", new { journalId = applyId.ToString("D"), approvalExpiresUtc = expiry.ToString("o"), baselineDigest = proposed, proposedDigest = baseline, projectRevision });
                Require(Status(rollback) == "succeeded", "rollback: " + json.Serialize(rollback));
                Require((string)Result(rollback)["journalOperationId"] == applyId.ToString("D"), "rollback returns original queryable journal");
                Require(observed.OperationId == undoId && observed.Operation == "source.rollback" && observed.TargetObjectId == target && observed.Section == "implementation" &&
                    observed.PreviewId == previewId.ToString("D") && observed.JournalId == applyId.ToString("D") && observed.BaselineDigest == proposed && observed.ProposedDigest == baseline &&
                    observed.CanonicalRequestDigest == Hash(lastRequest) && observed.ExpiresUtc == expiry && buffer.Text == original, "rollback approval binding");
                Require(observed.BeforeText == "a := 2;" && observed.ProposedText == "a := 1;", "rollback approval diff is trusted reverse image");
                previewId = Guid.NewGuid(); preview = call(previewId, "source.preview", new { objectId = target, section = "implementation", proposedText = "a := 9;" }); p = Result(preview);
                var ownEditId = Guid.NewGuid(); expiry = DateTime.UtcNow.AddSeconds(90);
                expectedOperation = ownEditId; expectedOperationName = "source.apply"; expectedPreview = previewId.ToString("D"); expectedJournal = null;
                expectedBaseline = (string)p["baselineDigest"]; expectedProposed = (string)p["proposedDigest"]; expectedExpiry = expiry;
                buffer.AfterApply = () => suspended = true;
                var ownEdit = call(ownEditId, "source.apply", new { previewId = previewId.ToString("D"), approvalExpiresUtc = expiry.ToString("o"), baselineDigest = expectedBaseline, proposedDigest = expectedProposed, projectRevision });
                Require(Status(ownEdit) == "succeeded" && suspended && ReferenceEquals(active, buffer), "own edit suspension: " + json.Serialize(ownEdit));
                suspended = false; buffer.AfterApply = null; buffer.Text = original;
                previewId = Guid.NewGuid(); preview = call(previewId, "source.preview", new { objectId = target, section = "implementation", proposedText = "a := 3;" }); p = Result(preview);
                buffer.Text = buffer.Text.Replace("PROGRAM Main", "PROGRAM Other");
                int before = approvals;
                var stale = call(Guid.NewGuid(), "source.apply", new { previewId = previewId.ToString("D"), approvalExpiresUtc = DateTime.UtcNow.AddSeconds(90).ToString("o"), baselineDigest = (string)p["baselineDigest"], proposedDigest = (string)p["proposedDigest"], projectRevision = (string)p["projectRevision"] });
                Require(Status(stale) == "conflict" && approvals == before, "stale source: " + json.Serialize(stale));
                buffer.Text = original; previewId = Guid.NewGuid(); preview = call(previewId, "source.preview", new { objectId = target, section = "implementation", proposedText = "a := 4;" }); p = Result(preview);
                var uncertainId = Guid.NewGuid(); buffer.AfterApply = () => active = null;
                expiry = DateTime.UtcNow.AddSeconds(90);
                expectedOperation = uncertainId; expectedOperationName = "source.apply"; expectedPreview = previewId.ToString("D"); expectedJournal = null;
                expectedBaseline = (string)p["baselineDigest"]; expectedProposed = (string)p["proposedDigest"]; expectedExpiry = expiry;
                var uncertain = call(uncertainId, "source.apply", new { previewId = previewId.ToString("D"), approvalExpiresUtc = expiry.ToString("o"), baselineDigest = (string)p["baselineDigest"], proposedDigest = (string)p["proposedDigest"], projectRevision = (string)p["projectRevision"] });
                var exactRequest = lastRequest;
            Require(Status(uncertain) == "unknown", "identity loss: " + json.Serialize(uncertain));
                var repeat = call(uncertainId, "source.apply", new { previewId = previewId.ToString("D"), approvalExpiresUtc = expiry.ToString("o"), baselineDigest = (string)p["baselineDigest"], proposedDigest = (string)p["proposedDigest"], projectRevision = (string)p["projectRevision"] });
                Require(Status(repeat) == "unknown" && buffer.Applies == 4, "unknown replay must not mutate");
                var journal = call(Guid.NewGuid(), "source.journal", new { journalId = uncertainId.ToString("D") });
                Require(Status(journal) == "succeeded" && (string)Result(journal)["outcome"] == "unknown" && (string)Result(journal)["proposedText"] == "a := 4;", "unknown journal: " + json.Serialize(journal));
                Require(File.ReadAllText(source) == "untouched fixture", "source disk modified");
            }
            CheckBatch(dir, project, projectXml, source, original, context);
            Console.WriteLine("Provider source end-to-end fixture checks passed");
        } finally {
            if (!Path.GetFullPath(dir).StartsWith(Path.Combine(Path.GetTempPath(), "provider-source-"), StringComparison.OrdinalIgnoreCase)) throw new InvalidOperationException();
            Directory.Delete(dir, true);
        }
    }
}
