using System;
using System.Collections.Generic;
using System.Security.Cryptography;
using System.Text;

namespace TwinCatMcp.Engineering.Host
{
    // XML editing uses an RDT buffer transaction. Automation Interface editing
    // uses a verified source setter and readback.
    internal interface ISourceEditor
    {
        bool HasVerifiedAtomicLiveBufferSemantics { get; }
        SourceSnapshot Read(string contextIdentity, string objectId, string section, bool isRollback = false);
        // Revalidate the binding and exact expected text before submission.
        SourceExchangeOutcome CompareExchange(SourceEditRequest request);
    }

    internal enum SourceExchangeOutcome { Applied, Conflict, UnsavedEditorChanges, MixedLanguageOwner, Unsupported, Unknown }

    internal sealed class MixedLanguageOwnerException : Exception
    {
        internal const string ErrorCode = "mixed_language_owner_unsupported";
    }

    internal sealed class SourceSnapshot
    {
        internal string ContextIdentity;
        internal string ObjectId;
        internal string Section;
        internal string Text;
        internal string BufferText;
        internal string ProjectRevision;
        internal string DirtyState, PhysicalFile;
        internal object BufferIdentity;
        internal Func<string, string> BuildReplacement;
        internal bool IsExistingStructuredTextObject;
        internal bool IsUnambiguousIdentity;
        internal bool IsVerifiedLiveBuffer;
        internal bool IsVerifiedAutomationSource { get; set; }
        internal string StateDigest { get; set; }
        internal bool ApplyBlockedByDirtyState { get; set; }
        internal bool IsOrdinaryPlcSource;
    }

    internal sealed class SourceEditRequest
    {
        internal string ContextIdentity;
        internal string ObjectId;
        internal string Section;
        internal string ExpectedText;
        internal string ReplacementText;
        internal string ExpectedBufferText;
        internal string ReplacementBufferText;
        internal string ProjectRevision;
        internal object BufferIdentity;
        internal Func<bool> AuthorizationCurrent;
        internal string ExpectedStateDigest;
        internal string VerifiedPostStateDigest { get; set; }
        internal bool IsRollback;
    }

    internal sealed class SourceApproval
    {
        internal string OperationId;
        internal string Operation;
        internal string ContextIdentity;
        internal string ObjectId;
        internal string Section;
        internal string BaselineDigest;
        internal string ProposedDigest;
        internal string PreviewId;
        internal string JournalId;
        internal string SectionBaselineDigest;
        internal string SectionProposedDigest;
        internal string ProjectRevision;
        internal string BeforeText, ProposedText;
    }

    internal sealed class SourceResult
    {
        internal string Status { get; private set; }
        internal string ErrorCode { get; private set; }
        internal Dictionary<string, object> Result { get; private set; }

        internal SourceResult(string status, string errorCode = null, Dictionary<string, object> result = null)
        { Status = status; ErrorCode = errorCode; Result = result; }
    }

    internal sealed class SourceUnsupportedEditor : ISourceEditor
    {
        public bool HasVerifiedAtomicLiveBufferSemantics { get { return false; } }
        public SourceSnapshot Read(string contextIdentity, string objectId, string section, bool isRollback = false) { return null; }
        public SourceExchangeOutcome CompareExchange(SourceEditRequest request) { return SourceExchangeOutcome.Unsupported; }
    }

    /// <summary>
    /// Session-scoped preview and undo journal. Keep this instance for the complete
    /// bound session; discard it when the host invalidates that session. Journal
    /// entries and replay records are never evicted to admit new mutations.
    /// </summary>
    internal sealed class SourcePolicy
    {
        internal const int MaxTextLength = 65536;
        internal const int MaxBufferLength = 2 * 1024 * 1024;
        internal const int MaxRetainedChars = 16 * 1024 * 1024;
        private const int MaxOperations = 128;
        private readonly RetentionBudget retention;
        private readonly object gate = new object();
        private readonly ISourceEditor editor;
        private readonly Func<string> currentContextIdentity;
        private readonly Func<SourceApproval, bool> consumeApproval;
        private readonly Func<string, bool> authorizationCurrent;
        private readonly string contextIdentity;
        private readonly bool automationInterface;
        private readonly Dictionary<string, SourcePreview> previews = new Dictionary<string, SourcePreview>(StringComparer.Ordinal);
        private readonly Dictionary<string, SourceJournal> journals = new Dictionary<string, SourceJournal>(StringComparer.Ordinal);
        private readonly Dictionary<string, SourceReplay> operations = new Dictionary<string, SourceReplay>(StringComparer.Ordinal);

        internal SourcePolicy(Func<string> currentContextIdentity, Func<SourceApproval, bool> consumeApproval)
            : this(new SourceUnsupportedEditor(), currentContextIdentity, consumeApproval) { }

        internal SourcePolicy(ISourceEditor editor, Func<string> currentContextIdentity, Func<SourceApproval, bool> consumeApproval,
            Func<string, bool> authorizationCurrent = null, bool automationInterface = false, RetentionBudget retention = null)
        {
            if (editor == null || currentContextIdentity == null || consumeApproval == null) throw new ArgumentNullException();
            this.editor = editor;
            this.automationInterface = automationInterface;
            this.retention = retention ?? new RetentionBudget();
            this.currentContextIdentity = currentContextIdentity;
            this.consumeApproval = consumeApproval;
            this.authorizationCurrent = authorizationCurrent;
            contextIdentity = currentContextIdentity();
            if (string.IsNullOrWhiteSpace(contextIdentity)) throw new ArgumentException("A frozen context identity is required.");
        }

        internal SourceResult Read(string objectId, string section)
        {
            lock (gate)
            {
                var check = CheckTarget(objectId, section);
                if (check != null) return check;
                SourceSnapshot snapshot;
                check = ReadVerified(objectId, section, out snapshot);
                if (check != null) return check;
                return new SourceResult("succeeded", result: WithSource(new Dictionary<string, object> {
                    { "objectId", objectId }, { "section", section }, { "text", snapshot.Text },
                    { "digest", Digest(snapshot.Text) }, { "truncated", false }
                    , { "dirtyState", snapshot.DirtyState ?? "unknown" }, { "bufferDigest", Digest(snapshot.BufferText) }, { "projectRevision", snapshot.ProjectRevision }
                }));
            }
        }

        internal SourceResult Preview(string previewOperationId, string objectId, string section, string proposedText, bool deferPublication = false)
        {
            lock (gate)
            {
                previewOperationId = CanonicalId(previewOperationId);
                if (!ValidText(proposedText)) return Refused("invalid_source_text");
                if (automationInterface) proposedText = NormalizeLf(proposedText);
                return Once(previewOperationId, Fingerprint("source.preview", objectId, section, proposedText), () => {
                    var check = CheckTarget(objectId, section);
                    if (check != null) return check;
                    SourceSnapshot snapshot;
                    check = ReadVerified(objectId, section, out snapshot);
                    if (check != null) return check;
                    string proposedBuffer;
                    try { proposedBuffer = snapshot.BuildReplacement(proposedText); }
                    catch { return Refused("source_replacement_unmappable"); }
                    if (!ValidBuffer(proposedBuffer)) return Refused("source_replacement_unmappable");
                    // Journals and policy replay results share these strings with the preview.
                    int imageChars = snapshot.Text.Length + proposedText.Length + snapshot.BufferText.Length + proposedBuffer.Length;
                    var preview = new SourcePreview { ObjectId = objectId, Section = section, PreviewId = previewOperationId,
                        Before = snapshot.Text, After = proposedText, BeforeBuffer = snapshot.BufferText, AfterBuffer = proposedBuffer,
                        ProjectRevision = snapshot.ProjectRevision, BufferIdentity = snapshot.BufferIdentity, StateDigest = snapshot.StateDigest,
                        PhysicalFile = snapshot.PhysicalFile, ImageChars = imageChars, Published = !deferPublication };
                    var result = new SourceResult("succeeded", result: WithSource(new Dictionary<string, object> {
                        { "previewOperationId", previewOperationId }, { "objectId", objectId }, { "section", section },
                        { "baselineDigest", Digest(preview.BeforeBuffer) }, { "proposedDigest", Digest(preview.AfterBuffer) },
                        { "sectionBaselineDigest", Digest(preview.Before) }, { "sectionProposedDigest", Digest(preview.After) },
                        { "beforeText", preview.Before }, { "proposedText", preview.After }, { "projectRevision", preview.ProjectRevision },
                        { "dirtyState", snapshot.DirtyState ?? "unknown" },
                        { "truncated", false }
                    }));
                    if (!retention.TryReserve(imageChars)) return Refused("source_session_memory_limit");
                    previews.Add(previewOperationId, preview);
                    return result;
                });
            }
        }

        internal void PublishPreview(string operationId)
        {
            lock (gate) previews[operationId].Published = true;
        }

        internal void DiscardPreview(string operationId)
        {
            lock (gate)
            {
                if (!previews.TryGetValue(operationId, out var preview) || preview.Published) return;
                previews.Remove(operationId);
                operations.Remove(operationId);
                retention.Release(preview.ImageChars);
            }
        }

        internal SourceResult GetJournal(string applyOperationId)
        {
            lock (gate) {
                if (!ContextMatches()) return Refused("stale_context");
                applyOperationId = CanonicalId(applyOperationId);
                SourceJournal journal;
                if (applyOperationId == null || !journals.TryGetValue(applyOperationId, out journal)) return Refused("journal_not_found");
                var p = journal.Preview;
                return new SourceResult("succeeded", result: WithSource(new Dictionary<string, object> {
                    { "journalOperationId", applyOperationId }, { "previewOperationId", p.PreviewId },
                    { "objectId", p.ObjectId }, { "section", p.Section }, { "outcome", journal.Outcome },
                    { "rollbackSubmitted", journal.RollbackSubmitted }, { "rollbackOutcome", journal.RollbackOutcome },
                    { "beforeText", p.Before }, { "proposedText", p.After }, { "projectRevision", p.ProjectRevision },
                    { "baselineDigest", Digest(p.BeforeBuffer) }, { "proposedDigest", Digest(p.AfterBuffer) }
                }, includeXml: false));
            }
        }

        internal SourceResult Apply(string operationId, string previewOperationId)
        {
            lock (gate)
            {
                operationId = CanonicalId(operationId);
                previewOperationId = CanonicalId(previewOperationId);
                return Once(operationId, Fingerprint("source.apply", previewOperationId), () => {
                    SourcePreview preview;
                    if (previewOperationId == null || !previews.TryGetValue(previewOperationId, out preview) || !preview.Published) return Refused("preview_not_found");
                    if (preview.Consumed) return Refused("preview_already_submitted");
                    var check = CheckTarget(preview.ObjectId, preview.Section);
                    if (check != null) return check;
                    return Mutate(operationId, "source.apply", preview, () => {
                        if (preview.Consumed) return false;
                        preview.Consumed = true;
                        // Keep pre/post images even when submission has an unknown outcome.
                        journals.Add(operationId, new SourceJournal { Preview = preview, Outcome = "unknown" });
                        return true;
                    }, () => {
                        preview.Consumed = false;
                        journals.Remove(operationId);
                    }, (outcome, postState) => {
                        journals[operationId].Outcome = outcome;
                        journals[operationId].PostStateDigest = postState;
                    });
                });
            }
        }

        internal SourceResult Rollback(string operationId, string applyOperationId)
        {
            lock (gate)
            {
                operationId = CanonicalId(operationId);
                applyOperationId = CanonicalId(applyOperationId);
                return Once(operationId, Fingerprint("source.rollback", applyOperationId), () => {
                    SourceJournal journal;
                    if (applyOperationId == null || !journals.TryGetValue(applyOperationId, out journal)) return Refused("journal_not_found");
                    if (journal.Outcome != "succeeded") return Refused("apply_outcome_unresolved");
                    if (journal.RollbackSubmitted) return Refused("rollback_already_submitted");
                    var forward = journal.Preview;
                    var check = CheckTarget(forward.ObjectId, forward.Section);
                    if (check != null) return check;
                    var reverse = new SourcePreview { ObjectId = forward.ObjectId, Section = forward.Section,
                        PreviewId = forward.PreviewId, JournalId = applyOperationId, Before = forward.After, After = forward.Before,
                        BeforeBuffer = forward.AfterBuffer, AfterBuffer = forward.BeforeBuffer, ProjectRevision = forward.ProjectRevision,
                        BufferIdentity = forward.BufferIdentity, StateDigest = journal.PostStateDigest, PhysicalFile = forward.PhysicalFile };
                    return Mutate(operationId, "source.rollback", reverse,
                        () => {
                            if (journal.RollbackSubmitted) return false;
                            journal.RollbackSubmitted = true;
                            return true;
                        }, () => journal.RollbackSubmitted = false, (outcome, _) => journal.RollbackOutcome = outcome);
                });
            }
        }

        internal SourceResult StageBatchEdit(string previewId, string baselineDigest, string proposedDigest, string projectRevision,
            out SourcePreview preview, out string dirtyState)
        {
            lock (gate)
            {
                dirtyState = null;
                if (!previews.TryGetValue(previewId, out preview) || !preview.Published) return Refused("preview_not_found");
                if (preview.Consumed) return Refused("preview_already_submitted");
                if (baselineDigest != Digest(preview.BeforeBuffer) || proposedDigest != Digest(preview.AfterBuffer) ||
                    projectRevision != preview.ProjectRevision) return Refused("invalid_source_arguments");
                var check = ReadVerified(preview.ObjectId, preview.Section, out var current);
                if (check != null) return check;
                dirtyState = current.DirtyState;
                return CheckBaseline(preview, current);
            }
        }

        // A successful predecessor attests either the full owner digest or the exact
        // replacement XML. The current edit still has to match its reviewed section.
        internal sealed class BatchPostImage
        {
            internal string StateDigest, BufferText;
        }

        internal SourceResult ApplyBatchEdit(string journalId, SourcePreview preview, BatchPostImage predecessor,
            Func<bool> authorized, out BatchPostImage postImage, out string dirtyState)
        {
            lock (gate)
            {
                postImage = null;
                dirtyState = null;
                if (preview.Consumed) return Refused("preview_already_submitted");
                var check = ReadVerified(preview.ObjectId, preview.Section, out var current);
                if (check != null) return check;
                dirtyState = current.DirtyState;
                check = CheckBaseline(preview, current, predecessor);
                if (check != null) return check;
                if (!authorized() || !ContextMatches()) return Refused("approval_expired");

                var effective = preview;
                int retained = 0;
                if (predecessor != null)
                {
                    string replacement;
                    try { replacement = current.BuildReplacement(preview.After); }
                    catch { return Refused("source_replacement_unmappable"); }
                    if (!ValidBuffer(replacement)) return Refused("source_replacement_unmappable");
                    // The preceding journal retains the XML pre-image. Automation
                    // uses the section strings already retained by the preview.
                    retained = automationInterface ? 0 : replacement.Length;
                    if (!retention.TryReserve(retained)) return Refused("source_session_memory_limit");
                    effective = new SourcePreview { ObjectId = preview.ObjectId, Section = preview.Section,
                        PreviewId = preview.PreviewId, Before = preview.Before, After = preview.After,
                        BeforeBuffer = automationInterface ? preview.BeforeBuffer : predecessor.BufferText,
                        AfterBuffer = automationInterface ? preview.AfterBuffer : replacement,
                        ProjectRevision = preview.ProjectRevision, BufferIdentity = preview.BufferIdentity,
                        StateDigest = current.StateDigest, PhysicalFile = preview.PhysicalFile };
                }

                string postStateDigest = null;
                try
                {
                    var result = Submit(journalId, effective, false, () => {
                        if (preview.Consumed || !authorized()) return false;
                        journals.Add(journalId, new SourceJournal { Preview = effective, Outcome = "unknown" });
                        preview.Consumed = true;
                        return true;
                    }, () => {
                        preview.Consumed = false;
                        journals.Remove(journalId);
                    }, (outcome, state) => {
                        journals[journalId].Outcome = outcome;
                        journals[journalId].PostStateDigest = postStateDigest = state;
                    }, () => authorized() && ContextMatches(), releaseUnsupported: true);
                    if (result.Status == "succeeded")
                        postImage = new BatchPostImage { StateDigest = postStateDigest, BufferText = effective.AfterBuffer };
                    return result;
                }
                finally
                {
                    if (retained != 0 && !journals.ContainsKey(journalId)) retention.Release(retained);
                }
            }
        }

        private SourceResult CheckBaseline(SourcePreview preview, SourceSnapshot current, BatchPostImage predecessor = null)
        {
            if (current.ApplyBlockedByDirtyState) return new SourceResult("conflict", "unsaved_editor_changes");
            var stateDigest = predecessor == null ? preview.StateDigest : predecessor.StateDigest;
            var bufferText = predecessor == null || automationInterface ? preview.BeforeBuffer : predecessor.BufferText;
            if (current.StateDigest != stateDigest || current.Text != preview.Before || current.BufferText != bufferText ||
                current.ProjectRevision != preview.ProjectRevision || !ReferenceEquals(current.BufferIdentity, preview.BufferIdentity) ||
                !string.Equals(current.PhysicalFile, preview.PhysicalFile, StringComparison.OrdinalIgnoreCase))
                return new SourceResult("conflict", "baseline_changed");
            return null;
        }

        private SourceResult Mutate(string operationId, string operation, SourcePreview preview, Func<bool> submitting,
            Action releaseSubmission, Action<string, string> completed)
        {
            SourceSnapshot current;
            bool isRollback = operation == "source.rollback";
            var check = ReadVerified(preview.ObjectId, preview.Section, out current, isRollback);
            if (check != null) return check;
            check = CheckBaseline(preview, current);
            if (check != null) return check;
            bool approved;
            try {
                approved = consumeApproval(new SourceApproval { OperationId = operationId, Operation = operation,
                    ContextIdentity = contextIdentity, ObjectId = preview.ObjectId, Section = preview.Section,
                    PreviewId = preview.PreviewId, JournalId = preview.JournalId,
                    ProjectRevision = preview.ProjectRevision,
                    BeforeText = preview.Before, ProposedText = preview.After,
                    BaselineDigest = Digest(preview.BeforeBuffer), ProposedDigest = Digest(preview.AfterBuffer),
                    SectionBaselineDigest = Digest(preview.Before), SectionProposedDigest = Digest(preview.After) });
            }
            catch { return Refused("approval_unavailable"); }
            if (!approved) return Refused("approval_required");
            if (authorizationCurrent != null && !authorizationCurrent(operationId)) return Refused("approval_expired");
            // Approval callbacks may pump messages or change the binding.
            if (!ContextMatches()) return Refused("stale_context");
            return Submit(operationId, preview, isRollback, submitting, releaseSubmission, completed,
                () => authorizationCurrent == null || authorizationCurrent(operationId));
        }

        private SourceResult Submit(string operationId, SourcePreview preview, bool isRollback, Func<bool> submitting,
            Action releaseSubmission, Action<string, string> completed, Func<bool> authorized, bool releaseUnsupported = false)
        {
            if (!editor.HasVerifiedAtomicLiveBufferSemantics) return new SourceResult("unsupported", "atomic_live_buffer_unverified");
            // A native approval dialog can reenter the UI dispatcher. Claim only
            // once after it returns, even when another operation used the preview.
            if (!submitting()) return Refused("source_already_submitted");
            var request = new SourceEditRequest { ContextIdentity = contextIdentity,
                ObjectId = preview.ObjectId, Section = preview.Section,
                ExpectedText = preview.Before, ReplacementText = preview.After,
                ExpectedBufferText = preview.BeforeBuffer, ReplacementBufferText = preview.AfterBuffer, ProjectRevision = preview.ProjectRevision,
                BufferIdentity = preview.BufferIdentity, ExpectedStateDigest = preview.StateDigest,
                IsRollback = isRollback,
                AuthorizationCurrent = authorized };
            SourceExchangeOutcome outcome;
            try { outcome = editor.CompareExchange(request); }
            catch { outcome = SourceExchangeOutcome.Unknown; }
            // These outcomes attest that the editor refused before any setter ran.
            if (outcome == SourceExchangeOutcome.Conflict || outcome == SourceExchangeOutcome.UnsavedEditorChanges ||
                outcome == SourceExchangeOutcome.MixedLanguageOwner || (releaseUnsupported && outcome == SourceExchangeOutcome.Unsupported))
                releaseSubmission();
            if (releaseUnsupported && outcome == SourceExchangeOutcome.Unsupported)
                return new SourceResult("unsupported", "source_exchange_unsupported");
            if (outcome == SourceExchangeOutcome.UnsavedEditorChanges)
                return new SourceResult("conflict", "unsaved_editor_changes");
            if (outcome == SourceExchangeOutcome.MixedLanguageOwner)
                return new SourceResult("unsupported", MixedLanguageOwnerException.ErrorCode);
            var status = outcome == SourceExchangeOutcome.Applied ? "succeeded" :
                outcome == SourceExchangeOutcome.Conflict ? "conflict" :
                outcome == SourceExchangeOutcome.Unsupported ? "unsupported" : "unknown";
            if (outcome != SourceExchangeOutcome.Conflict) completed(status, request.VerifiedPostStateDigest);
            var error = status == "succeeded" ? null : "source_exchange_" + status;
            var result = new Dictionary<string, object> {
                { "baselineDigest", Digest(preview.BeforeBuffer) }, { "proposedDigest", Digest(preview.AfterBuffer) },
                { "sectionBaselineDigest", Digest(preview.Before) }, { "sectionProposedDigest", Digest(preview.After) }
            };
            if (outcome != SourceExchangeOutcome.Conflict || preview.JournalId != null)
                result.Add("journalOperationId", preview.JournalId ?? operationId);
            return new SourceResult(status, error, WithSource(result, xmlSource: status == "succeeded" ? "liveBuffer" : "unknown"));
        }

        private Dictionary<string, object> WithSource(Dictionary<string, object> result, bool includeXml = true, string xmlSource = "liveBuffer")
        {
            if (automationInterface) AutomationMetadata(result);
            else if (includeXml) result.Add("source", xmlSource);
            return result;
        }

        internal static void AutomationMetadata(Dictionary<string, object> result, string persistence = "mayPersistToDisk")
        {
            result.Add("source", "automationInterface");
            result.Add("sourceMode", "automationInterface");
            result.Add("persistence", persistence);
            result.Add("applySupported", true);
        }

        internal static string NormalizeLf(string text) { return text == null ? null : text.Replace("\r\n", "\n").Replace('\r', '\n'); }

        private SourceResult CheckTarget(string objectId, string section)
        {
            if (!ContextMatches()) return Refused("stale_context");
            if (string.IsNullOrWhiteSpace(objectId) || objectId.Length > 1024 ||
                (section != "declaration" && section != "implementation")) return Refused("invalid_source_target");
            if (!editor.HasVerifiedAtomicLiveBufferSemantics) return new SourceResult("unsupported", "atomic_live_buffer_unverified");
            return null;
        }

        private SourceResult ReadVerified(string objectId, string section, out SourceSnapshot snapshot, bool isRollback = false)
        {
            snapshot = null;
            if (!ContextMatches()) return Refused("stale_context");
            try { snapshot = editor.Read(contextIdentity, objectId, section, isRollback); }
            catch (MixedLanguageOwnerException) { return new SourceResult("unsupported", MixedLanguageOwnerException.ErrorCode); }
            catch { return Refused("source_observation_failed"); }
            if (!ContextMatches()) return Refused("stale_context");
            if (snapshot == null || !(automationInterface ? snapshot.IsVerifiedAutomationSource : snapshot.IsVerifiedLiveBuffer) || !snapshot.IsExistingStructuredTextObject ||
                !snapshot.IsUnambiguousIdentity || !snapshot.IsOrdinaryPlcSource ||
                !string.Equals(snapshot.ContextIdentity, contextIdentity, StringComparison.Ordinal) ||
                !string.Equals(snapshot.ObjectId, objectId, StringComparison.Ordinal) ||
                !string.Equals(snapshot.Section, section, StringComparison.Ordinal) || !ValidText(snapshot.Text) ||
                !ValidBuffer(snapshot.BufferText) || string.IsNullOrEmpty(snapshot.ProjectRevision) || snapshot.BufferIdentity == null || snapshot.BuildReplacement == null)
                return Refused("source_identity_or_buffer_unverified");
            return null;
        }

        private SourceResult Once(string operationId, string fingerprint, Func<SourceResult> action)
        {
            Guid parsed;
            if (!Guid.TryParseExact(operationId, "D", out parsed) || parsed == Guid.Empty) return Refused("invalid_operation_id");
            // UUID spelling cannot create a second identity.
            operationId = parsed.ToString("D");
            if (!ContextMatches()) return Refused("stale_context");
            SourceReplay replay;
            if (operations.TryGetValue(operationId, out replay))
                return replay.Fingerprint == fingerprint ? replay.Result : Refused("operation_id_reused");
            if (operations.Count >= MaxOperations) return Refused("source_session_capacity");
            replay = new SourceReplay { Fingerprint = fingerprint, Result = new SourceResult("unknown", "operation_in_progress") };
            operations.Add(operationId, replay);
            try { replay.Result = action(); }
            catch { replay.Result = new SourceResult("unknown", "source_outcome_unknown"); }
            return replay.Result;
        }

        private bool ContextMatches()
        {
            try { return string.Equals(contextIdentity, currentContextIdentity(), StringComparison.Ordinal); }
            catch { return false; }
        }

        internal static bool ValidText(string text)
        {
            if (text == null || text.Length > MaxTextLength || text.IndexOf('\0') >= 0) return false;
            try { new UTF8Encoding(false, true).GetByteCount(text); return true; }
            catch (EncoderFallbackException) { return false; }
        }

        private static bool ValidBuffer(string text)
        {
            if (text == null || text.Length > MaxBufferLength || text.IndexOf('\0') >= 0) return false;
            try { new UTF8Encoding(false, true).GetByteCount(text); return true; }
            catch (EncoderFallbackException) { return false; }
        }

        private static SourceResult Refused(string code) { return new SourceResult("refused", code); }
        private static string CanonicalId(string value)
        {
            Guid id;
            return Guid.TryParseExact(value, "D", out id) && id != Guid.Empty ? id.ToString("D") : null;
        }
        internal static string Digest(string text)
        {
            using (var sha = SHA256.Create())
                return BitConverter.ToString(sha.ComputeHash(new UTF8Encoding(false, true).GetBytes(text))).Replace("-", "").ToLowerInvariant();
        }

        internal static string Fingerprint(params string[] parts)
        {
            var value = new StringBuilder();
            foreach (var part in parts) value.Append(part == null ? "-1:" : part.Length + ":" + part);
            return Digest(value.ToString());
        }

        internal sealed class RetentionBudget
        {
            private readonly object gate = new object();
            private int retainedChars;

            internal bool TryReserve(int chars)
            {
                lock (gate)
                {
                    if (chars > MaxRetainedChars - retainedChars) return false;
                    retainedChars += chars;
                    return true;
                }
            }

            internal void Release(int chars)
            {
                lock (gate) retainedChars -= chars;
            }

            // Short receipts are bounded by the provider's replay slot limit.
            // An already approved operation must always be able to record its outcome.
            internal void RetainReceipt(int chars)
            {
                lock (gate) retainedChars += chars;
            }
        }

        internal sealed class SourcePreview
        {
            internal string ObjectId, Section, Before, After, BeforeBuffer, AfterBuffer, PreviewId, JournalId, ProjectRevision, StateDigest;
            internal string PhysicalFile;
            internal object BufferIdentity;
            internal int ImageChars;
            internal bool Published, Consumed;
        }
        private sealed class SourceJournal
        {
            internal SourcePreview Preview;
            internal string Outcome, RollbackOutcome, PostStateDigest;
            internal bool RollbackSubmitted;
        }
        private sealed class SourceReplay
        {
            internal string Fingerprint;
            internal SourceResult Result;
        }
    }
}
