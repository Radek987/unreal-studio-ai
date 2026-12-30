#pragma once

#include "CoreMinimal.h"

/**
 * Native UE 5.9 AudioMixer master submix recorder.
 * Writes a standard 16-bit PCM WAV file into Saved/UnrealStudio/ for the Studio Mission WAV Analyzer.
 */
class FStudioSubmixRecorder
{
public:
    static FStudioSubmixRecorder& Get();

    bool StartRecording(FString& OutError);
    bool StopRecordingAndSave(FString& OutWavPath, FString& OutError);
    bool IsRecording() const { return bIsRecording; }

private:
    bool bIsRecording = false;
    uint32 RecordingAudioDeviceId = INDEX_NONE;
    FString ActiveOutputPath;

    static bool WritePcm16WavFile(
        const FString& FilePath,
        const TArray<float>& Samples,
        int32 NumChannels,
        int32 SampleRate);
};
