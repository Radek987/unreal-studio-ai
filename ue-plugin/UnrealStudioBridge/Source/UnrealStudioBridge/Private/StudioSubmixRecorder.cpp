#include "StudioSubmixRecorder.h"

#include "AudioDevice.h"
#include "AudioDeviceManager.h"
#include "AudioMixerDevice.h"
#include "Editor.h"
#include "HAL/FileManager.h"
#include "Misc/DateTime.h"
#include "Misc/FileHelper.h"
#include "Misc/Paths.h"

FStudioSubmixRecorder& FStudioSubmixRecorder::Get()
{
    static FStudioSubmixRecorder Instance;
    return Instance;
}

bool FStudioSubmixRecorder::StartRecording(FString& OutError)
{
    if (bIsRecording)
    {
        OutError = TEXT("Nahrávání mise už běží.");
        return false;
    }

    UWorld* TargetWorld = GEditor ? GEditor->PlayWorld.Get() : nullptr;
    if (!TargetWorld && GEditor)
    {
        TargetWorld = GEditor->GetEditorWorldContext().World();
    }
    if (!TargetWorld)
    {
        OutError = TEXT("Žádný aktivní PIE nebo Editor svět pro záznam zvuku.");
        return false;
    }

    FAudioDevice* AudioDevice = TargetWorld->GetAudioDeviceRaw();
    if (!AudioDevice)
    {
        OutError = TEXT("AudioDevice není dostupné. Spusť PIE nebo zkontroluj audio zařízení.");
        return false;
    }

    Audio::FMixerDevice* MixerDevice = static_cast<Audio::FMixerDevice*>(AudioDevice);
    if (!MixerDevice)
    {
        OutError = TEXT("Aktivní audio backend není AudioMixer.");
        return false;
    }

    const FString OutDir = FPaths::Combine(FPaths::ProjectSavedDir(), TEXT("UnrealStudio"));
    IFileManager::Get().MakeDirectory(*OutDir, true);
    const FString Stamp = FDateTime::Now().ToString(TEXT("%Y%m%d_%H%M%S"));
    ActiveOutputPath = FPaths::ConvertRelativePathToFull(
        FPaths::Combine(OutDir, FString::Printf(TEXT("mission_capture_%s.wav"), *Stamp)));

    // Record master submix output (nullptr targets the device's master submix).
    MixerDevice->StartRecording(nullptr, 0.0f);
    RecordingAudioDeviceId = AudioDevice->DeviceID;
    bIsRecording = true;
    UE_LOG(LogTemp, Log, TEXT("[UnrealStudioBridge] Started mission audio recording -> %s"), *ActiveOutputPath);
    return true;
}

bool FStudioSubmixRecorder::StopRecordingAndSave(FString& OutWavPath, FString& OutError)
{
    if (!bIsRecording)
    {
        OutError = TEXT("Není aktivní žádné nahrávání mise.");
        return false;
    }

    FAudioDeviceManager* ADM = FAudioDeviceManager::Get();
    FAudioDevice* AudioDevice = ADM ? ADM->GetAudioDeviceRaw(RecordingAudioDeviceId) : nullptr;
    bIsRecording = false;
    RecordingAudioDeviceId = INDEX_NONE;

    if (!AudioDevice)
    {
        OutError = TEXT("AudioDevice bylo během nahrávání uzavřeno.");
        return false;
    }

    Audio::FMixerDevice* MixerDevice = static_cast<Audio::FMixerDevice*>(AudioDevice);
    if (!MixerDevice)
    {
        OutError = TEXT("Aktivní audio backend není AudioMixer.");
        return false;
    }

    float NumChannels = 0.0f;
    float SampleRate = 0.0f;
    Audio::AlignedFloatBuffer RawBuffer = MixerDevice->StopRecording(nullptr, NumChannels, SampleRate);

    const int32 ChannelsInt = FMath::Max(1, FMath::RoundToInt(NumChannels));
    const int32 RateInt = FMath::Max(8000, FMath::RoundToInt(SampleRate));

    if (RawBuffer.Num() == 0)
    {
        OutError = TEXT("Záznam je prázdný (0 vzorků). Zkontroluj, že v PIE hraje zvuk.");
        return false;
    }

    TArray<float> Samples;
    Samples.Append(RawBuffer.GetData(), RawBuffer.Num());

    if (!WritePcm16WavFile(ActiveOutputPath, Samples, ChannelsInt, RateInt))
    {
        OutError = FString::Printf(TEXT("Nepodařilo se zapsat WAV soubor: %s"), *ActiveOutputPath);
        return false;
    }

    OutWavPath = ActiveOutputPath;
    UE_LOG(LogTemp, Log, TEXT("[UnrealStudioBridge] Saved mission WAV (%d ch, %d Hz, %d samples) -> %s"),
        ChannelsInt, RateInt, Samples.Num(), *OutWavPath);
    return true;
}

bool FStudioSubmixRecorder::WritePcm16WavFile(
    const FString& FilePath,
    const TArray<float>& Samples,
    int32 NumChannels,
    int32 SampleRate)
{
    const uint32 DataSize = static_cast<uint32>(Samples.Num() * sizeof(int16));
    const uint32 RiffSize = 36u + DataSize;
    const uint16 AudioFormat = 1; // PCM
    const uint16 Channels16 = static_cast<uint16>(NumChannels);
    const uint32 SampleRate32 = static_cast<uint32>(SampleRate);
    const uint16 BitsPerSample = 16;
    const uint16 BlockAlign = Channels16 * (BitsPerSample / 8);
    const uint32 ByteRate = SampleRate32 * BlockAlign;

    TArray<uint8> Bytes;
    Bytes.Reserve(44 + DataSize);

    auto AppendBytes = [&Bytes](const void* Ptr, int32 Count)
    {
        const uint8* P = static_cast<const uint8*>(Ptr);
        Bytes.Append(P, Count);
    };

    AppendBytes("RIFF", 4);
    AppendBytes(&RiffSize, 4);
    AppendBytes("WAVE", 4);
    AppendBytes("fmt ", 4);
    const uint32 FmtChunkSize = 16;
    AppendBytes(&FmtChunkSize, 4);
    AppendBytes(&AudioFormat, 2);
    AppendBytes(&Channels16, 2);
    AppendBytes(&SampleRate32, 4);
    AppendBytes(&ByteRate, 4);
    AppendBytes(&BlockAlign, 2);
    AppendBytes(&BitsPerSample, 2);
    AppendBytes("data", 4);
    AppendBytes(&DataSize, 4);

    for (float Sample : Samples)
    {
        const float Clamped = FMath::Clamp(Sample, -1.0f, 1.0f);
        const int16 Pcm = static_cast<int16>(FMath::RoundToInt(Clamped * 32767.0f));
        AppendBytes(&Pcm, sizeof(int16));
    }

    return FFileHelper::SaveArrayToFile(Bytes, *FilePath);
}
