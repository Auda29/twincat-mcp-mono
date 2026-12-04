using System;
using TwinCatMcp.Engineering.Host;

internal static class SourcePolicyChecks
{
    private static int checks;
    private static string Id() { return Guid.NewGuid().ToString("D"); }
    private static void Expect(bool condition, string name)
    { if (!condition) throw new Exception(name); checks++; }
    private static void Status(SourceResult result, string expected, string name)
    { Expect(result.Status == expected, name + ": " + result.Status); }

    public static int Main()
    {
        IdeSnapshotChecks.Run();
        var context = "bound-session/context-1";
        var approvals = 0;
        var unsupported = new SourcePolicy(() => context, _ => { approvals++; return true; });
        Status(unsupported.Preview(Id(), "POU:Main", "implementation", "next"), "unsupported", "default fails closed");
        Expect(approvals == 0, "unsupported consumes no approval");

        var editor = new FakeEditor(() => context);
        SourceApproval consumed = null;
        var policy = new SourcePolicy(editor, () => context, a => { approvals++; consumed = a; return true; });
        var preview = Id();
        Status(policy.Preview(preview, "POU:Main", "implementation", "next"), "succeeded", "preview");
        Expect(editor.Writes == 0 && approvals == 0, "preview never writes or approves");
        Status(policy.Preview(preview, "POU:Main", "implementation", "different"), "refused", "id reuse refused");
        var apply = Id();
        Status(policy.Apply(apply, preview), "succeeded", "apply");
        Expect(editor.Text == "next" && editor.Writes == 1, "apply changes exact live text");
        Expect(consumed.OperationId == apply && consumed.Operation == "source.apply" &&
            consumed.BaselineDigest != consumed.ProposedDigest && consumed.ContextIdentity == context,
            "approval binds operation context and both images");
        Status(policy.Apply(apply, preview), "succeeded", "apply retry cached");
        Expect(editor.Writes == 1 && approvals == 1, "retry never repeats approval or mutation");
        Status(policy.Apply(Id(), preview), "refused", "preview is single submission");
        editor.Text = "user edit";
        Status(policy.Rollback(Id(), apply), "conflict", "rollback rejects changed post image");
        editor.Text = "next";
        var undo = Id();
        Status(policy.Rollback(undo, apply), "succeeded", "rollback");
        Expect(editor.Text == "original" && editor.Writes == 2, "rollback restores exact pre image");
        Status(policy.Rollback(undo, apply), "succeeded", "rollback retry cached");
        Status(policy.Rollback(Id(), apply), "refused", "rollback single submission");

        var raced = Id();
        Status(policy.Preview(raced, "POU:Main", "implementation", "raced"), "succeeded", "race preview");
        editor.BeforeExchange = () => editor.Text = "concurrent edit";
        var racedApply = Id();
        var conflict = policy.Apply(racedApply, raced);
        Status(conflict, "conflict", "atomic final compare rejects race");
        Expect(conflict.ErrorCode == "source_exchange_conflict" && editor.Text == "concurrent edit" && editor.Writes == 2,
            "pre-setter conflict retains concurrent edit");
        Expect(!conflict.Result.ContainsKey("journalOperationId"), "pre-setter apply conflict omits the released journal ID");
        Status(policy.GetJournal(racedApply), "refused", "pre-setter conflict leaves no journal");
        editor.BeforeExchange = null;
        editor.Text = "original";
        Status(policy.Apply(racedApply, raced), "conflict", "pre-setter apply conflict is replayed");
        var retryApply = Id();
        Status(policy.Apply(retryApply, raced), "succeeded", "fresh apply may claim the same preview");

        var racedRollback = Id();
        editor.BeforeExchange = () => editor.Text = "concurrent edit";
        var rollbackConflict = policy.Rollback(racedRollback, retryApply);
        Expect(rollbackConflict.ErrorCode == "source_exchange_conflict", "final rollback comparison conflicts");
        Expect((string)rollbackConflict.Result["journalOperationId"] == retryApply, "pre-setter rollback conflict retains the original journal ID");
        Expect(!(bool)policy.GetJournal(retryApply).Result["rollbackSubmitted"], "pre-setter conflict releases rollback claim");
        editor.BeforeExchange = null;
        editor.Text = "raced";
        Status(policy.Rollback(racedRollback, retryApply), "conflict", "pre-setter rollback conflict is replayed");
        editor.ThrowAfterWrite = true;
        var unknownRollback = Id();
        Status(policy.Rollback(unknownRollback, retryApply), "unknown", "fresh rollback submits and fails after write");
        editor.ThrowAfterWrite = false;
        editor.Text = "raced";
        Status(policy.Rollback(unknownRollback, retryApply), "unknown", "unknown rollback outcome is replayed");
        Expect(policy.Rollback(Id(), retryApply).ErrorCode == "rollback_already_submitted", "unknown rollback cannot retry");
        Expect(editor.Writes == 4, "only the fresh apply and rollback reached setters");

        var uncertain = Id();
        Status(policy.Preview(uncertain, "POU:Main", "implementation", "uncertain"), "succeeded", "unknown preview");
        editor.ThrowAfterWrite = true;
        var unknownApply = Id();
        Status(policy.Apply(unknownApply, uncertain), "unknown", "exception after write unknown");
        var writes = editor.Writes;
        Status(policy.Apply(unknownApply, uncertain), "unknown", "unknown retry cached");
        var unknownJournal = policy.GetJournal(unknownApply);
        Expect(unknownJournal.Status == "succeeded" && (string)unknownJournal.Result["outcome"] == "unknown", "unknown journal remains readable");
        Status(policy.Apply(Id(), uncertain), "refused", "unknown prevents preview replay");
        Status(policy.Rollback(Id(), unknownApply), "refused", "unknown journal cannot undo without resolution");
        Expect(editor.Writes == writes, "unknown never retried");
        editor.ThrowAfterWrite = false;

        editor.Attested = false;
        Status(policy.Preview(Id(), "POU:Main", "implementation", "next"), "refused", "unattested source rejected");
        editor.Attested = true;
        Status(policy.Preview(Id(), "POU:Main", "interface", "next"), "refused", "unsupported section rejected");
        Status(policy.Preview(Id(), "POU:Main", "implementation", "\ud800"), "refused", "invalid Unicode rejected");

        var denied = new SourcePolicy(editor, () => context, _ => false);
        var deniedPreview = Id();
        Status(denied.Preview(deniedPreview, "POU:Main", "implementation", "denied"), "succeeded", "denied preview");
        Status(denied.Apply(Id(), deniedPreview), "refused", "approval refusal");
        Expect(editor.Writes == writes, "denial prevents mutation");

        var nestedEditor = new FakeEditor(() => context);
        SourcePolicy nested = null;
        var nestedPreview = Id();
        var entered = false;
        nested = new SourcePolicy(nestedEditor, () => context, _ => {
            if (!entered) { entered = true; nested.Apply(Id(), nestedPreview); }
            return true;
        });
        // Identical before/after text also needs the single-submission guard.
        Status(nested.Preview(nestedPreview, "POU:Main", "implementation", "original"), "succeeded", "reentrant preview");
        Status(nested.Apply(Id(), nestedPreview), "refused", "reentrant approval cannot submit preview twice");
        Expect(nestedEditor.Writes == 1, "only one reentrant mutation");

        var rebinding = new SourcePolicy(editor, () => context, _ => { context = "new-binding"; return true; });
        var rebindPreview = Id();
        Status(rebinding.Preview(rebindPreview, "POU:Main", "implementation", "rebind"), "succeeded", "rebind preview");
        Status(rebinding.Apply(Id(), rebindPreview), "refused", "context rechecked after approval");
        Status(policy.Read("POU:Main", "implementation"), "refused", "stale context read");
        Expect(editor.Writes == writes, "rebind prevents mutation");

        CheckRetentionBudget();
        CheckBatchSubmission();
        Console.WriteLine("Source policy synthetic checks passed: " + checks);
        return 0;
    }

    private static void CheckBatchSubmission()
    {
        const string context = "batch-session";
        const string target = "POU:Main", section = "implementation";
        var editor = new FakeEditor(() => context);
        var approvals = 0;
        var policy = new SourcePolicy(editor, () => context, _ => { approvals++; return true; });
        var id = Id();
        var preview = policy.Preview(id, target, section, "replacement", deferPublication: true);
        Status(preview, "succeeded", "prepare unpublished preview");
        var baseline = (string)preview.Result["baselineDigest"];
        var proposed = (string)preview.Result["proposedDigest"];
        var revision = (string)preview.Result["projectRevision"];
        Expect(policy.StageBatchEdit(id, baseline, proposed, revision, out _, out _).ErrorCode == "preview_not_found",
            "batch cannot stage an unpublished preview");
        policy.PublishPreview(id);
        Expect(policy.StageBatchEdit(id, proposed, baseline, revision, out _, out _).ErrorCode == "invalid_source_arguments",
            "batch rejects unmatched approval digests");
        Expect(policy.StageBatchEdit(id, baseline, proposed, revision, out var staged, out _) == null,
            "stage the published exact baseline");
        var journalId = Id();
        var refused = policy.ApplyBatchEdit(journalId, staged, null, () => false, out _, out _);
        Expect(refused.ErrorCode == "approval_expired" && !staged.Consumed && editor.Writes == 0,
            "authorization failure leaves the staged preview unconsumed");
        editor.BeforeExchange = () => {
            Expect(policy.GetJournal(journalId).Result["outcome"].Equals("unknown"), "journal is visible before setter");
            editor.Text = "external edit";
        };
        Status(policy.ApplyBatchEdit(journalId, staged, null, () => true, out _, out _), "conflict", "batch final compare");
        Expect(!staged.Consumed && policy.GetJournal(journalId).ErrorCode == "journal_not_found",
            "pre-submission conflict releases the preview and journal");
        editor.BeforeExchange = null;
        editor.Text = "original";
        Status(policy.ApplyBatchEdit(Id(), staged, null, () => true, out var image, out _), "succeeded", "batch submission");
        Expect(staged.Consumed && image.BufferText == "replacement" && editor.Writes == 1 && approvals == 0,
            "batch uses its existing authorization and returns a verified post-image");
    }

    private static void CheckRetentionBudget()
    {
        const string context = "retention-session";
        const string target = "POU:Main", section = "implementation";
        var editor = new FakeEditor(() => context) { BufferPadding = new string('x', SourcePolicy.MaxBufferLength - 16) };
        var retention = new SourcePolicy.RetentionBudget();
        var policy = new SourcePolicy(editor, () => context, _ => true, retention: retention);
        var otherPolicy = new SourcePolicy(editor, () => context, _ => true, retention: retention);
        var firstPreview = Id();
        Status(policy.Preview(firstPreview, target, section, "first"), "succeeded", "large XML preview");
        var apply = Id();
        Status(policy.Apply(apply, firstPreview), "succeeded", "large XML apply shares the retained images");
        for (int i = 0; i < 3; i++)
            Status(policy.Preview(Id(), target, section, "next"), "succeeded", "large XML preview fits aggregate budget");
        var rejected = policy.Preview(Id(), target, section, "over budget");
        Expect(rejected.Status == "refused" && rejected.ErrorCode == "source_session_memory_limit", "aggregate retained preview and journal budget");
        Expect(otherPolicy.Preview(Id(), target, section, "over budget").ErrorCode == "source_session_memory_limit", "session policies share the retention budget");
        Status(policy.GetJournal(apply), "succeeded", "memory limit leaves previous journal readable");
        Status(policy.Rollback(Id(), apply), "succeeded", "memory limit leaves previous journal usable");
    }

    private sealed class FakeEditor : ISourceEditor
    {
        private readonly Func<string> context;
        internal string Text = "original";
        internal string BufferPadding = "";
        internal int Writes;
        internal bool Attested = true;
        internal bool ThrowAfterWrite;
        internal Action BeforeExchange;
        internal FakeEditor(Func<string> context) { this.context = context; }
        public bool HasVerifiedAtomicLiveBufferSemantics { get { return true; } }
        public SourceSnapshot Read(string contextIdentity, string objectId, string section, bool isRollback = false)
        {
            return new SourceSnapshot { ContextIdentity = context(), ObjectId = objectId, Section = section,
                Text = Text, BufferText = BufferPadding + Text, ProjectRevision = "project", BufferIdentity = this,
                PhysicalFile = @"C:\fixture\Main.TcPOU", DirtyState = "clean",
                BuildReplacement = text => BufferPadding + text,
                IsExistingStructuredTextObject = Attested, IsOrdinaryPlcSource = Attested,
                IsUnambiguousIdentity = Attested, IsVerifiedLiveBuffer = Attested };
        }
        public SourceExchangeOutcome CompareExchange(SourceEditRequest request)
        {
            if (BeforeExchange != null) BeforeExchange();
            if (request.ContextIdentity != context() || Text != request.ExpectedText || BufferPadding + Text != request.ExpectedBufferText || !Attested)
                return SourceExchangeOutcome.Conflict;
            Text = request.ReplacementText;
            Writes++;
            if (ThrowAfterWrite) throw new InvalidOperationException("Synthetic failure after mutation");
            return SourceExchangeOutcome.Applied;
        }
    }
}
