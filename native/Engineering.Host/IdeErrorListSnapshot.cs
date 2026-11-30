using System;
using System.Collections.Generic;

namespace TwinCatMcp.Engineering.Host
{
    internal static class IdeErrorListSnapshot
    {
        internal static object Read(object dte, EngineeringInteropTypes types, string severityFilter, int limit)
        {
            const int inspectionLimit = 500;
            var windows = InteropMemberAccess.Get(types.Resolve("EnvDTE80.DTE2"), dte, "ToolWindows");
            var list = InteropMemberAccess.Get(types.Resolve("EnvDTE80.ToolWindows"), windows, "ErrorList");
            var collection = InteropMemberAccess.Get(types.Resolve("EnvDTE80.ErrorList"), list, "ErrorItems");
            var itemsType = types.Resolve("EnvDTE80.ErrorItems");
            var count = (int)InteropMemberAccess.Get(itemsType, collection, "Count");
            if (count < 0) throw new InvalidOperationException();
            var itemType = types.Resolve("EnvDTE80.ErrorItem");
            var items = new List<object>();
            var totalObserved = 0;
            var index = 1;
            for (; index <= Math.Min(count, inspectionLimit); index++)
            {
                var item = InteropMemberAccess.Call(itemsType, collection, "Item", index);
                string severity;
                switch (InteropMemberAccess.Get(itemType, item, "ErrorLevel")?.ToString())
                {
                    case "vsBuildErrorLevelHigh": severity = "error"; break;
                    case "vsBuildErrorLevelMedium": severity = "warning"; break;
                    case "vsBuildErrorLevelLow": severity = "message"; break;
                    default: continue;
                }
                if (severityFilter != "all" && severityFilter != severity) continue;
                totalObserved++;
                if (totalObserved > limit) break;
                items.Add(new {
                    severity,
                    description = BoundedText(itemType, item, "Description", 512),
                    fileName = BoundedText(itemType, item, "FileName", 512),
                    line = (int)InteropMemberAccess.Get(itemType, item, "Line"),
                    column = (int)InteropMemberAccess.Get(itemType, item, "Column"),
                    project = BoundedText(itemType, item, "Project", 256)
                });
            }
            return new { items, totalObserved, truncated = totalObserved > limit || index <= count, severityFilter };
        }

        private static string BoundedText(Type contract, object item, string member, int maximum)
        {
            var value = (string)InteropMemberAccess.Get(contract, item, member);
            if (value == null || value.Length <= maximum) return value;
            return value.Substring(0, char.IsSurrogatePair(value, maximum - 1) ? maximum - 1 : maximum);
        }
    }
}
