#include "SUnrealStudioPanel.h"

#include "StudioSubmixRecorder.h"
#include "UnrealStudioBridgeModule.h"
#include "Widgets/Input/SButton.h"
#include "Widgets/Layout/SBorder.h"
#include "Widgets/Layout/SScrollBox.h"
#include "Widgets/Layout/SSeparator.h"
#include "Widgets/SBoxPanel.h"
#include "Widgets/Text/STextBlock.h"

void SUnrealStudioPanel::Construct(const FArguments& /*InArgs*/)
{
    ChildSlot
    [
        SNew(SScrollBox)
        + SScrollBox::Slot().Padding(10.0f)
        [
            SNew(SVerticalBox)

            + SVerticalBox::Slot().AutoHeight().Padding(0, 0, 0, 6)
            [
                SNew(STextBlock)
                .Text(FText::FromString(TEXT("Unreal Studio Bridge (UE 5.9 C++)")))
            ]

            + SVerticalBox::Slot().AutoHeight().Padding(0, 0, 0, 8)
            [
                SNew(STextBlock)
                .Text(this, &SUnrealStudioPanel::GetConnectionText)
                .AutoWrapText(true)
            ]

            + SVerticalBox::Slot().AutoHeight().Padding(0, 0, 0, 6)
            [
                SNew(SHorizontalBox)
                + SHorizontalBox::Slot().AutoWidth().Padding(0, 0, 4, 0)
                [
                    SNew(SButton)
                    .Text(FText::FromString(TEXT("Obnovit stav")))
                    .OnClicked(this, &SUnrealStudioPanel::OnRefreshClicked)
                ]
                + SHorizontalBox::Slot().AutoWidth().Padding(0, 0, 4, 0)
                [
                    SNew(SButton)
                    .Text(FText::FromString(TEXT("Save All & Ping")))
                    .OnClicked(this, &SUnrealStudioPanel::OnSaveAndPingClicked)
                ]
                + SHorizontalBox::Slot().AutoWidth()
                [
                    SNew(SButton)
                    .Text(FText::FromString(TEXT("Ready for Compile")))
                    .OnClicked(this, &SUnrealStudioPanel::OnMarkReadyClicked)
                ]
            ]

            + SVerticalBox::Slot().AutoHeight().Padding(0, 0, 0, 6)
            [
                SNew(SHorizontalBox)
                + SHorizontalBox::Slot().AutoWidth().Padding(0, 0, 4, 0)
                [
                    SNew(SButton)
                    .Text(FText::FromString(TEXT("Výběr → Chat")))
                    .OnClicked(this, &SUnrealStudioPanel::OnSendSelectionClicked)
                ]
                + SHorizontalBox::Slot().AutoWidth().Padding(0, 0, 4, 0)
                [
                    SNew(SButton)
                    .Text(FText::FromString(TEXT("Poslední errory → @cpp-dev")))
                    .OnClicked(this, &SUnrealStudioPanel::OnSendErrorsClicked)
                ]
                + SHorizontalBox::Slot().AutoWidth()
                [
                    SNew(SButton)
                    .Text(FText::FromString(TEXT("Screenshot → Board")))
                    .OnClicked(this, &SUnrealStudioPanel::OnScreenshotClicked)
                ]
            ]

            + SVerticalBox::Slot().AutoHeight().Padding(0, 0, 0, 8)
            [
                SNew(SHorizontalBox)
                + SHorizontalBox::Slot().AutoWidth().Padding(0, 0, 4, 0)
                [
                    SNew(SButton)
                    .Text(this, &SUnrealStudioPanel::GetRecordButtonText)
                    .OnClicked(this, &SUnrealStudioPanel::OnToggleRecordClicked)
                ]
                + SHorizontalBox::Slot().AutoWidth()
                [
                    SNew(SButton)
                    .Text(FText::FromString(TEXT("Otevřít Studio")))
                    .OnClicked(this, &SUnrealStudioPanel::OnOpenStudioClicked)
                ]
            ]

            + SVerticalBox::Slot().AutoHeight().Padding(0, 4, 0, 4)
            [
                SNew(SSeparator)
            ]

            + SVerticalBox::Slot().AutoHeight().Padding(0, 4, 0, 2)
            [
                SNew(STextBlock).Text(FText::FromString(TEXT("Aktivní zámky:")))
            ]

            + SVerticalBox::Slot().AutoHeight().Padding(0, 0, 0, 8)
            [
                SNew(STextBlock)
                .Text(this, &SUnrealStudioPanel::GetLocksText)
                .AutoWrapText(true)
            ]

            + SVerticalBox::Slot().AutoHeight().Padding(0, 4, 0, 2)
            [
                SNew(STextBlock).Text(FText::FromString(TEXT("Poslední zachycené chyby (Output Log):")))
            ]

            + SVerticalBox::Slot().AutoHeight().Padding(0, 0, 0, 8)
            [
                SNew(STextBlock)
                .Text(this, &SUnrealStudioPanel::GetRecentErrorsText)
                .AutoWrapText(true)
            ]

            + SVerticalBox::Slot().AutoHeight().Padding(0, 4, 0, 0)
            [
                SNew(STextBlock)
                .Text_Lambda([this]() { return FText::FromString(StatusMessage); })
                .AutoWrapText(true)
            ]
        ]
    ];

    OnRefreshClicked();
}

FReply SUnrealStudioPanel::OnRefreshClicked()
{
    TWeakPtr<SUnrealStudioPanel> WeakSelf = SharedThis(this);
    FStudioHttpBridge::FetchSnapshot([WeakSelf](const FStudioBridgeSnapshot& Snap)
    {
        if (TSharedPtr<SUnrealStudioPanel> Self = WeakSelf.Pin())
        {
            Self->LastSnapshot = Snap;
            Self->StatusMessage = Snap.bOnline
                ? FString::Printf(TEXT("Online — %s"), *FStudioHttpBridge::GetStudioBaseUrl())
                : FString::Printf(TEXT("Offline — spusť Unreal Studio.lnk (%s)"), *FStudioHttpBridge::GetStudioBaseUrl());
        }
    });
    return FReply::Handled();
}

FReply SUnrealStudioPanel::OnSaveAndPingClicked()
{
    FUnrealStudioBridgeModule::SaveAllAndPingDirector();
    StatusMessage = TEXT("Uloženo a odesláno @director.");
    return FReply::Handled();
}

FReply SUnrealStudioPanel::OnSendSelectionClicked()
{
    FUnrealStudioBridgeModule::SendSelectionToStudioChat();
    StatusMessage = TEXT("Aktuální výběr odeslán do Studio Boardu.");
    return FReply::Handled();
}

FReply SUnrealStudioPanel::OnSendErrorsClicked()
{
    FUnrealStudioBridgeModule::SendLastErrorsToStudio();
    StatusMessage = TEXT("Poslední errory odeslány pro @cpp-dev / @bp-tech.");
    return FReply::Handled();
}

FReply SUnrealStudioPanel::OnScreenshotClicked()
{
    FUnrealStudioBridgeModule::CaptureScreenshotToBoard();
    StatusMessage = TEXT("Screenshot uložen do Saved/UnrealStudio/editor_viewport.png.");
    return FReply::Handled();
}

FReply SUnrealStudioPanel::OnMarkReadyClicked()
{
    FUnrealStudioBridgeModule::MarkCompileReady();
    StatusMessage = TEXT("Odeslán signál Ready for Compile.");
    return FReply::Handled();
}

FReply SUnrealStudioPanel::OnToggleRecordClicked()
{
    StatusMessage = FUnrealStudioBridgeModule::ToggleMissionAudioRecording();
    return FReply::Handled();
}

FReply SUnrealStudioPanel::OnOpenStudioClicked()
{
    FUnrealStudioBridgeModule::OpenStudioUi();
    return FReply::Handled();
}

FText SUnrealStudioPanel::GetConnectionText() const
{
    return FText::FromString(FString::Printf(
        TEXT("Stav: %s | Compile Gate: %s | Pracující boti: %d | Zámky: %d"),
        LastSnapshot.bOnline ? TEXT("ONLINE") : TEXT("OFFLINE"),
        *LastSnapshot.CompilePhase,
        LastSnapshot.WorkingBotCount,
        LastSnapshot.ActiveLockCount));
}

FText SUnrealStudioPanel::GetLocksText() const
{
    if (LastSnapshot.LockSummaries.Num() == 0)
    {
        return FText::FromString(TEXT("• (žádné aktivní zámky)"));
    }
    return FText::FromString(FString::Join(LastSnapshot.LockSummaries, TEXT("\n• ")));
}

FText SUnrealStudioPanel::GetRecordButtonText() const
{
    return FText::FromString(
        FStudioSubmixRecorder::Get().IsRecording()
            ? TEXT("⏹ Stop & Analyzovat misi (WAV)")
            : TEXT("⏺ Nahrát zvuk mise (PIE → WAV)"));
}

FText SUnrealStudioPanel::GetRecentErrorsText() const
{
    const TArray<FString> Errors = FUnrealStudioBridgeModule::GetRecentErrors(6);
    if (Errors.Num() == 0)
    {
        return FText::FromString(TEXT("• (žádné chyby v Output Logu)"));
    }
    return FText::FromString(FString::Join(Errors, TEXT("\n")));
}
