using UnrealBuildTool;

public class UnrealStudioBridge : ModuleRules
{
    public UnrealStudioBridge(ReadOnlyTargetRules Target) : base(Target)
    {
        PCHUsage = PCHUsageMode.UseExplicitOrSharedPCHs;

        PublicDependencyModuleNames.AddRange(new string[]
        {
            "Core",
            "CoreUObject",
            "Engine",
            "Slate",
            "SlateCore",
            "HTTP",
            "Json",
            "JsonUtilities",
        });

        PrivateDependencyModuleNames.AddRange(new string[]
        {
            "UnrealEd",
            "LevelEditor",
            "ContentBrowser",
            "ToolMenus",
            "Projects",
            "AudioMixer",
            "SignalProcessing",
            "InputCore",
            "AssetRegistry",
        });
    }
}
