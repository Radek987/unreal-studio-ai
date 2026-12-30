#pragma once

#include "CoreMinimal.h"
#include "StudioHttpBridge.h"
#include "Widgets/SCompoundWidget.h"

class SUnrealStudioPanel : public SCompoundWidget
{
public:
    SLATE_BEGIN_ARGS(SUnrealStudioPanel) {}
    SLATE_END_ARGS()

    void Construct(const FArguments& InArgs);

private:
    FStudioBridgeSnapshot LastSnapshot;
    FString StatusMessage = TEXT("Připraveno");

    FReply OnRefreshClicked();
    FReply OnSaveAndPingClicked();
    FReply OnSendSelectionClicked();
    FReply OnSendErrorsClicked();
    FReply OnScreenshotClicked();
    FReply OnMarkReadyClicked();
    FReply OnToggleRecordClicked();
    FReply OnOpenStudioClicked();

    FText GetConnectionText() const;
    FText GetLocksText() const;
    FText GetRecordButtonText() const;
    FText GetRecentErrorsText() const;
};
