using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Xml;
using System.Xml.Linq;

namespace TwinCatMcp.Engineering.Host
{
    internal sealed class PlcProjectAssociationException : Exception
    {
        internal string Status { get; private set; }
        internal string Code { get; private set; }
        internal PlcProjectAssociationException(string status, string code) : base(code) { Status = status; Code = code; }
    }

    internal sealed class PlcProjectAssociationResult
    {
        public string Status { get; set; }
        public string ErrorCode { get; set; }
        public string SolutionFile { get; set; }
        public string PlcProjectFile { get; set; }
        public string TwinCatProjectFile { get; set; }
        public int AssociationCount { get; set; }
        public int? OwningTwinCatPlcChildCount { get; set; }
        public string MappingDigest { get; set; }
        internal int? ConfiguredAdsPort { get; set; }
        public string ObservedAtUtc { get; set; }
        public string ObservationConsistency { get { return Status == "succeeded" ? "selectedMappingRechecked" : null; } }
        public string BuildScopeStatus { get { return "unknown"; } }
        public string Source { get { return "unknown"; } }
        public string CaptureKind { get { return "automationSnapshot"; } }
        public string EditorState { get { return "unknown"; } }
        public string DirtyState { get { return "unknown"; } }
    }

    internal interface IPlcProjectAssociationAccess
    {
        object Dte { get; }
        bool Supports(object instance, string interfaceName);
        object Get(object instance, string interfaceName, string member, params object[] indexes);
        object Call(object instance, string interfaceName, string member, params object[] args);
    }

    // Read-only association evidence. This component never reads source text,
    // invokes a build, changes host binding, or attests unsaved editor state.
    internal sealed class PlcProjectAssociationService
    {
        private const int MaxXml = 1048576;
        private readonly IPlcProjectAssociationAccess access;
        internal PlcProjectAssociationService(object injectedDte) : this(new ReflectedPlcProjectAssociationAccess(injectedDte)) { }
        internal PlcProjectAssociationService(object injectedDte, EngineeringInteropTypes types) : this(new ReflectedPlcProjectAssociationAccess(injectedDte, types)) { }
        internal PlcProjectAssociationService(IPlcProjectAssociationAccess access)
        { if (access == null) throw new ArgumentNullException("access"); this.access = access; }

        internal PlcProjectAssociationResult Resolve(string solutionFile, string projectFile, Action revalidateContext,
            Action<object, object, string, int?> observeSelectedPlc = null)
        {
            if (revalidateContext == null || !CanonicalFile(solutionFile, ".sln") || !CanonicalFile(projectFile, ".plcproj")) Refuse("invalid_association_target");
            try
            {
                var solution = Get(access.Dte, "EnvDTE.DTE", "Solution", revalidateContext);
                if (!SameFile(Text(Get(solution, "EnvDTE.Solution", "FullName", revalidateContext)), solutionFile)) Conflict("solution_changed");
                int budget = 512;
                var projects = new List<object>();
                CollectProjects(Get(solution, "EnvDTE.Solution", "Projects", revalidateContext), projects, ref budget, revalidateContext);
                int matches = 0;
                string matchedTwinCatFile = null;
                int? matchedOwnerPlcCount = null;
                object matchedProject = null;
                int matchedChildIndex = 0;
                string matchedXml = null;
                string matchedPath = null;
                int? matchedAdsPort = null;
                var projectPaths = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                int plcBudget = 512;
                foreach (var project in projects)
                {
                    var twinCatFile = Text(Get(project, "EnvDTE.Project", "FileName", revalidateContext));
                    if (!string.Equals(Path.GetExtension(twinCatFile), ".tsproj", StringComparison.OrdinalIgnoreCase)) continue;
                    if (!CanonicalFile(twinCatFile, ".tsproj")) Unsupported("unverified_twincat_project_path");
                    if (!projectPaths.Add(twinCatFile)) Conflict("ambiguous_twincat_project_identity");
                    var manager = Get(project, "EnvDTE.Project", "Object", revalidateContext);
                    Validate(revalidateContext);
                    if (!access.Supports(manager, "TCatSysManagerLib.ITcSysManager")) Unsupported("sysmanager_interface_unavailable");
                    var plcRoot = Call(manager, "TCatSysManagerLib.ITcSysManager", "LookupTreeItem", revalidateContext, "TIPC");
                    int count = Number(Get(plcRoot, "TCatSysManagerLib.ITcSmTreeItem", "ChildCount", revalidateContext));
                    if (count < 0 || count > 128) Refuse("plc_association_item_limit");
                    for (int i = 1; i <= count; i++)
                    {
                        if (--plcBudget < 0) Refuse("plc_association_item_limit");
                        var child = Get(plcRoot, "TCatSysManagerLib.ITcSmTreeItem", "Child", revalidateContext, i);
                        var xml = Text(Call(child, "TCatSysManagerLib.ITcSmTreeItem", "ProduceXml", revalidateContext, false));
                        var path = ProjectPath(xml);
                        if (!SameFile(path, projectFile)) continue;
                        matches++;
                        matchedTwinCatFile = twinCatFile;
                        matchedOwnerPlcCount = count;
                        matchedProject = project;
                        matchedChildIndex = i;
                        matchedXml = xml;
                        matchedPath = path;
                    }
                }
                if (matches == 1)
                {
                    try
                    {
                    // Reacquire the project from the injected solution and re-read its
                    // current TIPC tree, not a previously obtained child reference.
                    var recheckSolution = Get(access.Dte, "EnvDTE.DTE", "Solution", revalidateContext);
                    if (!SameFile(Text(Get(recheckSolution, "EnvDTE.Solution", "FullName", revalidateContext)), solutionFile)) Conflict("solution_changed");
                    var currentProjects = new List<object>();
                    int recheckBudget = 512;
                    CollectProjects(Get(recheckSolution, "EnvDTE.Solution", "Projects", revalidateContext), currentProjects, ref recheckBudget, revalidateContext);
                    var candidates = new List<object>();
                    foreach (var currentProject in currentProjects)
                    {
                        var currentFile = Text(Get(currentProject, "EnvDTE.Project", "FileName", revalidateContext));
                        if (SameFile(currentFile, matchedTwinCatFile))
                        {
                            if (!string.Equals(currentFile, matchedTwinCatFile, StringComparison.Ordinal)) Conflict("plc_association_changed");
                            candidates.Add(currentProject);
                        }
                    }
                    if (candidates.Count != 1) Conflict("plc_association_changed");
                    matchedProject = candidates[0];
                    var currentManager = Get(matchedProject, "EnvDTE.Project", "Object", revalidateContext);
                    Validate(revalidateContext);
                    if (!access.Supports(currentManager, "TCatSysManagerLib.ITcSysManager")) Conflict("plc_association_changed");
                    var currentRoot = Call(currentManager, "TCatSysManagerLib.ITcSysManager", "LookupTreeItem", revalidateContext, "TIPC");
                    if (Number(Get(currentRoot, "TCatSysManagerLib.ITcSmTreeItem", "ChildCount", revalidateContext)) != matchedOwnerPlcCount) Conflict("plc_association_changed");
                    var currentChild = Get(currentRoot, "TCatSysManagerLib.ITcSmTreeItem", "Child", revalidateContext, matchedChildIndex);
                    var currentXml = Text(Call(currentChild, "TCatSysManagerLib.ITcSmTreeItem", "ProduceXml", revalidateContext, false));
                    int? configuredAdsPort;
                    var currentPath = ProjectPath(currentXml, out configuredAdsPort);
                    if (!string.Equals(currentXml, matchedXml, StringComparison.Ordinal) || !string.Equals(currentPath, matchedPath, StringComparison.Ordinal)) Conflict("plc_association_changed");
                    matchedAdsPort = configuredAdsPort;
                    if (observeSelectedPlc != null)
                    {
                        Validate(revalidateContext);
                        observeSelectedPlc(currentManager, currentChild, matchedTwinCatFile, configuredAdsPort);
                        Validate(revalidateContext);
                        if (!string.Equals(Text(Call(currentChild, "TCatSysManagerLib.ITcSmTreeItem", "ProduceXml", revalidateContext, false)), currentXml, StringComparison.Ordinal)) Conflict("plc_association_changed");
                    }
                    }
                    catch (PlcProjectAssociationException error)
                    {
                        if (error.Status == "unsupported") Conflict("plc_association_changed");
                        throw;
                    }
                    catch { Conflict("plc_association_changed"); }
                }
                // Recheck the actual injected solution as well as the host epoch.
                var currentSolution = Get(access.Dte, "EnvDTE.DTE", "Solution", revalidateContext);
                if (!SameFile(Text(Get(currentSolution, "EnvDTE.Solution", "FullName", revalidateContext)), solutionFile)) Conflict("solution_changed");
                Validate(revalidateContext);
                return new PlcProjectAssociationResult {
                    Status = matches == 1 ? "succeeded" : matches == 0 ? "refused" : "conflict",
                    ErrorCode = matches == 1 ? null : matches == 0 ? "bound_plc_project_not_found" : "ambiguous_plc_project_mapping",
                    SolutionFile = solutionFile, PlcProjectFile = projectFile, TwinCatProjectFile = matches == 1 ? matchedTwinCatFile : null,
                    AssociationCount = matches,
                    // Direct TIPC children only. Project dependencies and actual
                    // BuildProject scope have not been enumerated or verified.
                    OwningTwinCatPlcChildCount = matches == 1 ? matchedOwnerPlcCount : null,
                    MappingDigest = matches == 1 ? Digest(matchedXml) : null,
                    ConfiguredAdsPort = matches == 1 ? matchedAdsPort : null,
                    ObservedAtUtc = matches == 1 ? DateTime.UtcNow.ToString("o", CultureInfo.InvariantCulture) : null
                };
            }
            catch (PlcProjectAssociationException) { throw; }
            catch { throw new PlcProjectAssociationException("unsupported", "plc_association_unavailable"); }
        }

        private void CollectProjects(object collection, List<object> projects, ref int budget, Action validate)
        {
            int count = Number(Get(collection, "EnvDTE.Projects", "Count", validate));
            if (count < 0 || count > 512) Refuse("solution_project_limit");
            for (int i = 1; i <= count; i++)
            {
                if (--budget < 0) Refuse("solution_project_limit");
                CollectProject(Call(collection, "EnvDTE.Projects", "Item", validate, i), projects, ref budget, 0, validate);
            }
        }

        private void CollectProject(object project, List<object> projects, ref int budget, int depth, Action validate)
        {
            if (depth > 8) Refuse("solution_tree_depth_limit");
            projects.Add(project);
            var file = Text(Get(project, "EnvDTE.Project", "FileName", validate));
            if (string.Equals(Path.GetExtension(file), ".tsproj", StringComparison.OrdinalIgnoreCase)) return;
            // Only recurse through genuine solution folders, not arbitrary project
            // item providers. Solution folder GUID is the EnvDTE project kind.
            var kind = Text(Get(project, "EnvDTE.Project", "Kind", validate));
            if (!string.Equals(kind, "{66A26720-8FB5-11D2-AA7E-00C04F688DDE}", StringComparison.OrdinalIgnoreCase)) return;
            var items = Get(project, "EnvDTE.Project", "ProjectItems", validate);
            if (items == null) return;
            int count = Number(Get(items, "EnvDTE.ProjectItems", "Count", validate));
            if (count < 0 || count > 512) Refuse("solution_project_limit");
            for (int i = 1; i <= count; i++)
            {
                if (--budget < 0) Refuse("solution_project_limit");
                var item = Call(items, "EnvDTE.ProjectItems", "Item", validate, i);
                var child = Get(item, "EnvDTE.ProjectItem", "SubProject", validate);
                if (child != null) CollectProject(child, projects, ref budget, depth + 1, validate);
            }
        }

        private object Get(object target, string type, string member, Action validate, params object[] indexes)
        { Validate(validate); return access.Get(target, type, member, indexes); }
        private object Call(object target, string type, string member, Action validate, params object[] args)
        { Validate(validate); return access.Call(target, type, member, args); }
        private static void Validate(Action validate) { try { validate(); } catch { Conflict("association_context_changed"); } }
        private static string Text(object value) { return value as string; }
        private static string Digest(string value)
        {
            using (var sha256 = SHA256.Create())
                return string.Concat(sha256.ComputeHash(Encoding.UTF8.GetBytes(value)).Select(b => b.ToString("x2", CultureInfo.InvariantCulture)));
        }
        private static int Number(object value) { return Convert.ToInt32(value, CultureInfo.InvariantCulture); }
        private static bool SameFile(string left, string right) { return string.Equals(left, right, StringComparison.OrdinalIgnoreCase); }
        private static bool CanonicalFile(string path, string extension)
        {
            try { return !string.IsNullOrEmpty(path) && path.Length <= 32767 && Path.IsPathRooted(path) && (path.StartsWith(@"\\", StringComparison.Ordinal) || (path.Length > 2 && path[1] == ':' && path[2] == '\\')) &&
                path.IndexOfAny(new[] { '\r', '\n', '\0', ';' }) < 0 && Path.GetFullPath(path) == path && string.Equals(Path.GetExtension(path), extension, StringComparison.OrdinalIgnoreCase); }
            catch { return false; }
        }
        private static string ProjectPath(string xml)
        { int? ignored; return ProjectPath(xml, out ignored); }
        private static string ProjectPath(string xml, out int? configuredAdsPort)
        {
            configuredAdsPort = null;
            if (xml == null || xml.Length > MaxXml) Refuse("project_mapping_xml_limit");
            XDocument document;
            using (var reader = XmlReader.Create(new StringReader(xml), new XmlReaderSettings { DtdProcessing = DtdProcessing.Prohibit, XmlResolver = null, MaxCharactersInDocument = MaxXml }))
                document = XDocument.Load(reader);
            var paths = document.Descendants().Where(e => e.Name.LocalName == "ProjectPath").ToArray();
            // TwinCAT 3.1 PLC project children use PlcProjectDef. Retain the
            // earlier PlcDef shape, but never choose between two definitions.
            var definitions = document.Root == null ? new XElement[0] : document.Root.Elements()
                .Where(e => e.Name.LocalName == "PlcProjectDef" || e.Name.LocalName == "PlcDef").ToArray();
            if (document.Root == null || document.Root.Name != "TreeItem" || paths.Length != 1 ||
                paths[0].Name != "ProjectPath" || paths[0].HasElements || paths[0].HasAttributes ||
                paths[0].Parent == null || (paths[0].Parent.Name != "PlcProjectDef" && paths[0].Parent.Name != "PlcDef") ||
                paths[0].Parent.Parent != document.Root || definitions.Length != 1 ||
                !CanonicalFile(paths[0].Value, ".plcproj")) Unsupported("unverified_plc_project_mapping");
            // Configuration evidence only, never proof of the active login's
            // endpoint. Ambiguous/malformed/legacy ports remain unknown.
            var ports = document.Descendants().Where(e => e.Name.LocalName == "AdsPort").ToArray();
            int port;
            if (paths[0].Parent.Name == "PlcProjectDef" && ports.Length == 1 &&
                ports[0].Name == "AdsPort" && ports[0].Parent == paths[0].Parent &&
                !ports[0].HasElements && !ports[0].HasAttributes &&
                int.TryParse(ports[0].Value, NumberStyles.None, CultureInfo.InvariantCulture, out port) &&
                port >= 851 && port <= 899 && ports[0].Value == port.ToString(CultureInfo.InvariantCulture)) configuredAdsPort = port;
            return paths[0].Value;
        }
        private static void Refuse(string code) { throw new PlcProjectAssociationException("refused", code); }
        private static void Conflict(string code) { throw new PlcProjectAssociationException("conflict", code); }
        private static void Unsupported(string code) { throw new PlcProjectAssociationException("unsupported", code); }
    }

    // One type policy is shared by association and build access. Authoritative
    // bindings are a trusted host input, not a request/model-selectable value.
    internal sealed class EngineeringInteropTypes
    {
        private static readonly string[] names = {
            "EnvDTE.DTE", "EnvDTE.Events", "EnvDTE._dispBuildEvents_Event", "EnvDTE.Solution",
            "EnvDTE.Projects", "EnvDTE.Project", "EnvDTE.ProjectItems", "EnvDTE.ProjectItem",
            "EnvDTE.Documents", "EnvDTE.Document", "EnvDTE.SolutionBuild", "EnvDTE.SolutionConfiguration",
            "EnvDTE.SolutionContexts", "EnvDTE.SolutionContext", "EnvDTE.BuildDependencies", "EnvDTE.BuildDependency",
            "EnvDTE.Windows", "EnvDTE.Window", "EnvDTE.OutputWindow", "EnvDTE.OutputWindowPanes",
            "EnvDTE.OutputWindowPane", "EnvDTE.TextDocument", "EnvDTE.TextPoint", "EnvDTE.EditPoint",
            "EnvDTE80.SolutionConfiguration2", "EnvDTE80.DTE2", "EnvDTE80.ToolWindows",
            "EnvDTE80.ErrorList", "EnvDTE80.ErrorItems", "EnvDTE80.ErrorItem", "TCatSysManagerLib.ITcSysManager", "TCatSysManagerLib.ITcSmTreeItem",
            "TCatSysManagerLib.ITcSysManager7", "TCatSysManagerLib.ITcConfigManager",
            "TCatSysManagerLib.ITcProjectRoot", "TCatSysManagerLib.ITcPlcDeclaration", "TCatSysManagerLib.ITcPlcImplementation"
        };
        private readonly Dictionary<string, Type> types = new Dictionary<string, Type>(StringComparer.Ordinal);
        private readonly Dictionary<string, string> errors = new Dictionary<string, string>(StringComparer.Ordinal);
        private readonly Dictionary<string, Assembly> families = new Dictionary<string, Assembly>(StringComparer.Ordinal);
        internal bool IsAuthoritative { get; private set; }
        internal EngineeringInteropTypes() { }
        internal EngineeringInteropTypes(Func<string, Type> getInteropType)
        {
            if (getInteropType == null) throw new ArgumentNullException("getInteropType");
            IsAuthoritative = true;
            // The callback must not acquire/load an assembly as a side effect.
            var loaded = AppDomain.CurrentDomain.GetAssemblies();
            foreach (var name in names) {
                try {
                    var type = getInteropType(name);
                    if (type == null) errors[name] = "missing";
                    else if (type.GetType() != typeof(object).GetType() || type.FullName != name || !type.IsInterface || !type.IsPublic ||
                        type.ContainsGenericParameters || type.IsGenericType || type.Assembly.ReflectionOnly || type.Assembly.IsDynamic ||
                        !loaded.Any(a => ReferenceEquals(a, type.Assembly))) errors[name] = "invalid";
                    else types.Add(name, type);
                } catch { errors[name] = "inspection_failed"; }
            }
            foreach (var prefix in new[] { "EnvDTE.", "EnvDTE80.", "TCatSysManagerLib." }) {
                // Optional Error List contracts must not affect build platform binding.
                var members = types.Keys.Where(n => n != "EnvDTE80.SolutionConfiguration2" && n.StartsWith(prefix, StringComparison.Ordinal)).ToArray();
                if (members.Length > 1 && members.Any(n => !ReferenceEquals(types[n].Assembly, types[members[0]].Assembly)))
                    foreach (var name in members) { types.Remove(name); errors[name] = "family_mismatch"; }
            }
            Type platform, configuration;
            try {
                if (types.TryGetValue("EnvDTE80.SolutionConfiguration2", out platform) &&
                    (!types.TryGetValue("EnvDTE.SolutionConfiguration", out configuration) ||
                    !platform.GetInterfaces().Any(t => ReferenceEquals(t, configuration)))) {
                    types.Remove("EnvDTE80.SolutionConfiguration2"); errors["EnvDTE80.SolutionConfiguration2"] = "inheritance_mismatch";
                }
            } catch { types.Remove("EnvDTE80.SolutionConfiguration2"); errors["EnvDTE80.SolutionConfiguration2"] = "inspection_failed"; }
        }
        internal Type Resolve(string name)
        {
            Type type;
            if (!names.Contains(name, StringComparer.Ordinal)) throw Failure("missing", name);
            if (IsAuthoritative) {
                string error;
                if (errors.TryGetValue(name, out error)) throw Failure(error, name);
                if (types.TryGetValue(name, out type)) return type;
                throw Failure("missing", name);
            }
            Type[] matches;
            try {
                matches = AppDomain.CurrentDomain.GetAssemblies().Where(a => {
                    var assembly = a.GetName().Name;
                    if (name.StartsWith("EnvDTE80.", StringComparison.Ordinal)) return assembly == "EnvDTE80" || assembly == "Microsoft.VisualStudio.Interop";
                    if (name == "TCatSysManagerLib.ITcSysManager7" || name == "TCatSysManagerLib.ITcConfigManager")
                        return assembly == "TCatSysManagerLib" || assembly == "Interop.TCatSysManagerLib";
                    return string.Equals(assembly, "EnvDTE", StringComparison.OrdinalIgnoreCase) || assembly == "Microsoft.VisualStudio.Interop" || assembly == "TCatSysManagerLib" || assembly == "Interop.TCatSysManagerLib";
                }).Select(a => a.GetType(name, false)).Where(t => t != null).Distinct().ToArray();
            }
            catch { throw Failure("inspection_failed", name); }
            if (matches.Length == 0) throw Failure("missing", name);
            if (matches.Length != 1) throw Failure("ambiguous", name);
            type = matches[0];
            if (name == "EnvDTE80.SolutionConfiguration2") {
                try { if (!type.GetInterfaces().Any(t => ReferenceEquals(t, Resolve("EnvDTE.SolutionConfiguration")))) throw Failure("inheritance_mismatch", name); }
                catch (PlcProjectAssociationException) { throw; }
                catch { throw Failure("inspection_failed", name); }
            }
            string family = name.StartsWith("EnvDTE.", StringComparison.Ordinal) ? "EnvDTE" : name.StartsWith("TCatSysManagerLib.", StringComparison.Ordinal) ? "TCat" : null;
            Assembly prior;
            if (family != null) {
                if (families.TryGetValue(family, out prior) && !ReferenceEquals(prior, type.Assembly)) throw Failure("family_mismatch", name);
                families[family] = type.Assembly;
            }
            return type;
        }
        private static PlcProjectAssociationException Failure(string reason, string name)
        {
            var identifier = names.Contains(name, StringComparer.Ordinal) ? name.ToLowerInvariant().Replace('.', '_') : "unknown_interface";
            return new PlcProjectAssociationException("unsupported", "association_interop_" + reason + "_" + identifier);
        }
    }

    // Invoke the selected interface metadata directly. Type.InvokeMember may
    // choose IDispatch on an RCW instead of the required interface accessor.
    // No instance-member discovery, coercion, optional-argument filling or retry.
    internal static class InteropMemberAccess
    {
        private const BindingFlags Members = BindingFlags.Public | BindingFlags.Instance | BindingFlags.DeclaredOnly;
        private static IEnumerable<Type> Contracts(Type contract)
        { return new[] { contract }.Concat(contract.GetInterfaces()); }
        private static bool Matches(ParameterInfo[] parameters, object[] arguments)
        {
            if (parameters.Length != arguments.Length) return false;
            for (int i = 0; i < parameters.Length; i++)
            {
                var type = parameters[i].ParameterType;
                if (type.IsByRef || type.IsPointer || type.ContainsGenericParameters) return false;
                if (arguments[i] == null)
                {
                    if (type.IsValueType && Nullable.GetUnderlyingType(type) == null) return false;
                }
                else if (!type.IsInstanceOfType(arguments[i])) return false;
            }
            return true;
        }
        internal static object Get(Type contract, object instance, string member, params object[] indexes)
        {
            var arguments = indexes ?? new object[0];
            var candidates = Contracts(contract).SelectMany(t => t.GetProperties(Members))
                .Where(p => p.Name == member && p.GetGetMethod() != null && Matches(p.GetIndexParameters(), arguments)).Distinct().ToArray();
            if (candidates.Length == 0) throw new MissingMemberException();
            if (candidates.Length != 1) throw new AmbiguousMatchException();
            return candidates[0].GetValue(instance, BindingFlags.Default, null, arguments, CultureInfo.InvariantCulture);
        }
        internal static void SetString(Type contract, object instance, string member, string value)
        {
            var candidates = Contracts(contract).SelectMany(t => t.GetProperties(Members))
                .Where(p => p.Name == member && p.PropertyType == typeof(string) && p.GetSetMethod() != null &&
                    p.GetIndexParameters().Length == 0).Distinct().ToArray();
            if (candidates.Length == 0) throw new MissingMemberException();
            if (candidates.Length != 1) throw new AmbiguousMatchException();
            candidates[0].SetValue(instance, value, BindingFlags.Default, null, null, CultureInfo.InvariantCulture);
        }
        internal static object Call(Type contract, object instance, string member, params object[] args)
        {
            var arguments = args ?? new object[0];
            var candidates = Contracts(contract).SelectMany(t => t.GetMethods(Members))
                .Where(m => m.Name == member && !m.IsSpecialName && !m.ContainsGenericParameters && Matches(m.GetParameters(), arguments)).Distinct().ToArray();
            if (candidates.Length == 0) throw new MissingMemberException();
            if (candidates.Length != 1) throw new AmbiguousMatchException();
            return candidates[0].Invoke(instance, BindingFlags.Default, null, arguments, CultureInfo.InvariantCulture);
        }
    }

    internal sealed class ReflectedPlcProjectAssociationAccess : IPlcProjectAssociationAccess
    {
        public object Dte { get; private set; }
        private readonly EngineeringInteropTypes types;
        internal ReflectedPlcProjectAssociationAccess(object dte) : this(dte, new EngineeringInteropTypes()) { }
        internal ReflectedPlcProjectAssociationAccess(object dte, EngineeringInteropTypes types)
        { if (dte == null || types == null) throw new ArgumentNullException(); Dte = dte; this.types = types; }
        private Type Resolve(string name) { return types.Resolve(name); }
        public bool Supports(object target, string name) { return target != null && Resolve(name).IsInstanceOfType(target); }
        public object Get(object target, string name, string member, params object[] indexes)
        {
            var allowed = new[] { "Solution", "FullName", "Projects", "FileName", "Kind", "ProjectItems", "Count", "SubProject", "Object", "Child", "ChildCount" };
            if (!allowed.Contains(member, StringComparer.Ordinal)) throw new PlcProjectAssociationException("unsupported", "association_member_unavailable");
            var type = Resolve(name);
            if (target == null || !type.IsInstanceOfType(target)) throw new PlcProjectAssociationException("unsupported", "association_interface_unavailable");
            return InteropMemberAccess.Get(type, target, member, indexes);
        }
        public object Call(object target, string name, string member, params object[] args)
        {
            if (!((name == "EnvDTE.Projects" || name == "EnvDTE.ProjectItems") && member == "Item") &&
                !(name == "TCatSysManagerLib.ITcSysManager" && member == "LookupTreeItem" && args.Length == 1 && args[0] is string && (string)args[0] == "TIPC") &&
                !(name == "TCatSysManagerLib.ITcSmTreeItem" && member == "ProduceXml" && args.Length == 1 && args[0] is bool && !(bool)args[0]))
                throw new PlcProjectAssociationException("unsupported", "association_method_unavailable");
            var type = Resolve(name);
            if (target == null || !type.IsInstanceOfType(target)) throw new PlcProjectAssociationException("unsupported", "association_interface_unavailable");
            return InteropMemberAccess.Call(type, target, member, args);
        }
    }
}
