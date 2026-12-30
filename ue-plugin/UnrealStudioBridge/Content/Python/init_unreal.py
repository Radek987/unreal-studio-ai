"""
Unreal Studio Bridge — UE 5.9 Editor Python Integration.
Automatically executed by PythonScriptPlugin on editor startup.
Adds a `Tools -> Unreal Studio` menu inside Unreal Editor 5.9 for:
  - Checking Studio Lock Gate / Pre-Compile status
  - Saving all dirty assets & pinging @director on the Studio Board
  - Taking a viewport screenshot and sending it straight to the Studio chat
  - Opening the Unreal Studio desktop app UI URL
"""
from __future__ import annotations

import json
import os
import urllib.error
import urllib.request
import webbrowser

import unreal

STUDIO_URL = os.environ.get("UNREAL_STUDIO_URL", "http://127.0.0.1:43100").rstrip("/")


def _request(path: str, method: str = "GET", payload: dict | None = None, timeout: float = 4.0) -> dict | None:
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    headers = {"Content-Type": "application/json"} if data is not None else {}
    req = urllib.request.Request(f"{STUDIO_URL}{path}", data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except (urllib.error.URLError, TimeoutError, ValueError) as exc:
        unreal.log_warning(f"[UnrealStudioBridge] Cannot reach {STUDIO_URL}{path}: {exc}")
        return None


def show_studio_status() -> None:
    data = _request("/api/snapshot")
    if not data:
        unreal.EditorDialog.show_message(
            "Unreal Studio Bridge",
            f"Studio neběží na {STUDIO_URL}.\nSpusť Unreal Studio.lnk na ploše.",
            unreal.AppMsgType.OK,
        )
        return
    locks = data.get("locks", [])
    compile_phase = data.get("compileGate", {}).get("phase", "idle")
    bots = data.get("bots", [])
    working = [f"@{b['id']} ({b.get('currentIntent', '')})" for b in bots if b.get("state") == "working"]
    msg = (
        f"Compile Gate: {compile_phase}\n"
        f"Active locks: {len(locks)}\n"
        f"Working bots: {', '.join(working) if working else 'none'}\n\n"
        "Lock list:\n"
        + ("\n".join(f"• {l['scope']}:{l['resource']} (@{l['ownerBotId']})" for l in locks) if locks else "• (none)")
    )
    unreal.EditorDialog.show_message("Unreal Studio Status", msg, unreal.AppMsgType.OK)


def save_all_and_ping_director() -> None:
    unreal.EditorLoadingAndSavingUtils.save_dirty_packages(True, True)
    proj = unreal.Paths.get_project_file_path()
    res = _request(
        "/api/board",
        method="POST",
        payload={
            "from": "ue-editor",
            "content": f"[UE 5.9] Saved all dirty packages in {os.path.basename(proj)}. Ready for @director / @cpp-dev.",
        },
    )
    if res:
        unreal.log("[UnrealStudioBridge] Saved all and notified @director.")
    else:
        unreal.log_warning("[UnrealStudioBridge] Saved all locally, but Studio bus was offline.")


def send_screenshot_to_studio() -> None:
    out_dir = os.path.join(unreal.Paths.project_saved_dir(), "UnrealStudio")
    os.makedirs(out_dir, exist_ok=True)
    shot_path = os.path.join(out_dir, "editor_viewport.png")
    unreal.AutomationLibrary.take_high_res_screenshot(1280, 720, shot_path)
    _request(
        "/api/board",
        method="POST",
        payload={
            "from": "ue-editor",
            "content": f"[VIEWPORT SCREENSHOT] Saved {shot_path} for @qa-playtest / @level-env.",
            "metadata": {"screenshotPath": shot_path},
        },
    )
    unreal.log(f"[UnrealStudioBridge] Queued screenshot to {shot_path}")


def notify_compile_ready() -> None:
    res = _request("/api/compile/ready", method="POST", payload={"botId": "bp-tech"})
    if res is not None:
        unreal.log("[UnrealStudioBridge] Marked UE Editor READY for Pre-Compile Gate.")


def open_studio_board() -> None:
    webbrowser.open(STUDIO_URL)


def _register_menu() -> None:
    menus = unreal.ToolMenus.get()
    main_menu = menus.find_menu("LevelEditor.MainMenu.Tools")
    if not main_menu:
        return

    section_name = "UnrealStudioBridgeSection"
    main_menu.add_section(section_name, "Unreal Studio")

    entries = [
        ("USB_Status", "Studio: Status & Zámky", "Zobrazí aktivní zámky, stav botů a Pre-Compile Gate", "show_studio_status()"),
        ("USB_SavePing", "Studio: Save All & Ping @director", "Uloží změny v UE 5.9 a dá vědět @directorovi", "save_all_and_ping_director()"),
        ("USB_Shot", "Studio: Screenshot → Board", "Uloží screenshot viewportu do Saved/UnrealStudio a pošle ho do studia", "send_screenshot_to_studio()"),
        ("USB_Ready", "Studio: Mark Ready for Compile", "Uvolní compile gate signál pro ostatní boty", "notify_compile_ready()"),
    ]

    for name, label, tooltip, py_cmd in entries:
        entry = unreal.ToolMenuEntry(
            name=name,
            type=unreal.MultiBlockType.MENU_ENTRY,
            insert_position=unreal.ToolMenuInsert("", unreal.ToolMenuInsertType.DEFAULT),
        )
        entry.set_label(label)
        entry.set_tool_tip(tooltip)
        entry.set_string_command(
            unreal.ToolMenuStringCommandType.PYTHON,
            "",
            f"import init_unreal as usb; usb.{py_cmd}",
        )
        main_menu.add_menu_entry(section_name, entry)

    menus.refresh_all_widgets()
    unreal.log("[UnrealStudioBridge] Registered Tools -> Unreal Studio menu.")


if __name__ == "__main__":
    _register_menu()
else:
    _register_menu()
