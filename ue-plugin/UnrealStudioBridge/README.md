# UnrealStudioBridge (UE 5.9 C++ + Python Plugin v0.2.0)

Native bridge plugin between **Unreal Editor 5.9** and **Unreal Studio** (`http://127.0.0.1:43100`).

## What's Inside

### C++ Editor Module (`Source/UnrealStudioBridge/`)
- **Dockable Slate Panel (`SUnrealStudioPanel`)** — live connection status, Compile Gate phase, active locks, recent Output Log errors, and one-click buttons for all bridge actions.
- **Toolbar Button (`Studio`)** in `LevelEditorToolBar.PlayToolBar` to open the panel directly.
- **Context Menus**:
  - Content Browser right-click → `Unreal Studio: Odeslat asset do chatu`
  - Level Viewport actor right-click → `Unreal Studio: Odeslat actor do chatu`
- **Native AudioMixer Submix Recorder (`FStudioSubmixRecorder`)** — records master submix output during PIE straight into `Saved/UnrealStudio/mission_capture_*.wav` (16-bit PCM) and automatically triggers `POST /api/audio/analyze` for `@sound-designer`.
- **Output Log Error Capture (`FStudioLogCapture`)** — keeps a rolling ring buffer of recent `Error`/`Fatal` log lines and sends them to `@cpp-dev` / `@bp-tech`.
- **5-second Non-Blocking Heartbeat (`FStudioHttpBridge`)** — posts active map, dirty package count, PIE status, audio recording status, selected actors/assets, and recent errors to `POST /api/ue/heartbeat` (exposed to AI bots via MCP tool `ue_get_editor_context`).

### Python Companion (`Content/Python/init_unreal.py`)
- Zero-compile fallback menu under `Tools -> Unreal Studio`.

## Install
Click **Install UE Plugin** inside Unreal Studio (**UE Project** tab), or copy `UnrealStudioBridge/` into `<YourProject>/Plugins/UnrealStudioBridge/`, then restart UE 5.9 (it will prompt to compile the C++ module once via UBT).
