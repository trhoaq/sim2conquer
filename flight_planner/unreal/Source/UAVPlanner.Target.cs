using UnrealBuildTool;

public class UAVPlannerTarget : TargetRules
{
    public UAVPlannerTarget(TargetInfo Target) : base(Target)
    {
        Type = TargetType.Game;
        DefaultBuildSettings = BuildSettingsVersion.Latest;
        IncludeOrderVersion = EngineIncludeOrderVersion.Latest;
        ExtraModuleNames.Add("UAVPlanner");
    }
}
