using UnrealBuildTool;

public class UAVPlannerEditorTarget : TargetRules
{
    public UAVPlannerEditorTarget(TargetInfo Target) : base(Target)
    {
        Type = TargetType.Editor;
        DefaultBuildSettings = BuildSettingsVersion.Latest;
        IncludeOrderVersion = EngineIncludeOrderVersion.Latest;
        ExtraModuleNames.Add("UAVPlanner");
    }
}
