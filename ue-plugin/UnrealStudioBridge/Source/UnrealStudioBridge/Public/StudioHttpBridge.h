#pragma once

#include "CoreMinimal.h"
#include "Interfaces/IHttpRequest.h"
#include "Interfaces/IHttpResponse.h"

struct FStudioBridgeSnapshot
{
    bool bOnline = false;
    FString CompilePhase = TEXT("idle");
    int32 ActiveLockCount = 0;
    int32 WorkingBotCount = 0;
    TArray<FString> LockSummaries;
    TArray<FString> WorkingBots;
};

/**
 * Non-blocking HTTP bridge to the local Unreal Studio orchestrator (default http://127.0.0.1:43100).
 */
class FStudioHttpBridge
{
public:
    static FString GetStudioBaseUrl();

    static void FetchSnapshot(TFunction<void(const FStudioBridgeSnapshot&)> Callback);

    static void PostBoardMessage(
        const FString& From,
        const FString& Content,
        const TArray<FString>& Mentions = {},
        const FString& MetadataJson = FString(),
        TFunction<void(bool)> Callback = nullptr);

    static void MarkCompileReady(const FString& BotId, TFunction<void(bool)> Callback = nullptr);

    static void RequestMissionAudioAnalysis(const FString& WavFilePath, TFunction<void(bool)> Callback = nullptr);

    static void SendEditorHeartbeat(
        const FString& ProjectName,
        const FString& MapName,
        int32 DirtyPackageCount,
        bool bPieActive,
        bool bRecordingAudio,
        const TArray<FString>& SelectedAssets,
        const TArray<FString>& RecentErrors);
};
