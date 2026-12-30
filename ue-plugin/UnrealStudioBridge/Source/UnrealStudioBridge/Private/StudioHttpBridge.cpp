#include "StudioHttpBridge.h"

#include "Dom/JsonObject.h"
#include "HttpModule.h"
#include "HAL/PlatformMisc.h"
#include "Serialization/JsonReader.h"
#include "Serialization/JsonSerializer.h"
#include "Serialization/JsonWriter.h"

namespace
{
    void SendJsonRequest(
        const FString& Method,
        const FString& Path,
        const TSharedPtr<FJsonObject>& Body,
        TFunction<void(bool, const FString&)> OnComplete)
    {
        TSharedRef<IHttpRequest, ESPMode::ThreadSafe> Request = FHttpModule::Get().CreateRequest();
        Request->SetURL(FStudioHttpBridge::GetStudioBaseUrl() + Path);
        Request->SetVerb(Method);
        Request->SetTimeout(4.0f);
        Request->SetHeader(TEXT("Content-Type"), TEXT("application/json"));

        if (Body.IsValid())
        {
            FString Payload;
            const TSharedRef<TJsonWriter<>> Writer = TJsonWriterFactory<>::Create(&Payload);
            FJsonSerializer::Serialize(Body.ToSharedRef(), Writer);
            Request->SetContentAsString(Payload);
        }

        Request->OnProcessRequestComplete().BindLambda(
            [OnComplete](FHttpRequestPtr /*Req*/, FHttpResponsePtr Resp, bool bConnected)
            {
                if (!OnComplete)
                {
                    return;
                }
                const bool bOk = bConnected && Resp.IsValid() && EHttpResponseCodes::IsOk(Resp->GetResponseCode());
                const FString Text = Resp.IsValid() ? Resp->GetContentAsString() : FString();
                OnComplete(bOk, Text);
            });

        Request->ProcessRequest();
    }
}

FString FStudioHttpBridge::GetStudioBaseUrl()
{
    FString EnvUrl = FPlatformMisc::GetEnvironmentVariable(TEXT("UNREAL_STUDIO_URL"));
    EnvUrl.TrimStartAndEndInline();
    if (EnvUrl.IsEmpty())
    {
        return TEXT("http://127.0.0.1:43100");
    }
    while (EnvUrl.EndsWith(TEXT("/")))
    {
        EnvUrl.LeftChopInline(1);
    }
    return EnvUrl;
}

void FStudioHttpBridge::FetchSnapshot(TFunction<void(const FStudioBridgeSnapshot&)> Callback)
{
    SendJsonRequest(TEXT("GET"), TEXT("/api/snapshot"), nullptr, [Callback](bool bOk, const FString& Body)
    {
        FStudioBridgeSnapshot Snap;
        Snap.bOnline = bOk;
        if (bOk)
        {
            TSharedPtr<FJsonObject> Root;
            const TSharedRef<TJsonReader<>> Reader = TJsonReaderFactory<>::Create(Body);
            if (FJsonSerializer::Deserialize(Reader, Root) && Root.IsValid())
            {
                const TSharedPtr<FJsonObject>* GateObj = nullptr;
                if (Root->TryGetObjectField(TEXT("compileGate"), GateObj) && GateObj && GateObj->IsValid())
                {
                    (*GateObj)->TryGetStringField(TEXT("phase"), Snap.CompilePhase);
                }

                const TArray<TSharedPtr<FJsonValue>>* Locks = nullptr;
                if (Root->TryGetArrayField(TEXT("locks"), Locks) && Locks)
                {
                    Snap.ActiveLockCount = Locks->Num();
                    for (const TSharedPtr<FJsonValue>& Val : *Locks)
                    {
                        const TSharedPtr<FJsonObject> LockObj = Val->AsObject();
                        if (!LockObj.IsValid()) continue;
                        FString Scope, Resource, Owner;
                        LockObj->TryGetStringField(TEXT("scope"), Scope);
                        LockObj->TryGetStringField(TEXT("resource"), Resource);
                        LockObj->TryGetStringField(TEXT("ownerBotId"), Owner);
                        Snap.LockSummaries.Add(FString::Printf(TEXT("%s:%s (@%s)"), *Scope, *Resource, *Owner));
                    }
                }

                const TArray<TSharedPtr<FJsonValue>>* Bots = nullptr;
                if (Root->TryGetArrayField(TEXT("bots"), Bots) && Bots)
                {
                    for (const TSharedPtr<FJsonValue>& Val : *Bots)
                    {
                        const TSharedPtr<FJsonObject> BotObj = Val->AsObject();
                        if (!BotObj.IsValid()) continue;
                        FString State, Id, Intent;
                        BotObj->TryGetStringField(TEXT("state"), State);
                        if (State == TEXT("working"))
                        {
                            BotObj->TryGetStringField(TEXT("id"), Id);
                            BotObj->TryGetStringField(TEXT("currentIntent"), Intent);
                            ++Snap.WorkingBotCount;
                            Snap.WorkingBots.Add(FString::Printf(TEXT("@%s — %s"), *Id, *Intent));
                        }
                    }
                }
            }
        }
        if (Callback)
        {
            Callback(Snap);
        }
    });
}

void FStudioHttpBridge::PostBoardMessage(
    const FString& From,
    const FString& Content,
    const TArray<FString>& Mentions,
    const FString& MetadataJson,
    TFunction<void(bool)> Callback)
{
    TSharedPtr<FJsonObject> Body = MakeShared<FJsonObject>();
    Body->SetStringField(TEXT("from"), From);
    Body->SetStringField(TEXT("content"), Content);
    if (Mentions.Num() > 0)
    {
        TArray<TSharedPtr<FJsonValue>> MentionArr;
        for (const FString& M : Mentions)
        {
            MentionArr.Add(MakeShared<FJsonValueString>(M));
        }
        Body->SetArrayField(TEXT("mentions"), MentionArr);
    }
    if (!MetadataJson.IsEmpty())
    {
        TSharedPtr<FJsonObject> MetaObj;
        const TSharedRef<TJsonReader<>> Reader = TJsonReaderFactory<>::Create(MetadataJson);
        if (FJsonSerializer::Deserialize(Reader, MetaObj) && MetaObj.IsValid())
        {
            Body->SetObjectField(TEXT("metadata"), MetaObj);
        }
    }
    SendJsonRequest(TEXT("POST"), TEXT("/api/board"), Body, [Callback](bool bOk, const FString&)
    {
        if (Callback) Callback(bOk);
    });
}

void FStudioHttpBridge::MarkCompileReady(const FString& BotId, TFunction<void(bool)> Callback)
{
    TSharedPtr<FJsonObject> Body = MakeShared<FJsonObject>();
    Body->SetStringField(TEXT("botId"), BotId);
    SendJsonRequest(TEXT("POST"), TEXT("/api/compile/ready"), Body, [Callback](bool bOk, const FString&)
    {
        if (Callback) Callback(bOk);
    });
}

void FStudioHttpBridge::RequestMissionAudioAnalysis(const FString& WavFilePath, TFunction<void(bool)> Callback)
{
    TSharedPtr<FJsonObject> Body = MakeShared<FJsonObject>();
    Body->SetStringField(TEXT("filePath"), WavFilePath);
    Body->SetNumberField(TEXT("silenceThresholdDb"), -45.0);
    Body->SetNumberField(TEXT("minSilenceSec"), 2.0);
    SendJsonRequest(TEXT("POST"), TEXT("/api/audio/analyze"), Body, [Callback](bool bOk, const FString&)
    {
        if (Callback) Callback(bOk);
    });
}

void FStudioHttpBridge::SendEditorHeartbeat(
    const FString& ProjectName,
    const FString& MapName,
    int32 DirtyPackageCount,
    bool bPieActive,
    bool bRecordingAudio,
    const TArray<FString>& SelectedAssets,
    const TArray<FString>& RecentErrors)
{
    TSharedPtr<FJsonObject> Body = MakeShared<FJsonObject>();
    Body->SetStringField(TEXT("projectName"), ProjectName);
    Body->SetStringField(TEXT("mapName"), MapName);
    Body->SetNumberField(TEXT("dirtyPackageCount"), DirtyPackageCount);
    Body->SetBoolField(TEXT("pieActive"), bPieActive);
    Body->SetBoolField(TEXT("recordingAudio"), bRecordingAudio);

    TArray<TSharedPtr<FJsonValue>> AssetArr;
    for (const FString& A : SelectedAssets)
    {
        AssetArr.Add(MakeShared<FJsonValueString>(A));
    }
    Body->SetArrayField(TEXT("selectedAssets"), AssetArr);

    TArray<TSharedPtr<FJsonValue>> ErrArr;
    for (const FString& E : RecentErrors)
    {
        ErrArr.Add(MakeShared<FJsonValueString>(E));
    }
    Body->SetArrayField(TEXT("recentErrors"), ErrArr);

    SendJsonRequest(TEXT("POST"), TEXT("/api/ue/heartbeat"), Body, nullptr);
}
