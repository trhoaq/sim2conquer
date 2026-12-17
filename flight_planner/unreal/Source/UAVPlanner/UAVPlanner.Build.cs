using UnrealBuildTool;

public class UAVPlanner : ModuleRules
{
    public UAVPlanner(ReadOnlyTargetRules Target) : base(Target)
    {
        PCHUsage = PCHUsageMode.UseExplicitOrSharedPCHs;
        PublicDependencyModuleNames.AddRange(new[] { "Core", "CoreUObject", "Engine", "InputCore", "UMG", "SlateCore" });
        PrivateDependencyModuleNames.AddRange(new[] { "Slate", "HTTP", "Json", "LidarPointCloudRuntime" });
    }
}
