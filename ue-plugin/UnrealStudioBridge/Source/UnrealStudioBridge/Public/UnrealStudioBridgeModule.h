#pragma once

#include "CoreMinimal.h"
#include "Modules/ModuleManager.h"

class SDockTab;
class FSpawnTabArgs;

class FUnrealStudioBridgeModule : public IModuleInterface
{
public:
    virtual void StartupModule() override;
    virtual void ShutdownModule() override;

    static void OpenControlPanelTab();
    static void OpenStudioUi();
    static void SaveAllAndPingDirector();
    static void SendSelectionToStudioChat();
    static void SendLastErrorsToStudio();
    static void CaptureScreenshotToBoard();
    static void MarkCompileReady();
    static FString ToggleMissionAudioRecording();
    static TArray<FString> GetRecentErrors(int32 MaxCount = 20);

private:
    static TArray<FString> CollectSelectedAssetPaths();
    static void RegisterMenus();
    static TSharedRef<SDockTab> SpawnControlPanelTab(const FSpawnTabArgs& Args);
    bool HandleHeartbeatTick(float DeltaTime);

    FTSTicker::FDelegateHandle HeartbeatHandle;
};
