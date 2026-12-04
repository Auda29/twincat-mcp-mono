using System;
using System.Collections.Generic;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;

namespace TwinCatMcp.Engineering.Host
{
    internal sealed partial class EngineeringProvider
    {
        private readonly HashSet<Guid> batchJournalIds = new HashSet<Guid>();
        private static readonly Regex BatchDigest = new Regex(@"\A[0-9a-f]{64}\z", RegexOptions.CultureInvariant);

        private sealed class BatchItem
        {
            internal int Index;
            internal int? ParentBatchIndex;
            internal bool Automation, CaptureCreatedOwner;
            internal string Baseline, Proposed, DirtyState;
            internal SourcePolicy Policy;
            internal SourcePolicy.SourcePreview Preview;
            internal AutomationSourceCreation Creation;
            internal AutomationStSourceEditor.CreationEvidence CreationBaseline;
            internal string Op => Creation == null ? "edit" : "create";
            internal string Source => Automation ? "automationInterface" : "liveBuffer";
            internal string Persistence => Creation != null ? "fileWrittenProjectPendingSave" : Automation ? "mayPersistToDisk" : "bufferOnly";
        }

        private SourceResult ApplySourceBatch(Dictionary<string, object> args, string requestJson,
            Dictionary<string, object> expected, HostContext current, Guid session, Guid operation, JavaScriptSerializer json)
        {
            if (args.Count != 2 || !args.TryGetValue("operations", out var raw) || !(raw is object[] operations) ||
                operations.Length < 1 || operations.Length > 20 || !args.TryGetValue("approvalExpiresUtc", out var expires))
                return new SourceResult("refused", "invalid_source_arguments");

            var expiry = ParseExpiry(expires as string);
            var context = ContextKey();
            bool Authorized() => AuthorizationCurrent(expected, session, expiry) && context != null && ContextKey() == context;
            var items = new List<BatchItem>(operations.Length);
            var previewIds = new HashSet<Guid>();
            var editTargets = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            var editFiles = new Dictionary<string, bool>(StringComparer.OrdinalIgnoreCase);
            var creations = new Dictionary<string, BatchItem>(StringComparer.OrdinalIgnoreCase);
            var newFiles = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

            foreach (var rawItem in operations)
            {
                if (!(rawItem is Dictionary<string, object> spec) || !spec.TryGetValue("op", out var op))
                    return new SourceResult("refused", "invalid_source_arguments");
                var item = new BatchItem { Index = items.Count };
                switch (op as string)
                {
                    case "edit":
                        var error = StageBatchEdit(spec, item, previewIds);
                        if (error != null) return error;
                        var file = item.Preview.PhysicalFile;
                        if (!editTargets.Add(item.Preview.ObjectId + "|" + item.Preview.Section))
                            return new SourceResult("refused", "duplicate_batch_target");
                        if (editFiles.TryGetValue(file, out var automation) && automation != item.Automation)
                            return new SourceResult("refused", "conflicting_batch_targets");
                        editFiles[file] = item.Automation;
                        break;

                    case "create":
                        if (automationEditor == null) return new SourceResult("unsupported", "automation_source_unavailable");
                        item.Automation = true;
                        item.Creation = AutomationSourceCreation.ParseBatch(spec);
                        if (item.Creation == null) return new SourceResult("refused", "invalid_source_create_arguments");
                        var creation = item.Creation;
                        if (creations.ContainsKey(creation.TargetPath))
                            return new SourceResult("refused", "duplicate_batch_target");
                        if (creation.IsMember && creations.TryGetValue(creation.ParentPath, out var pending))
                        {
                            if ((pending.Creation.Kind != "fb" && pending.Creation.Kind != "prg") ||
                                pending.Creation.TargetPath != creation.ParentPath)
                                return new SourceResult("refused", "invalid_creation_parent_kind");
                            item.ParentBatchIndex = pending.Index;
                        }
                        else
                        {
                            var preflight = automationEditor.StageCreation(creation, out item.CreationBaseline);
                            if (preflight != null) return preflight;
                            if (!creation.IsMember && !newFiles.Add(item.CreationBaseline.Destination))
                                return new SourceResult("refused", "duplicate_batch_target");
                            item.Baseline = item.CreationBaseline.ParentDigest;
                        }
                        creations.Add(creation.TargetPath, item);
                        break;

                    default:
                        return new SourceResult("refused", "invalid_source_arguments");
                }
                items.Add(item);
            }

            foreach (var item in creations.Values)
            {
                if (item.CreationBaseline != null && editFiles.ContainsKey(item.CreationBaseline.Destination))
                    return new SourceResult("refused", "conflicting_batch_targets");
                // Only retain a post-image when a later member creation needs it.
                var owner = item.Creation.IsMember ? item.Creation.ParentPath : item.Creation.TargetPath;
                item.CaptureCreatedOwner = items.Skip(item.Index + 1)
                    .Any(next => next.Creation?.IsMember == true && next.Creation.ParentPath == owner);
            }

            string payload;
            try { payload = json.Serialize(items.Select(BatchReviewItem).ToArray()); }
            catch (InvalidOperationException) { return new SourceResult("refused", "source_batch_review_too_large"); }
            if (Encoding.UTF8.GetByteCount(payload) > MaxResponseBytes)
                return new SourceResult("refused", "source_batch_review_too_large");
            var baseline = json.Serialize(items.Select(item => new {
                index = item.Index, op = item.Op, target = item.Creation?.TargetPath ?? item.Preview.ObjectId,
                baselineDigest = item.Baseline, parentBatchIndex = item.ParentBatchIndex
            }).ToArray());

            if (!Authorized()) return new SourceResult("refused", "approval_expired");
            bool granted;
            try
            {
                granted = approval(new ApprovalRequest(session, operation, "source.applyBatch", current, current.ProjectFile,
                    "batch", null, null, expiry, Hash(requestJson), Hash(baseline), Hash(payload), requestJson, "", payload, null, null));
            }
            catch { return new SourceResult("refused", "approval_unavailable"); }
            if (!granted) return new SourceResult("refused", "approval_required");
            if (!Authorized()) return new SourceResult("refused", "approval_expired");
            return ExecuteSourceBatch(operation, items, Authorized);
        }

        private SourceResult StageBatchEdit(Dictionary<string, object> spec, BatchItem item, HashSet<Guid> previewIds)
        {
            var revision = ReadBatchDigest(spec, "projectRevision");
            if (spec.Count != 5 || !spec.TryGetValue("previewId", out var id) ||
                !Guid.TryParseExact(id as string, "D", out var previewId) || previewId == Guid.Empty ||
                (item.Baseline = ReadBatchDigest(spec, "baselineDigest")) == null ||
                (item.Proposed = ReadBatchDigest(spec, "proposedDigest")) == null || revision == null)
                return new SourceResult("refused", "invalid_source_arguments");
            if (customReadPreviews.Contains(previewId)) return new SourceResult("unsupported", "custom_editor_atomic_transaction_unverified");
            if (!previewIds.Add(previewId)) return new SourceResult("refused", "duplicate_batch_preview");
            item.Automation = automationPreviews.Contains(previewId);
            item.Policy = item.Automation ? automationSources : sources;
            var error = item.Policy.StageBatchEdit(previewId.ToString("D"), item.Baseline, item.Proposed, revision,
                out item.Preview, out item.DirtyState);
            if (error == null && string.IsNullOrEmpty(item.Preview.PhysicalFile))
                return new SourceResult("refused", "source_identity_or_buffer_unverified");
            return error;
        }

        private static string ReadBatchDigest(Dictionary<string, object> args, string name)
        {
            return args.TryGetValue(name, out var value) && value is string digest && BatchDigest.IsMatch(digest) ? digest : null;
        }

        private static object BatchReviewItem(BatchItem item)
        {
            var p = item.Preview;
            var c = item.Creation;
            if (c == null)
                return new { index = item.Index, op = "edit", previewId = p.PreviewId, objectId = p.ObjectId, section = p.Section,
                    source = item.Source, baselineDigest = item.Baseline, proposedDigest = item.Proposed, projectRevision = p.ProjectRevision,
                    beforeText = p.Before, proposedText = p.After };
            return new { index = item.Index, op = "create", targetPath = c.TargetPath, parentPath = c.ParentPath, name = c.Name,
                kind = c.Kind, returnType = c.ReturnType, access = c.Access, createGet = c.CreateGet, createSet = c.CreateSet,
                declarationText = c.Declaration, implementationText = c.Implementation,
                baselineDigest = item.Baseline, parentBatchIndex = item.ParentBatchIndex };
        }

        private SourceResult ExecuteSourceBatch(Guid operation, List<BatchItem> items, Func<bool> authorized)
        {
            var fileImages = new Dictionary<string, SourcePolicy.BatchPostImage>(StringComparer.OrdinalIgnoreCase);
            var createdOwners = new Dictionary<string, AutomationStSourceEditor.CreationEvidence>(StringComparer.OrdinalIgnoreCase);
            var results = new List<Dictionary<string, object>>(items.Count);
            SourceResult failure = null;
            int? failedIndex = null;
            int applied = 0;
            foreach (var item in items)
            {
                Guid? journal = null;
                SourceResult result;
                if (failure != null) result = new SourceResult("skipped", "prior_batch_operation_failed");
                else
                {
                    try
                    {
                        if (!authorized()) result = new SourceResult("refused", "approval_expired");
                        else if (item.Creation != null)
                        {
                            var creation = item.Creation;
                            var baseline = item.CreationBaseline;
                            if (creation.IsMember && createdOwners.TryGetValue(creation.ParentPath, out var priorOwner))
                                baseline = priorOwner;
                            result = automationEditor.CreateBatchItem(creation, baseline, authorized, item.CaptureCreatedOwner, out var owner);
                            if (creation.IsMember) item.DirtyState = SourceResultField(result, "dirtyState") ?? "unknown";
                            // A null post-image supersedes earlier evidence for this owner.
                            if (item.CaptureCreatedOwner && result.Status == "succeeded")
                                createdOwners[creation.IsMember ? creation.ParentPath : creation.TargetPath] = owner;
                        }
                        else
                        {
                            var file = item.Preview.PhysicalFile;
                            fileImages.TryGetValue(file, out var predecessor);
                            Guid id;
                            do { id = Guid.NewGuid(); } while (requests.ContainsKey(id) || !batchJournalIds.Add(id));
                            journal = id;
                            if (item.Automation) automationJournals.Add(id);
                            result = item.Policy.ApplyBatchEdit(id.ToString("D"), item.Preview, predecessor, authorized,
                                out var image, out var dirtyState);
                            item.DirtyState = dirtyState ?? item.DirtyState;
                            if (image != null) fileImages[file] = image;
                            if (SourceResultField(result, "journalOperationId") == null)
                            {
                                automationJournals.Remove(id);
                                batchJournalIds.Remove(id);
                                journal = null;
                            }
                        }
                    }
                    catch { result = new SourceResult("unknown", "source_batch_item_outcome_unknown"); }

                    if (result.Status == "succeeded") applied++;
                    else
                    {
                        failure = result;
                        failedIndex = item.Index;
                    }
                }
                results.Add(BatchReceipt(item, result, journal));
            }

            return new SourceResult(failure?.Status ?? "succeeded", failure?.ErrorCode, new Dictionary<string, object> {
                { "batchOperationId", operation.ToString("D") }, { "totalCount", items.Count }, { "appliedCount", applied },
                { "failedIndex", failedIndex }, { "source", CommonBatchValue(items.Select(item => item.Source), "mixed") },
                { "dirtyState", CommonBatchValue(items.Where(item => item.DirtyState != null).Select(item => item.DirtyState), "unknown") },
                { "persistence", CommonBatchValue(results.Select(row => row["persistence"] as string).Where(value => value != null), "mixed") },
                { "results", results }
            });
        }

        private static string CommonBatchValue(IEnumerable<string> values, string mixed)
        {
            var distinct = values.Distinct().Take(2).ToArray();
            return distinct.Length == 1 ? distinct[0] : distinct.Length == 0 ? "unknown" : mixed;
        }

        private static Dictionary<string, object> BatchReceipt(BatchItem item, SourceResult result, Guid? journal)
        {
            string persistence = null;
            if (result.Status == "succeeded") persistence = item.Persistence;
            if (result.Status == "unknown") persistence = item.Creation != null ? "mayPersistToDisk" : item.Persistence;
            var row = new Dictionary<string, object> {
                { "index", item.Index }, { "op", item.Op }, { "status", result.Status }, { "error", result.ErrorCode },
                { "objectId", item.Preview?.ObjectId ?? SourceResultField(result, "objectId") },
                { "source", item.Source }, { "persistence", persistence }
            };
            if (item.Creation != null)
            {
                row.Add("targetPath", item.Creation.TargetPath);
                row.Add("kind", item.Creation.Kind);
                row.Add("physicalFile", SourceResultField(result, "physicalFile"));
                if (item.Creation.IsMember) row.Add("dirtyState", item.DirtyState ?? "unknown");
            }
            else
            {
                row.Add("previewId", item.Preview.PreviewId);
                row.Add("section", item.Preview.Section);
                row.Add("journalOperationId", journal?.ToString("D"));
                row.Add("baselineDigest", SourceResultField(result, "baselineDigest") ?? item.Baseline);
                row.Add("proposedDigest", SourceResultField(result, "proposedDigest") ?? item.Proposed);
            }
            return row;
        }
    }
}
