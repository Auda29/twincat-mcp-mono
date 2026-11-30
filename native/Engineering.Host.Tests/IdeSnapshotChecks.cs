using System;
using System.Collections.Generic;
using System.Threading;
using System.Web.Script.Serialization;
using TwinCatMcp.Engineering.Host;

internal static class IdeSnapshotChecks
{
    private sealed class InlineContext : SynchronizationContext
    {
        public override void Post(SendOrPostCallback callback, object state) { callback(state); }
    }

    internal static void Run()
    {
        var bound = new HostContext(Guid.NewGuid(), 42, DateTime.UtcNow, @"C:\fixture\test.sln", @"C:\fixture\test.plcproj", "fixture");
        var json = new JavaScriptSerializer();
        int approvals = 0;
        using (var provider = EngineeringProviderFactory.CreateWithInteropTypes(new object(), _ => false, () => bound,
            _ => { approvals++; return false; }, new InlineContext(), null, _ => throw new Exception("Unexpected navigation"), null, _ => null))
        {
            void Check(string operation, object args, string status, string error, string epoch = "fixture")
            {
                var request = json.Serialize(new { protocolVersion = 1, sessionId = bound.SessionId, operationId = Guid.NewGuid(),
                    operation, expected = new { idePid = bound.IdePid, ideStartedUtc = bound.IdeStartedUtc.ToString("o"),
                        solutionFile = bound.SolutionFile, projectFile = bound.ProjectFile, contextEpoch = epoch }, arguments = args });
                var response = (Dictionary<string, object>)json.DeserializeObject(
                    provider.DispatchAsync(request, CancellationToken.None).GetAwaiter().GetResult());
                var provenance = (Dictionary<string, object>)response["provenance"];
                if ((string)response["status"] != status || (string)response["error"] != error || provenance.ContainsKey("buildOperationId") ||
                    response.ContainsKey("output") || response.ContainsKey("diagnostics") || response.ContainsKey("result"))
                    throw new Exception("Unexpected IDE snapshot response: " + json.Serialize(response));
            }

            Check("ide.diagnostics.read", new { }, "unsupported", "ide_error_list_unavailable");
            Check("ide.output.read", new { }, "unsupported", "ide_output_unavailable");
            foreach (var args in new object[] { null, new { Severity = "error" }, new { severity = "fatal" }, new { severity = 1 },
                new { limit = 1.5 }, new { limit = 0 }, new { limit = 101 }, new { limit = "50" }, new { targetOperationId = bound.SessionId } })
                Check("ide.diagnostics.read", args, "refused", "invalid_ide_snapshot_arguments");
            Check("ide.output.read", new { channel = "build" }, "refused", "invalid_ide_snapshot_arguments");
            Check("ide.output.read", new { }, "conflict", "context_changed", "changed");
            for (var i = 0; i < 130; i++)
                Check("ide.diagnostics.read", new { limit = 100 }, "unsupported", "ide_error_list_unavailable");
            Check("ide.output.read", new { }, "unsupported", "ide_output_unavailable");
        }
        if (approvals != 0) throw new Exception("IDE snapshots must not invoke approval");
        Console.WriteLine("IDE snapshot argument, context and unsupported checks passed");
    }
}
