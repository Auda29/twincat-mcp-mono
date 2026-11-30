using System;
namespace EnvDTE {
 public interface DTE : _DTE { }
 public interface _DTE { Events Events {get;} Solution Solution {get;} Documents Documents {get;} Windows Windows {get;} }
 public interface Events { object BuildEvents {get;} }
 public interface _dispBuildEvents_Event { event Action<string,string> OnBuildBegin; event Action<string,string,string> OnBuildProjConfigBegin; event Action<string,string,string,string,bool> OnBuildProjConfigDone; event Action<string,string> OnBuildDone; }
 public interface Solution : _Solution { }
 public interface _Solution { string FullName {get;} bool Saved {get;} Projects Projects {get;} SolutionBuild SolutionBuild {get;} }
 public interface Projects { int Count {get;} object Item(object index); }
 public interface Project { string FileName {get;} string Kind {get;} object Object {get;} object ProjectItems {get;} bool Saved {get;} string UniqueName {get;} string FullName {get;} }
 public interface ProjectItems { int Count {get;} object Item(object index); }
 public interface ProjectItem { object SubProject {get;} }
 public interface Documents { int Count {get;} object Item(object index); }
 public interface Document { bool Saved {get;} string FullName {get;} }
 public interface SolutionBuild { string BuildState {get;} int LastBuildInfo {get;} object ActiveConfiguration {get;} object BuildDependencies {get;} void BuildProject(string configuration, string project, bool wait); }
 public interface SolutionConfiguration { string Name {get;} object SolutionContexts {get;} }
 public interface SolutionContexts { int Count {get;} object Item(object index); }
 public interface SolutionContext { string ProjectName {get;} bool ShouldBuild {get;} string ConfigurationName {get;} string PlatformName {get;} }
 public interface BuildDependencies { object Item(object index); }
 public interface BuildDependency { object Project {get;} object RequiredProjects {get;} }
 public interface Windows { Window Item(object index); }
 public interface Window { object Object {get;} }
 public interface OutputWindow { OutputWindowPanes OutputWindowPanes {get;} }
 public interface OutputWindowPanes { OutputWindowPane Item(object index); }
 public interface OutputWindowPane { TextDocument TextDocument {get;} }
 public interface TextDocument { TextPoint StartPoint {get;} TextPoint EndPoint {get;} }
 public interface TextPoint { int AbsoluteCharOffset {get;} EditPoint CreateEditPoint(); }
 public interface EditPoint : TextPoint { void MoveToAbsoluteOffset(int offset); string GetText(object pointOrCount); }
}
namespace EnvDTE80 {
 public interface SolutionConfiguration2 : EnvDTE.SolutionConfiguration { string PlatformName {get;} }
 public interface DTE2 : EnvDTE._DTE { ToolWindows ToolWindows {get;} }
 public interface ToolWindows { ErrorList ErrorList {get;} }
 public interface ErrorList { ErrorItems ErrorItems {get;} }
 public interface ErrorItems { int Count {get;} ErrorItem Item(object index); }
 public enum vsBuildErrorLevel { vsBuildErrorLevelHigh = 4, vsBuildErrorLevelMedium = 2, vsBuildErrorLevelLow = 1 }
 public interface ErrorItem {
  vsBuildErrorLevel ErrorLevel {get;} string Description {get;} string FileName {get;}
  int Line {get;} int Column {get;} string Project {get;}
 }
}
