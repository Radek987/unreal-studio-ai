#include "UnrealStudioBridgeModule.h"

#include "ContentBrowserModule.h"
#include "Editor.h"
#include "Engine/Selection.h"
#include "FileHelpers.h"
#include "Framework/Docking/TabManager.h"
#include "GameFramework/Actor.h"
#include "HAL/PlatformProcess.h"
#include "IContentBrowserSingleton.h"
#include "LevelEditor.h"
#include "Misc/OutputDeviceRedirector.h"
#include "Misc/Paths.h"
#include "SUnrealStudioPanel.h"
#include "StudioHttpBridge.h"
#include "StudioSubmixRecorder.h"
#include "ToolMenus.h"
#include "UnrealClient.h"
#include "Widgets/Docking/SDockTab.h"
#include "Containers/Ticker.h"

namespace
{
    const FName StudioTabName(TEXT("UnrealStudioBridgeTab"));

    class FStudioLogCapture final : public FOutputDevice
    {
    public:
        virtual void Serialize(const TCHAR* V, ELogVerbosity::Type Verbosity, const FName& Category) override
        {
            if (Verbosity != ELogVerbosity::Error && Verbosity != ELogVerbosity::Fatal)
            {
                return;
            }
            const FString Line = FString::Printf(TEXT("[%s] %s"), *Category.ToString(), V);
            FScopeLock Lock(&Mutex);
            RecentErrors.Add(Line);
            if (RecentErrors.Num() > 40)
            {
                RecentErrors.RemoveAt(0, RecentErrors.Num() - 40);
            }
        }

        TArray<FString> GetSnapshot(int32 MaxCount) const
        {
            FScopeLock Lock(&Mutex);
            TArray<FString> Out;
            const int32 Start = FMath::Max(0, RecentErrors.Num() - MaxCount);
            for (int32 i = Start; i < RecentErrors.Num(); ++i)
            {
                Out.Add(RecentErrors[i]);
            }
            return Out;
        }

    private:
        mutable FCriticalSection Mutex;
        TArray<FString> RecentErrors;
    };

    TUniquePtr<FStudioLogCapture> GLogCapture;
}

void FUnrealStudioBridgeModule::StartupModule()
{
    GLogCapture = MakeUnique<FStudioLogCapture>();
    if (GLog)
    {
        GLog->AddOutputDevice(GLogCapture.Get());
    }

    FGlobalTabmanager::Get()->RegisterNomadTabSpawner(
        StudioTabName,
        FOnSpawnTab::CreateStatic(&FUnrealStudioBridgeModule::SpawnControlPanelTab))
        .SetDisplayName(FText::FromString(TEXT("Unreal Studio")))
        .SetMenuType(ETabSpawnerMenuType::Enabled);

    UToolMenus::RegisterStartupCallback(
        FSimpleMulticastDelegate::FDelegate::CreateStatic(&FUnrealStudioBridgeModule::RegisterMenus));

    HeartbeatHandle = FTSTicker::GetCoreTicker().AddTicker(
        FTickerDelegate::CreateRaw(this, &FUnrealStudioBridgeModule::HandleHeartbeatTick),
        5.0f);

    UE_LOG(LogTemp, Log, TEXT("[UnrealStudioBridge] C++ Editor Bridge started (v0.2.0)."));
}

void FUnrealStudioBridgeModule::ShutdownModule()
{
    if (HeartbeatHandle.IsValid())
    {
        FTSTicker::GetCoreTicker().RemoveTicker(HeartbeatHandle);
        HeartbeatHandle.Reset();
    }

    if (UToolMenus::IsToolMenuUIEnabled())
    {
        UToolMenus::UnRegisterStartupCallback(this);
        UToolMenus::UnregisterOwner(this);
    }

    FGlobalTabmanager::Get()->UnregisterNomadTabSpawner(StudioTabName);

    if (GLog && GLogCapture.IsValid())
    {
        GLog->RemoveOutputDevice(GLogCapture.Get());
    }
    GLogCapture.Reset();
}

TSharedRef<SDockTab> FUnrealStudioBridgeModule::SpawnControlPanelTab(const FSpawnTabArgs& /*Args*/)
{
    return SNew(SDockTab)
        .TabRole(ETabRole::NomadTab)
        [
            SNew(SUnrealStudioPanel)
        ];
}

void FUnrealStudioBridgeModule::RegisterMenus()
{
    UToolMenus* ToolMenus = UToolMenus::Get();
    if (!ToolMenus)
    {
        return;
    }

    // 1. Tools -> Unreal Studio submenu
    if (UToolMenu* ToolsMenu = ToolMenus->ExtendMenu(TEXT("LevelEditor.MainMenu.Tools")))
    {
        FToolMenuSection& Section = ToolsMenu->FindOrAddSection(TEXT("UnrealStudioBridgeCpp"));
        Section.Label = FText::FromString(TEXT("Unreal Studio (C++)"));

        Section.AddMenuEntry(
            TEXT("USB_OpenPanel"),
            FText::FromString(TEXT("Otevřít Unreal Studio Panel")),
            FText::FromString(TEXT("Otevře dockovatelný Slate panel uvnitř UE 5.9")),
            FSlateIcon(),
            FUIAction(FExecuteAction::CreateStatic(&FUnrealStudioBridgeModule::OpenControlPanelTab)));

        Section.AddMenuEntry(
            TEXT("USB_ToggleRecord"),
            FText::FromString(TEXT("Nahrát / Stop zvuk mise (PIE → WAV)")),
            FText::FromString(TEXT("Nahraje master AudioMixer submix a rovnou ho pošle do Mission WAV Analyzeru")),
            FSlateIcon(),
            FUIAction(FExecuteAction::CreateLambda([]() { ToggleMissionAudioRecording(); })));

        Section.AddMenuEntry(
            TEXT("USB_SendSelection"),
            FText::FromString(TEXT("Odeslat výběr → Studio Chat")),
            FText::FromString(TEXT("Pošle vybrané actory / assety jako kontext do Studio Boardu")),
            FSlateIcon(),
            FUIAction(FExecuteAction::CreateStatic(&FUnrealStudioBridgeModule::SendSelectionToStudioChat)));

        Section.AddMenuEntry(
            TEXT("USB_SendErrors"),
            FText::FromString(TEXT("Odeslat poslední errory → @cpp-dev")),
            FText::FromString(TEXT("Pošle poslední zachycené chyby z Output Logu pro diagnostiku")),
            FSlateIcon(),
            FUIAction(FExecuteAction::CreateStatic(&FUnrealStudioBridgeModule::SendLastErrorsToStudio)));
    }

    // 2. Level Editor Toolbar button
    if (UToolMenu* Toolbar = ToolMenus->ExtendMenu(TEXT("LevelEditor.LevelEditorToolBar.PlayToolBar")))
    {
        FToolMenuSection& Section = Toolbar->FindOrAddSection(TEXT("UnrealStudioToolbar"));
        FToolMenuEntry Entry = FToolMenuEntry::InitToolBarButton(
            TEXT("USB_ToolbarButton"),
            FUIAction(FExecuteAction::CreateStatic(&FUnrealStudioBridgeModule::OpenControlPanelTab)),
            FText::FromString(TEXT("Studio")),
            FText::FromString(TEXT("Otevřít Unreal Studio Bridge Panel")));
        Section.AddEntry(Entry);
    }

    // 3. Content Browser Asset Context Menu
    if (UToolMenu* AssetMenu = ToolMenus->ExtendMenu(TEXT("ContentBrowser.AssetContextMenu")))
    {
        FToolMenuSection& Section = AssetMenu->FindOrAddSection(TEXT("UnrealStudioAssetActions"));
        Section.AddMenuEntry(
            TEXT("USB_AssetSendToChat"),
            FText::FromString(TEXT("Unreal Studio: Odeslat asset do chatu")),
            FText::FromString(TEXT("Sdílí cestu a typ assetu na Studio Boardu")),
            FSlateIcon(),
            FUIAction(FExecuteAction::CreateStatic(&FUnrealStudioBridgeModule::SendSelectionToStudioChat)));
    }

    // 4. Level Viewport Actor Context Menu
    if (UToolMenu* ActorMenu = ToolMenus->ExtendMenu(TEXT("LevelEditor.ActorContextMenu")))
    {
        FToolMenuSection& Section = ActorMenu->FindOrAddSection(TEXT("UnrealStudioActorActions"));
        Section.AddMenuEntry(
            TEXT("USB_ActorSendToChat"),
            FText::FromString(TEXT("Unreal Studio: Odeslat actor do chatu")),
            FText::FromString(TEXT("Sdílí vybraný actor a jeho pozici se studiem")),
            FSlateIcon(),
            FUIAction(FExecuteAction::CreateStatic(&FUnrealStudioBridgeModule::SendSelectionToStudioChat)));
    }
}

void FUnrealStudioBridgeModule::OpenControlPanelTab()
{
    FGlobalTabmanager::Get()->TryInvokeTab(StudioTabName);
}

void FUnrealStudioBridgeModule::OpenStudioUi()
{
    FPlatformProcess::LaunchURL(*FStudioHttpBridge::GetStudioBaseUrl(), nullptr, nullptr);
}

void FUnrealStudioBridgeModule::SaveAllAndPingDirector()
{
    FEditorFileUtils::SaveDirtyPackages(true, true, true);
    const FString ProjectFile = FPaths::GetCleanFilename(FPaths::GetProjectFilePath());
    FStudioHttpBridge::PostBoardMessage(
        TEXT("ue-editor"),
        FString::Printf(TEXT("[UE 5.9 C++] Saved all dirty packages in %s. Ready for @director / @cpp-dev."), *ProjectFile),
        { TEXT("director"), TEXT("cpp-dev") });
}

TArray<FString> FUnrealStudioBridgeModule::CollectSelectedAssetPaths()
{
    TArray<FString> Out;

    if (FModuleManager::Get().IsModuleLoaded(TEXT("ContentBrowser")))
    {
        FContentBrowserModule& CB = FModuleManager::GetModuleChecked<FContentBrowserModule>(TEXT("ContentBrowser"));
        TArray<FAssetData> SelectedAssets;
        CB.Get().GetSelectedAssets(SelectedAssets);
        for (const FAssetData& Data : SelectedAssets)
        {
            Out.Add(Data.GetObjectPathString());
        }
    }

    if (GEditor)
    {
        USelection* ActorSel = GEditor->GetSelectedActors();
        for (FSelectionIterator It(*ActorSel); It; ++It)
        {
            if (AActor* Actor = Cast<AActor>(*It))
            {
                const FVector Loc = Actor->GetActorLocation();
                Out.Add(FString::Printf(TEXT("Actor:%s (%s) @ [%.0f, %.0f, %.0f]"),
                    *Actor->GetActorLabel(), *Actor->GetClass()->GetName(), Loc.X, Loc.Y, Loc.Z));
            }
        }
    }

    return Out;
}

void FUnrealStudioBridgeModule::SendSelectionToStudioChat()
{
    const TArray<FString> Selected = CollectSelectedAssetPaths();
    if (Selected.Num() == 0)
    {
        FStudioHttpBridge::PostBoardMessage(
            TEXT("ue-editor"),
            TEXT("[UE 5.9 C++] Žádný actor ani asset není právě vybraný."),
            {});
        return;
    }

    const FString Summary = FString::Join(Selected, TEXT("\n• "));
    FStudioHttpBridge::PostBoardMessage(
        TEXT("ue-editor"),
        FString::Printf(TEXT("[UE 5.9 CONTEXT] Aktuální výběr:\n• %s"), *Summary),
        { TEXT("director"), TEXT("level-env") });
}

void FUnrealStudioBridgeModule::SendLastErrorsToStudio()
{
    const TArray<FString> Errors = GetRecentErrors(12);
    if (Errors.Num() == 0)
    {
        FStudioHttpBridge::PostBoardMessage(
            TEXT("ue-editor"),
            TEXT("[UE 5.9 C++] Output Log je bez nedávných chyb."),
            {});
        return;
    }
    const FString Body = FString::Join(Errors, TEXT("\n"));
    FStudioHttpBridge::PostBoardMessage(
        TEXT("ue-editor"),
        FString::Printf(TEXT("[UE 5.9 ERRORS] Poslední chyby z Output Logu pro @cpp-dev / @bp-tech:\n%s"), *Body),
        { TEXT("cpp-dev"), TEXT("bp-tech") });
}

void FUnrealStudioBridgeModule::CaptureScreenshotToBoard()
{
    const FString OutDir = FPaths::Combine(FPaths::ProjectSavedDir(), TEXT("UnrealStudio"));
    IFileManager::Get().MakeDirectory(*OutDir, true);
    const FString ShotPath = FPaths::ConvertRelativePathToFull(
        FPaths::Combine(OutDir, TEXT("editor_viewport.png")));

    FScreenshotRequest::RequestScreenshot(ShotPath, true, false);
    const FString MetaJson = FString::Printf(TEXT("{\"screenshotPath\":\"%s\"}"), *ShotPath.Replace(TEXT("\\"), TEXT("/")));
    FStudioHttpBridge::PostBoardMessage(
        TEXT("ue-editor"),
        FString::Printf(TEXT("[VIEWPORT SCREENSHOT] Saved %s for @qa-playtest / @level-env."), *ShotPath),
        { TEXT("qa-playtest"), TEXT("level-env") },
        MetaJson);
}

void FUnrealStudioBridgeModule::MarkCompileReady()
{
    FStudioHttpBridge::MarkCompileReady(TEXT("bp-tech"));
}

FString FUnrealStudioBridgeModule::ToggleMissionAudioRecording()
{
    FStudioSubmixRecorder& Rec = FStudioSubmixRecorder::Get();
    if (!Rec.IsRecording())
    {
        FString Err;
        if (Rec.StartRecording(Err))
        {
            FStudioHttpBridge::PostBoardMessage(
                TEXT("ue-editor"),
                TEXT("[AUDIO RECORD] Začalo nahrávání zvuku mise (master submix PIE → WAV)."),
                { TEXT("sound-designer") });
            return TEXT("Nahrávání mise běží...");
        }
        return Err;
    }

    FString WavPath;
    FString Err;
    if (Rec.StopRecordingAndSave(WavPath, Err))
    {
        FStudioHttpBridge::RequestMissionAudioAnalysis(WavPath);
        FStudioHttpBridge::PostBoardMessage(
            TEXT("ue-editor"),
            FString::Printf(TEXT("[AUDIO RECORD] Mise nahrána: %s — spouštím analýzu pro @sound-designer."), *WavPath),
            { TEXT("sound-designer") });
        return FString::Printf(TEXT("Uloženo & odesláno k analýze: %s"), *FPaths::GetCleanFilename(WavPath));
    }
    return Err;
}

TArray<FString> FUnrealStudioBridgeModule::GetRecentErrors(int32 MaxCount)
{
    return GLogCapture.IsValid() ? GLogCapture->GetSnapshot(MaxCount) : TArray<FString>();
}

bool FUnrealStudioBridgeModule::HandleHeartbeatTick(float /*DeltaTime*/)
{
    TArray<UPackage*> DirtyPackages;
    FEditorFileUtils::GetDirtyPackages(DirtyPackages);

    const FString ProjectName = FPaths::GetBaseFilename(FPaths::GetProjectFilePath());
    FString MapName = TEXT("Unknown");
    if (GEditor)
    {
        if (UWorld* World = GEditor->GetEditorWorldContext().World())
        {
            MapName = World->GetMapName();
        }
    }
    const bool bPieActive = GEditor && GEditor->PlayWorld.Get() != nullptr;

    FStudioHttpBridge::SendEditorHeartbeat(
        ProjectName,
        MapName,
        DirtyPackages.Num(),
        bPieActive,
        FStudioSubmixRecorder::Get().IsRecording(),
        CollectSelectedAssetPaths(),
        GetRecentErrors(8));

    return true;
}

IMPLEMENT_MODULE(FUnrealStudioBridgeModule, UnrealStudioBridge)
