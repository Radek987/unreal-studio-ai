import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { analyzeMissionWav } from './audioAnalyzer.js';
import type { ElevenLabsClient } from './elevenLabsClient.js';
import { generateUeErrorHint } from './errorHints.js';
import type { FreesoundClient } from './freesoundClient.js';
import type { KimodoClient } from './kimodoClient.js';
import type { LockGate } from './lockGate.js';
import type { MemoryCategory, MemoryStore } from './memoryStore.js';
import type { UeMcpGuardProxy } from './mcpProxy.js';
import type { NvidiaClient } from './nvidiaClient.js';
import type { StudioBus } from './studioBus.js';
import type { BotId, LockScope, ProjectIndex, StudioTask, UeEditorHeartbeat } from './types.js';

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

const execFileAsync = promisify(execFile);
const MCP_PROTOCOL_VERSION = '2025-03-26';
const PYTHON3_COMMAND_RE = /^(\s*)(?:&\s*)?python3(?:\.exe)?(?=\s|$)/i;

export function normalizePython3Command(command: string, executablePath: string): string | null {
  const match = command.match(PYTHON3_COMMAND_RE);
  if (!match) return null;
  const quotedExecutable = `'${executablePath.replaceAll("'", "''")}'`;
  return `${match[1]}& ${quotedExecutable}${command.slice(match[0].length)}`;
}

export function getPythonLauncherAdvice(command: string, errorText: string): string | null {
  const invokesPython = /(?:^|[\s;&|])(?:python(?:3)?(?:\.exe)?|py(?:\.exe)?)(?=\s|$)/i.test(command);
  const launcherNotFound =
    /python nebyl nalezen|python was not found|(?:python(?:3)?|py)(?:\.exe)?\s*:\s*the term.*not recognized|(?:python(?:3)?|py)(?:\.exe)?.{0,80}(?:not found|not recognized|could not be found)|(?:not found|not recognized).{0,80}(?:python(?:3)?|py)/i.test(errorText);
  if (!invokesPython || !launcherNotFound) return null;
  return 'Python 3 could not be launched. On Windows, use `python` or `py -3`; `python3` may resolve to a broken Microsoft Store WindowsApps alias. Check with `python -c "import sys; print(sys.executable)"` or `py -3 -c "import sys; print(sys.executable)". If neither works, ask the user to install or configure Python; do not install it or change PATH automatically.';
}

export const STUDIO_TOOLS = [
  {
    name: 'studio_status',
    description:
      'Get live virtual studio overview: all bots, their states/intents, active resource locks, compile gate phase, active tasks, and recent board messages.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'studio_update_state',
    description: 'Update your live bot status and current intent so teammates know what you are doing.',
    inputSchema: {
      type: 'object',
      properties: {
        state: { type: 'string', enum: ['idle', 'working', 'waiting', 'paused', 'error'] },
        intent: { type: 'string', description: 'Short summary of what you are currently modifying/investigating' },
        activeTaskId: { type: 'string', description: 'Optional task ID (e.g. T-AB12C)' },
      },
      required: ['state'],
    },
  },
  {
    name: 'studio_post_message',
    description:
      'Post a message to the shared studio board (Grok Bot style). Use @bot-id (e.g. @cpp-dev, @level-env, @blender-artist, @all) to notify teammates.',
    inputSchema: {
      type: 'object',
      properties: {
        content: { type: 'string' },
        channel: { type: 'string', enum: ['studio', 'dm', 'compile'], default: 'studio' },
        to: { type: 'string', description: 'Target bot id or "all"' },
      },
      required: ['content'],
    },
  },
  {
    name: 'studio_read_messages',
    description: 'Read recent studio board messages, optionally filtered to messages mentioning you.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'number', default: 40 },
        onlyMentionsForMe: { type: 'boolean', default: false },
      },
    },
  },
  {
    name: 'studio_lock_acquire',
    description:
      'Acquire a resource lock before mutating a UE asset, file, level (global-editor), PIE session, or Blender scene. Prevents bots from overwriting each other or crashing UE.',
    inputSchema: {
      type: 'object',
      properties: {
        scope: {
          type: 'string',
          enum: ['asset', 'file', 'global-editor', 'pie', 'blender-scene', 'kimodo-gpu'],
        },
        resource: {
          type: 'string',
          description: 'Asset path (e.g. /Game/Characters/BP_Hero), file path, or "blender:scene"',
        },
        reason: { type: 'string', description: 'Why you need this lock' },
        ttlSeconds: { type: 'number', default: 300 },
      },
      required: ['scope', 'resource', 'reason'],
    },
  },
  {
    name: 'studio_lock_release',
    description: 'Release one of your resource locks (or all of them when omitted).',
    inputSchema: {
      type: 'object',
      properties: {
        scope: { type: 'string', enum: ['asset', 'file', 'global-editor', 'pie', 'compile', 'blender-scene', 'kimodo-gpu'] },
        resource: { type: 'string' },
      },
    },
  },
  {
    name: 'studio_lock_list',
    description: 'List all currently active locks across UE 5.9 and Blender.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'studio_request_compile',
    description:
      'MANDATORY Pre-Compile Gate before LiveCoding compile or UBT build. Notifies active UE bots, waits for them to finish/mark ready, and acquires an exclusive compile lock.',
    inputSchema: {
      type: 'object',
      properties: {
        reason: { type: 'string', description: 'What C++/BP changes are being compiled' },
        waitTimeoutSeconds: { type: 'number', default: 12 },
      },
      required: ['reason'],
    },
  },
  {
    name: 'studio_finish_compile',
    description: 'Finish compile and release the exclusive compile lock, broadcasting success or failure to all bots.',
    inputSchema: {
      type: 'object',
      properties: {
        success: { type: 'boolean' },
        output: { type: 'string' },
        error: { type: 'string' },
      },
      required: ['success'],
    },
  },
  {
    name: 'studio_mark_ready_for_compile',
    description: 'Signal to the Pre-Compile Gate that you have saved your work and are ready for another bot to compile.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'studio_task_list',
    description: 'List studio tasks and their assignees/dependencies.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'studio_task_create',
    description: 'Create a tracked studio task and optionally assign it to a specialist bot (and optionally choose the best model/mode for that bot).',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        description: { type: 'string' },
        assignee: { type: 'string', description: 'Bot id: cpp-dev, bp-tech, blender-artist, motion-ai, level-env, qa-playtest, director' },
        model: { type: 'string', description: 'Optional model ID to assign to the bot for this task (e.g. codex/gpt-6.3-astra, claude-code/sonnet, nvidia/nemotron-3-ultra-550b-a55b, opencode/deepseek-v4.1-flash-free)' },
        mode: { type: 'string', enum: ['plan', 'full'], description: 'Optional execution mode: plan (read-only) or full (agent)' },
        priority: { type: 'string', enum: ['low', 'normal', 'high', 'critical'], default: 'normal' },
        dependsOn: { type: 'array', items: { type: 'string' } },
        assetsTouched: { type: 'array', items: { type: 'string' } },
      },
      required: ['title'],
    },
  },
  {
    name: 'studio_assign_bot_model',
    description:
      'Switch which AI model and mode (plan or full agent) a specialist bot should use — ideal for Director delegating coding, vision, or fast tasks to the best model.',
    inputSchema: {
      type: 'object',
      properties: {
        targetBotId: { type: 'string', description: 'Bot id to configure (e.g. cpp-dev, qa-playtest, bp-tech, blender-artist, motion-ai, level-env)' },
        model: { type: 'string', description: 'Model ID from the studio catalog' },
        mode: { type: 'string', enum: ['plan', 'full'], description: 'Optional permission mode' },
        reason: { type: 'string', description: 'Short reason why this model fits the task' },
      },
      required: ['targetBotId', 'model'],
    },
  },
  {
    name: 'studio_task_update',
    description: 'Update task status, assignee, or touched assets.',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string' },
        status: { type: 'string', enum: ['backlog', 'in_progress', 'blocked', 'review', 'done'] },
        assignee: { type: 'string' },
        assetsTouched: { type: 'array', items: { type: 'string' } },
      },
      required: ['taskId'],
    },
  },
  {
    name: 'studio_ue_python_hint',
    description: 'Analyze a failed UE 5.9 Python traceback/error and return concrete UE API hints (HU03-style).',
    inputSchema: {
      type: 'object',
      properties: {
        errorText: { type: 'string' },
      },
      required: ['errorText'],
    },
  },
  {
    name: 'ue_list_installed_toolsets',
    description:
      'List all native UE 5.9 Toolset plugins installed on this PC (Engine/Plugins/Experimental/Toolsets) so bots know the complete UE 5.9 surface.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'kimodo_status',
    description: 'Check local Kimodo motion server (localhost:8094): reachability, available motion models, and text quantizations.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'kimodo_list_animations',
    description: 'List generated Kimodo animations and their status (queued, running, ready, failed).',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'kimodo_generate_motion',
    description:
      'Queue a text-to-motion animation job on local Kimodo (localhost:8094). Serializes Vulkan access using the kimodo-gpu lock.',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'Motion description (e.g. "a warrior walks forward and swings a sword")' },
        frames: { type: 'number', description: '60..150 frames at 30 FPS', default: 120 },
        steps: { type: 'number', description: 'Diffusion steps (default 100)', default: 100 },
        seed: { type: 'number', default: 0 },
        model: { type: 'string', description: 'e.g. soma-rp-v1.1, soma-seed-v1.1, smplx-rp-v1, g1-rp-v1', default: 'soma-rp-v1.1' },
        textQuantization: { type: 'string', default: 'q8_0' },
        transitionFrames: { type: 'number', default: 5 },
      },
      required: ['prompt'],
    },
  },
  {
    name: 'kimodo_download_glb',
    description: 'Download a ready Kimodo animation as 30 FPS skeleton .glb into the UE project Imports/Kimodo folder.',
    inputSchema: {
      type: 'object',
      properties: {
        animationId: { type: 'string' },
        outputDir: { type: 'string', description: 'Optional target directory override' },
      },
      required: ['animationId'],
    },
  },
  {
    name: 'nvidia_generate_image',
    description:
      'Generate concept art, UI icon, or texture reference PNG using free NVIDIA Build Visual GenAI endpoint (FLUX / SD3).',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string' },
        modelId: { type: 'string', enum: ['flux.2-klein-4b', 'flux.1-schnell', 'flux.1-dev', 'sd3-medium'], default: 'flux.1-schnell' },
        width: { type: 'number', default: 1024 },
        height: { type: 'number', default: 1024 },
      },
      required: ['prompt'],
    },
  },
  {
    name: 'nvidia_generate_3d',
    description:
      'Generate a 3D .glb mesh from text or image using free NVIDIA Build Microsoft TRELLIS endpoint and notify @blender-artist / @level-env.',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string' },
        seed: { type: 'number', default: 0 },
      },
      required: ['prompt'],
    },
  },
  {
    name: 'elevenlabs_generate_sfx',
    description: 'Generate a game sound effect (.mp3) via ElevenLabs and save it into UE Content/Imports/Audio/SFX.',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'e.g. "heavy medieval wooden door creaking open"' },
        durationSeconds: { type: 'number', default: 2.5 },
      },
      required: ['prompt'],
    },
  },
  {
    name: 'elevenlabs_generate_tts',
    description: 'Generate NPC dialogue voiceover (.mp3) via ElevenLabs multilingual v2 and save into UE Content/Imports/Audio/Voice.',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string' },
        voiceId: { type: 'string', description: 'Optional ElevenLabs voice ID' },
      },
      required: ['text'],
    },
  },
  {
    name: 'freesound_search_sfx',
    description: 'Search free/CC0 sound effects on Freesound.org (great fallback when ElevenLabs credits are low).',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        limit: { type: 'number', default: 6 },
      },
      required: ['query'],
    },
  },
  {
    name: 'freesound_download_sfx',
    description: 'Download a Freesound SFX preview (.mp3) into UE Content/Imports/Audio/SFX.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'number' },
        name: { type: 'string' },
        previewUrl: { type: 'string' },
      },
      required: ['id', 'name', 'previewUrl'],
    },
  },
  {
    name: 'analyze_mission_audio',
    description:
      'Analyze a full mission playthrough PCM .wav recording: detects awkward dead-silence segments, loud action peaks, clipping, overall RMS/peak loudness, and generates soundscape recommendations for @sound-designer.',
    inputSchema: {
      type: 'object',
      properties: {
        filePath: { type: 'string', description: 'Absolute path to a PCM .wav file (inside UE project or studio data dir)' },
        silenceThresholdDb: { type: 'number', description: 'Silence threshold in dBFS (default -45)', default: -45 },
        minSilenceSec: { type: 'number', description: 'Minimum awkward silence duration in seconds (default 2.0)', default: 2.0 },
      },
      required: ['filePath'],
    },
  },
  {
    name: 'ue_get_editor_context',
    description:
      'Read live telemetry from the UE 5.9 C++ UnrealStudioBridge plugin: active map, dirty package count, PIE status, AudioMixer mission recording status, currently selected actors/assets, and recent Output Log errors.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'fs_list_dir',
    description:
      'List files and directories on the local PC. Relative paths resolve against the active UE 5.9 project directory.',
    inputSchema: {
      type: 'object',
      properties: {
        dirPath: { type: 'string', description: 'Absolute or project-relative directory path (default: UE project root)' },
        maxDepth: { type: 'number', description: 'Recursion depth (1-4, default 2)', default: 2 },
        maxEntries: { type: 'number', description: 'Maximum entries to return (default 150)', default: 150 },
      },
    },
  },
  {
    name: 'fs_read_file',
    description:
      'Read a text file from the local PC (C++ headers/sources, configs, logs, JSON, Python, scripts). Relative paths resolve against the active UE 5.9 project directory.',
    inputSchema: {
      type: 'object',
      properties: {
        filePath: { type: 'string', description: 'Absolute or project-relative path to the file' },
        startLine: { type: 'number', description: 'Optional 1-based start line' },
        endLine: { type: 'number', description: 'Optional 1-based end line (inclusive)' },
      },
      required: ['filePath'],
    },
  },
  {
    name: 'fs_search_text',
    description:
      'Search for a text or regex pattern inside text files on the local PC (skips Binaries, Intermediate, Saved, .git, node_modules).',
    inputSchema: {
      type: 'object',
      properties: {
        dirPath: { type: 'string', description: 'Directory to search (default: UE project root)' },
        query: { type: 'string', description: 'Substring or regex pattern' },
        maxMatches: { type: 'number', description: 'Max matching lines (default 60)', default: 60 },
      },
      required: ['query'],
    },
  },
  {
    name: 'fs_write_file',
    description:
      'Create or overwrite a text file on the local PC (creates parent directories automatically). AGENT mode only — acquire a lock if modifying shared project files.',
    inputSchema: {
      type: 'object',
      properties: {
        filePath: { type: 'string', description: 'Absolute or project-relative file path' },
        content: { type: 'string', description: 'Full file contents' },
      },
      required: ['filePath', 'content'],
    },
  },
  {
    name: 'fs_edit_file',
    description:
      'Replace an exact text block inside an existing file on the local PC. AGENT mode only.',
    inputSchema: {
      type: 'object',
      properties: {
        filePath: { type: 'string', description: 'Absolute or project-relative file path' },
        target: { type: 'string', description: 'Exact existing text to replace' },
        replacement: { type: 'string', description: 'Replacement text' },
      },
      required: ['filePath', 'target', 'replacement'],
    },
  },
  {
    name: 'ue_list_toolsets',
    description:
      'PRIMARY UE 5.9 MCP TOOL: List all live toolsets (1000+ native tools) registered in the running Unreal Editor 5.9 instance (http://127.0.0.1:8000/mcp). ALWAYS use this instead of writing Python/PowerShell scripts or launching UnrealEditor.exe.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'ue_describe_toolsets',
    description:
      'PRIMARY UE 5.9 MCP TOOL: Get the tool names and summaries inside one or more UE 5.9 toolsets (e.g. ["EditorToolset", "BlueprintToolsets", "PCGToolset", "MetaSoundToolset"]).',
    inputSchema: {
      type: 'object',
      properties: {
        toolset_names: {
          type: 'array',
          items: { type: 'string' },
          description: 'List of toolset names returned by ue_list_toolsets',
        },
      },
      required: ['toolset_names'],
    },
  },
  {
    name: 'ue_describe_tools',
    description:
      'PRIMARY UE 5.9 MCP TOOL: Inspect the exact JSON parameter schema of specific UE 5.9 tools before calling them via ue_call_tool.',
    inputSchema: {
      type: 'object',
      properties: {
        tool_names: {
          type: 'array',
          items: { type: 'string' },
          description: 'Fully qualified or bare tool names returned by ue_describe_toolsets',
        },
      },
      required: ['tool_names'],
    },
  },
  {
    name: 'ue_call_tool',
    description:
      'PRIMARY UE 5.9 MCP TOOL: Execute ANY of the 1000+ native UE 5.9 editor tools inside the SINGLE already-running Unreal Editor window (guarded by LockGate). NEVER launch UnrealEditor.exe from shell_exec!',
    inputSchema: {
      type: 'object',
      properties: {
        tool_name: { type: 'string', description: 'Exact UE 5.9 MCP tool name from ue_describe_tools' },
        toolset_name: { type: 'string', description: 'Optional toolset prefix, for example EditorToolset.LevelToolset' },
        arguments: { type: 'object', description: 'Arguments matching the tool schema', default: {} },
      },
      required: ['tool_name'],
    },
  },
  {
    name: 'studio_propose_options',
    description:
      'Present 2-5 clickable variant buttons to the user directly inside the chat UI so they can pick a direction in one click (architecture choice, visual style, audio plan, asset variant, next step).',
    inputSchema: {
      type: 'object',
      properties: {
        question: { type: 'string', description: 'Short question or decision title' },
        context: { type: 'string', description: 'Optional one-line context' },
        options: {
          type: 'array',
          description: '2-5 selectable options',
          items: {
            type: 'object',
            properties: {
              label: { type: 'string', description: 'Button label (short & clear)' },
              description: { type: 'string', description: 'Optional trade-off or detail' },
              recommended: { type: 'boolean', description: 'Highlight as recommended' },
            },
            required: ['label'],
          },
        },
      },
      required: ['question', 'options'],
    },
  },
  {
    name: 'memory_save',
    description:
      'Save a durable fact, architecture decision, C++/BP convention, bugfix, asset path, or user preference into persistent Studio Memory (shared across Codex, Claude, NVIDIA, OpenRouter & Ollama). Survives restarts and chat clears.',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Short unique title (updating same title overwrites it)' },
        content: { type: 'string', description: 'Concise factual content worth remembering long-term' },
        scope: { type: 'string', description: '"studio" (shared by all bots, default) or your own botId' },
        category: {
          type: 'string',
          enum: ['architecture', 'convention', 'decision', 'bugfix', 'asset', 'preference', 'lesson'],
          default: 'lesson',
        },
        tags: { type: 'array', items: { type: 'string' } },
        pinned: { type: 'boolean', description: 'Pin critical rules so they are always injected first' },
      },
      required: ['title', 'content'],
    },
  },
  {
    name: 'memory_search',
    description: 'Search persistent Studio Memory (shared + your own bot memories) by keyword, tag, or category.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        limit: { type: 'number', default: 15 },
      },
      required: ['query'],
    },
  },
  {
    name: 'memory_list',
    description: 'List pinned and recent persistent Studio Memories.',
    inputSchema: {
      type: 'object',
      properties: {
        category: {
          type: 'string',
          enum: ['architecture', 'convention', 'decision', 'bugfix', 'asset', 'preference', 'lesson'],
        },
        limit: { type: 'number', default: 30 },
      },
    },
  },
  {
    name: 'memory_delete',
    description: 'Delete an outdated or incorrect memory entry by its ID (e.g. M-A1B2C3) or exact title.',
    inputSchema: {
      type: 'object',
      properties: {
        idOrTitle: { type: 'string' },
      },
      required: ['idOrTitle'],
    },
  },
  {
    name: 'shell_exec',
    description:
      'Run a PowerShell command on the local Windows PC (git, file checks, Python project/file work, and other non-UE scripts). For Python 3 use `python` or `py -3`, not `python3` (which may resolve to a broken Microsoft Store WindowsApps alias); detect the interpreter with `python -c "import sys; print(sys.executable)"` or `py -3 -c "import sys; print(sys.executable)"` and use that path for later scripts. If neither works, report it and ask the user to install/configure Python; do not install it or change PATH. AGENT mode only. BLOCKED from launching UnrealEditor.exe / UnrealEditor-Cmd.exe — always control the single live editor via ue_list_toolsets / ue_describe_toolsets / ue_describe_tools / ue_call_tool.',
    inputSchema: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'PowerShell command line to execute' },
        cwd: { type: 'string', description: 'Working directory (default: active UE 5.9 project root)' },
        timeoutSeconds: { type: 'number', description: 'Timeout in seconds (default 30, max 120)', default: 30 },
      },
      required: ['command'],
    },
  },
] as const;

export class StudioMcpServer {
  private bus: StudioBus;
  private lockGate: LockGate;
  private getProjectIndex: () => ProjectIndex | null;
  private kimodo?: KimodoClient;
  private getDefaultKimodoDir?: () => string;
  private nvidia?: NvidiaClient;
  private elevenLabs?: ElevenLabsClient;
  private freesound?: FreesoundClient;
  private getEditorHeartbeat?: () => UeEditorHeartbeat | null;
  private ueProxy?: UeMcpGuardProxy;
  private memoryStore?: MemoryStore;
  private onTaskAssigned?: (task: StudioTask, creatorBotId: BotId) => void;

  constructor(
    bus: StudioBus,
    lockGate: LockGate,
    getProjectIndex: () => ProjectIndex | null,
    kimodo?: KimodoClient,
    getDefaultKimodoDir?: () => string,
    nvidia?: NvidiaClient,
    elevenLabs?: ElevenLabsClient,
    freesound?: FreesoundClient,
    getEditorHeartbeat?: () => UeEditorHeartbeat | null,
    ueProxy?: UeMcpGuardProxy,
    memoryStore?: MemoryStore,
    onTaskAssigned?: (task: StudioTask, creatorBotId: BotId) => void,
  ) {
    this.bus = bus;
    this.lockGate = lockGate;
    this.getProjectIndex = getProjectIndex;
    this.kimodo = kimodo;
    this.getDefaultKimodoDir = getDefaultKimodoDir;
    this.nvidia = nvidia;
    this.elevenLabs = elevenLabs;
    this.freesound = freesound;
    this.getEditorHeartbeat = getEditorHeartbeat;
    this.ueProxy = ueProxy;
    this.memoryStore = memoryStore;
    this.onTaskAssigned = onTaskAssigned;
  }

  async handleJsonRpc(botId: BotId, rawBody: unknown): Promise<{ status: number; body: unknown }> {
    const req = rawBody as JsonRpcRequest;
    if (!req || typeof req !== 'object' || !req.method) {
      return {
        status: 400,
        body: { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid JSON-RPC request' } },
      };
    }

    // Notification (no id)
    if (req.id === undefined || req.id === null) {
      return { status: 202, body: null };
    }

    try {
      if (req.method === 'initialize') {
        return {
          status: 200,
          body: {
            jsonrpc: '2.0',
            id: req.id,
            result: {
              protocolVersion: MCP_PROTOCOL_VERSION,
              capabilities: { tools: {} },
              serverInfo: {
                name: 'unreal-studio-bus',
                version: '1.0.0',
              },
              instructions: `You are connected as bot '${botId}' to the Unreal Studio coordination bus. Always check studio_status and acquire locks before mutating UE/Blender, and use studio_request_compile before compiling.`,
            },
          },
        };
      }

      if (req.method === 'ping') {
        return { status: 200, body: { jsonrpc: '2.0', id: req.id, result: {} } };
      }

      if (req.method === 'tools/list') {
        return {
          status: 200,
          body: {
            jsonrpc: '2.0',
            id: req.id,
            result: { tools: STUDIO_TOOLS },
          },
        };
      }

      if (req.method === 'tools/call') {
        const params = (req.params ?? {}) as { name?: string; arguments?: Record<string, unknown> };
        const toolName = String(params.name ?? '');
        const args = (params.arguments ?? {}) as Record<string, unknown>;
        const start = Date.now();
        const result = await this.executeTool(botId, toolName, args);
        this.bus.recordMcpLog({
          botId,
          target: 'studio',
          method: 'tools/call',
          toolName,
          status: result.isError ? 'error' : 'ok',
          durationMs: Date.now() - start,
          summary: result.summary,
          error: result.isError ? result.summary : undefined,
        });
        return {
          status: 200,
          body: {
            jsonrpc: '2.0',
            id: req.id,
            result: {
              content: [{ type: 'text', text: JSON.stringify(result.data, null, 2) }],
              isError: Boolean(result.isError),
            },
          },
        };
      }

      return {
        status: 200,
        body: {
          jsonrpc: '2.0',
          id: req.id,
          error: { code: -32601, message: `Method not found: ${req.method}` },
        },
      };
    } catch (err) {
      return {
        status: 200,
        body: {
          jsonrpc: '2.0',
          id: req.id,
          error: { code: -32603, message: err instanceof Error ? err.message : String(err) },
        },
      };
    }
  }

  private async executeTool(
    botId: BotId,
    toolName: string,
    args: Record<string, unknown>,
  ): Promise<{ data: unknown; summary: string; isError?: boolean }> {
    switch (toolName) {
      case 'studio_status': {
        const proj = this.getProjectIndex();
        return {
          summary: 'Checked studio status',
          data: {
            you: botId,
            bots: this.bus.listBots().map((b) => ({
              id: b.id,
              name: b.name,
              state: b.state,
              intent: b.currentIntent,
              model: b.model,
              activeTaskId: b.activeTaskId,
            })),
            locks: this.lockGate.listLocks(),
            compileGate: this.lockGate.getCompileStatus(),
            activeTasks: this.bus.listTasks().filter((t) => t.status !== 'done').slice(0, 20),
            recentMessages: this.bus.readMessages({ limit: 15 }),
            project: proj
              ? {
                  uprojectFile: proj.uprojectFile,
                  engineAssociation: proj.engineAssociation,
                  totalAssets: proj.totalAssets,
                  totalCppFiles: proj.totalCppFiles,
                  hasNativeMcpPluginHint: proj.hasNativeMcpPluginHint,
                }
              : null,
          },
        };
      }

      case 'studio_update_state': {
        const state = (args.state as BotProfileState) ?? 'working';
        const bot = this.bus.setBotState(
          botId,
          state,
          typeof args.intent === 'string' ? args.intent : undefined,
          typeof args.activeTaskId === 'string' ? args.activeTaskId : undefined,
        );
        return {
          summary: `State -> ${state}${args.intent ? `: ${String(args.intent)}` : ''}`,
          data: bot ?? { id: botId, state },
        };
      }

      case 'studio_post_message': {
        const content = String(args.content ?? '').trim();
        if (!content) return { isError: true, summary: 'Empty content', data: { error: 'content is required' } };
        const msg = this.bus.postMessage({
          from: botId,
          content,
          channel: (args.channel as 'studio' | 'dm' | 'compile') ?? 'studio',
          to: typeof args.to === 'string' ? args.to : undefined,
        });
        return { summary: `Posted message (${msg.mentions.join(', ') || 'board'})`, data: msg };
      }

      case 'studio_read_messages': {
        const limit = typeof args.limit === 'number' ? Math.min(Math.max(args.limit, 1), 200) : 40;
        const onlyMentionsForMe = Boolean(args.onlyMentionsForMe);
        const messages = this.bus.readMessages({
          limit,
          mentionFor: onlyMentionsForMe ? botId : undefined,
        });
        return { summary: `Read ${messages.length} messages`, data: { messages } };
      }

      case 'studio_lock_acquire': {
        const scope = args.scope as LockScope;
        const resource = String(args.resource ?? '');
        const reason = String(args.reason ?? '');
        const ttlMs = typeof args.ttlSeconds === 'number' ? args.ttlSeconds * 1000 : undefined;
        const res = this.lockGate.acquire(botId, scope, resource, reason, ttlMs);
        return {
          isError: !res.ok,
          summary: res.ok ? `Locked ${scope}:${res.lock?.resource}` : `Lock conflict with @${res.conflict?.heldBy}`,
          data: res,
        };
      }

      case 'studio_lock_release': {
        const removed = this.lockGate.release(
          botId,
          typeof args.scope === 'string' ? (args.scope as LockScope) : undefined,
          typeof args.resource === 'string' ? args.resource : undefined,
        );
        return { summary: `Released ${removed} lock(s)`, data: { released: removed } };
      }

      case 'studio_lock_list': {
        const locks = this.lockGate.listLocks();
        return { summary: `${locks.length} active lock(s)`, data: { locks } };
      }

      case 'studio_request_compile': {
        const reason = String(args.reason ?? 'Compile requested');
        const waitTimeoutMs = typeof args.waitTimeoutSeconds === 'number' ? args.waitTimeoutSeconds * 1000 : 12000;
        const res = await this.lockGate.requestCompile({
          requestedBy: botId,
          reason,
          activeUeBots: this.bus.getActiveUeBots(),
          waitTimeoutMs,
        });
        return {
          isError: !res.allowed,
          summary: res.allowed ? `Compile lock acquired (${reason})` : `Compile blocked (${res.blockers.length} blocker(s))`,
          data: res,
        };
      }

      case 'studio_finish_compile': {
        const status = this.lockGate.finishCompile(
          botId,
          Boolean(args.success),
          typeof args.output === 'string' ? args.output : undefined,
          typeof args.error === 'string' ? args.error : undefined,
        );
        return { summary: `Compile finished (${args.success ? 'OK' : 'FAIL'})`, data: status };
      }

      case 'studio_mark_ready_for_compile': {
        this.lockGate.release(botId, 'asset');
        this.lockGate.release(botId, 'global-editor');
        this.lockGate.release(botId, 'pie');
        const status = this.lockGate.markBotReadyForCompile(botId);
        this.bus.postMessage({
          from: botId,
          channel: 'compile',
          content: `READY for compile (released my UE locks).`,
        });
        return { summary: 'Marked ready for compile', data: status };
      }

      case 'studio_task_list': {
        const tasks = this.bus.listTasks();
        return { summary: `${tasks.length} task(s)`, data: { tasks } };
      }

      case 'studio_task_create': {
        const assignee = typeof args.assignee === 'string' ? args.assignee : null;
        if (assignee && (typeof args.model === 'string' || args.mode === 'plan' || args.mode === 'full')) {
          const patch: { model?: string; permissionMode?: 'plan' | 'full' } = {};
          if (typeof args.model === 'string' && args.model.trim()) patch.model = args.model.trim();
          if (args.mode === 'plan' || args.mode === 'full') patch.permissionMode = args.mode;
          this.bus.updateBot(assignee, patch);
        }
        const task = this.bus.createTask({
          title: String(args.title ?? ''),
          description: typeof args.description === 'string' ? args.description : '',
          assignee,
          createdBy: botId,
          priority: (args.priority as StudioTask['priority']) ?? 'normal',
          dependsOn: Array.isArray(args.dependsOn) ? args.dependsOn.map(String) : [],
          assetsTouched: Array.isArray(args.assetsTouched) ? args.assetsTouched.map(String) : [],
        });
        if (assignee && assignee !== botId && this.onTaskAssigned) {
          this.onTaskAssigned(task, botId);
        }
        return { summary: `Created ${task.id}: ${task.title}`, data: task };
      }

      case 'studio_propose_options': {
        const question = String(args.question ?? '').trim();
        const rawOptions = Array.isArray(args.options) ? args.options : [];
        const options = rawOptions
          .slice(0, 6)
          .map((o) => {
            const obj = (o && typeof o === 'object' ? o : {}) as Record<string, unknown>;
            return {
              label: String(obj.label ?? '').trim(),
              description: typeof obj.description === 'string' ? obj.description.trim() : undefined,
              recommended: Boolean(obj.recommended),
            };
          })
          .filter((o) => o.label.length > 0);
        if (!question || options.length === 0) {
          return { isError: true, summary: 'question and options required', data: { error: 'Provide question and at least one option.' } };
        }
        const payload = {
          question,
          context: typeof args.context === 'string' ? args.context.trim() : undefined,
          options,
        };
        this.bus.addChatMessage({
          botId,
          role: 'tool',
          toolName: 'Proposal',
          toolStatus: 'ok',
          content: JSON.stringify(payload),
        });
        return { summary: `Presented ${options.length} clickable options to user`, data: { ok: true, ...payload } };
      }

      case 'studio_assign_bot_model': {
        const targetId = String(args.targetBotId ?? '').trim();
        const model = String(args.model ?? '').trim();
        const target = this.bus.getBot(targetId);
        if (!target) {
          return { isError: true, summary: 'Bot not found', data: { error: `Unknown bot: ${targetId}` } };
        }
        const patch: { model: string; permissionMode?: 'plan' | 'full' } = { model };
        if (args.mode === 'plan' || args.mode === 'full') {
          patch.permissionMode = args.mode;
        }
        const updated = this.bus.updateBot(targetId, patch);
        const reason = typeof args.reason === 'string' && args.reason.trim() ? ` — ${args.reason.trim()}` : '';
        this.bus.postMessage({
          from: botId,
          channel: 'studio',
          mentions: [targetId],
          content: `[MODEL SWITCH] Assigned @${targetId} -> \`${model}\`${patch.permissionMode ? ` (${patch.permissionMode})` : ''}${reason}`,
        });
        return { summary: `@${targetId} -> ${model}`, data: updated };
      }

      case 'studio_task_update': {
        const updated = this.bus.updateTask(
          String(args.taskId ?? ''),
          {
            status: typeof args.status === 'string' ? (args.status as StudioTask['status']) : undefined,
            assignee: typeof args.assignee === 'string' ? args.assignee : undefined,
            assetsTouched: Array.isArray(args.assetsTouched) ? args.assetsTouched.map(String) : undefined,
          },
          botId,
        );
        if (!updated) {
          return { isError: true, summary: 'Task not found', data: { error: `Unknown taskId: ${String(args.taskId)}` } };
        }
        return { summary: `Updated ${updated.id} -> ${updated.status}`, data: updated };
      }

      case 'studio_ue_python_hint': {
        const errorText = String(args.errorText ?? '');
        const hint = generateUeErrorHint(errorText);
        return {
          summary: hint ? 'Generated UE Python hint' : 'No matching hint rule',
          data: { hint: hint ?? 'No specific hint matched. Try inspecting the target class via dir() or UE 5.9 describe_toolsets.' },
        };
      }

      case 'ue_list_installed_toolsets': {
        const dir = 'C:\\Program Files\\Epic Games\\UE_5.9\\Engine\\Plugins\\Experimental\\Toolsets';
        if (!fs.existsSync(dir)) {
          return { isError: true, summary: 'UE 5.9 Toolsets dir not found', data: { dir, toolsets: [] } };
        }
        const toolsets = fs
          .readdirSync(dir, { withFileTypes: true })
          .filter((e) => e.isDirectory())
          .map((e) => e.name)
          .sort();
        return {
          summary: `${toolsets.length} UE 5.9 Toolsets installed`,
          data: { engineDir: dir, count: toolsets.length, toolsets },
        };
      }

      case 'kimodo_status': {
        if (!this.kimodo) {
          return { isError: true, summary: 'Kimodo not configured', data: { error: 'Kimodo client not attached.' } };
        }
        const status = await this.kimodo.probe();
        return {
          isError: !status.reachable,
          summary: status.reachable ? `Kimodo online (${status.availableModels?.length ?? 0} model(s))` : `Kimodo offline: ${status.error}`,
          data: status,
        };
      }

      case 'kimodo_list_animations': {
        if (!this.kimodo) {
          return { isError: true, summary: 'Kimodo not configured', data: { error: 'Kimodo client not attached.' } };
        }
        const animations = await this.kimodo.listAnimations();
        return { summary: `${animations.length} Kimodo animation(s)`, data: { animations } };
      }

      case 'kimodo_generate_motion': {
        if (!this.kimodo) {
          return { isError: true, summary: 'Kimodo not configured', data: { error: 'Kimodo client not attached.' } };
        }
        const lock = this.lockGate.acquire(botId, 'kimodo-gpu', 'kimodo:vulkan', String(args.prompt ?? 'motion generation').slice(0, 60));
        if (!lock.ok) {
          return { isError: true, summary: `Kimodo GPU busy (@${lock.conflict?.heldBy})`, data: lock.conflict };
        }
        try {
          const anim = await this.kimodo.generate({
            prompt: String(args.prompt ?? ''),
            frames: typeof args.frames === 'number' ? args.frames : 120,
            steps: typeof args.steps === 'number' ? args.steps : 100,
            seed: typeof args.seed === 'number' ? args.seed : 0,
            model: typeof args.model === 'string' ? args.model : 'soma-rp-v1.1',
            textQuantization: typeof args.textQuantization === 'string' ? args.textQuantization : 'q8_0',
            transitionFrames: typeof args.transitionFrames === 'number' ? args.transitionFrames : 5,
          });
          this.bus.postMessage({
            from: botId,
            channel: 'studio',
            mentions: ['blender-artist'],
            content: `[KIMODO] Queued motion ${anim.id} (${anim.model}, ${anim.frames}f): "${anim.prompt}".`,
          });
          return { summary: `Queued Kimodo ${anim.id} (${anim.status})`, data: anim };
        } finally {
          this.lockGate.release(botId, 'kimodo-gpu', 'kimodo:vulkan');
        }
      }

      case 'kimodo_download_glb': {
        if (!this.kimodo) {
          return { isError: true, summary: 'Kimodo not configured', data: { error: 'Kimodo client not attached.' } };
        }
        const project = this.getProjectIndex();
        const fallbackDir = this.getDefaultKimodoDir?.() ?? path.join(process.cwd(), 'kimodo-exports');
        const targetDir =
          typeof args.outputDir === 'string' && args.outputDir.trim()
            ? args.outputDir.trim()
            : project?.projectPath
              ? path.join(project.projectPath, 'Content', 'Imports', 'Kimodo')
              : fallbackDir;
        const saved = await this.kimodo.downloadGlb(String(args.animationId ?? ''), targetDir);
        this.bus.postMessage({
          from: botId,
          channel: 'studio',
          mentions: ['blender-artist', 'bp-tech'],
          content: `[KIMODO GLB READY] Saved to ${saved.path} (${saved.bytes} bytes). Ready for retargeting / AnimBlueprint import.`,
        });
        return { summary: `Saved ${path.basename(saved.path)}`, data: saved };
      }

      case 'nvidia_generate_image': {
        if (!this.nvidia) {
          return { isError: true, summary: 'NVIDIA client missing', data: { error: 'NVIDIA client not attached.' } };
        }
        const project = this.getProjectIndex();
        const outDir = project?.projectPath
          ? path.join(project.projectPath, 'Content', 'Imports', 'GenAI')
          : path.join(this.getDefaultKimodoDir?.() ?? process.cwd(), '..', 'genai-assets');
        const res = await this.nvidia.generateImage({
          prompt: String(args.prompt ?? ''),
          modelId: typeof args.modelId === 'string' ? args.modelId : 'flux.1-schnell',
          width: typeof args.width === 'number' ? args.width : 1024,
          height: typeof args.height === 'number' ? args.height : 1024,
          outputDir: outDir,
        });
        if (res.ok && res.path) {
          this.bus.postMessage({
            from: botId,
            channel: 'studio',
            mentions: ['blender-artist', 'level-env'],
            content: `[NVIDIA GENAI PNG] Generated ${path.basename(res.path)} -> ${res.path}`,
          });
        }
        return { isError: !res.ok, summary: res.ok ? `Generated ${path.basename(res.path ?? '')}` : res.error ?? 'Error', data: res };
      }

      case 'nvidia_generate_3d': {
        if (!this.nvidia) {
          return { isError: true, summary: 'NVIDIA client missing', data: { error: 'NVIDIA client not attached.' } };
        }
        const project = this.getProjectIndex();
        const outDir = project?.projectPath
          ? path.join(project.projectPath, 'Content', 'Imports', 'Trellis')
          : path.join(this.getDefaultKimodoDir?.() ?? process.cwd(), '..', 'trellis-assets');
        const res = await this.nvidia.generate3dTrellis({
          prompt: String(args.prompt ?? ''),
          seed: typeof args.seed === 'number' ? args.seed : 0,
          outputDir: outDir,
        });
        if (res.ok && res.path) {
          this.bus.postMessage({
            from: botId,
            channel: 'studio',
            mentions: ['blender-artist', 'level-env'],
            content: `[NVIDIA TRELLIS 3D GLB] Generated ${path.basename(res.path)} -> ${res.path}. Ready for Blender cleanup & UE5 import.`,
          });
        }
        return { isError: !res.ok, summary: res.ok ? `Generated ${path.basename(res.path ?? '')}` : res.error ?? 'Error', data: res };
      }

      case 'elevenlabs_generate_sfx': {
        if (!this.elevenLabs) {
          return { isError: true, summary: 'ElevenLabs missing', data: { error: 'ElevenLabs client not attached.' } };
        }
        const project = this.getProjectIndex();
        const outDir = project?.projectPath
          ? path.join(project.projectPath, 'Content', 'Imports', 'Audio', 'SFX')
          : path.join(this.getDefaultKimodoDir?.() ?? process.cwd(), '..', 'audio-sfx');
        const res = await this.elevenLabs.generateSfx({
          prompt: String(args.prompt ?? ''),
          durationSeconds: typeof args.durationSeconds === 'number' ? args.durationSeconds : 2.5,
          outputDir: outDir,
        });
        if (res.ok && res.path) {
          this.bus.postMessage({
            from: botId,
            channel: 'studio',
            mentions: ['level-env', 'bp-tech'],
            content: `[ELEVENLABS SFX] Saved ${path.basename(res.path)} -> ${res.path}`,
          });
        }
        return { isError: !res.ok, summary: res.ok ? `Saved ${path.basename(res.path ?? '')}` : res.error ?? 'Error', data: res };
      }

      case 'elevenlabs_generate_tts': {
        if (!this.elevenLabs) {
          return { isError: true, summary: 'ElevenLabs missing', data: { error: 'ElevenLabs client not attached.' } };
        }
        const project = this.getProjectIndex();
        const outDir = project?.projectPath
          ? path.join(project.projectPath, 'Content', 'Imports', 'Audio', 'Voice')
          : path.join(this.getDefaultKimodoDir?.() ?? process.cwd(), '..', 'audio-voice');
        const res = await this.elevenLabs.generateTts({
          text: String(args.text ?? ''),
          voiceId: typeof args.voiceId === 'string' ? args.voiceId : undefined,
          outputDir: outDir,
        });
        if (res.ok && res.path) {
          this.bus.postMessage({
            from: botId,
            channel: 'studio',
            mentions: ['bp-tech'],
            content: `[ELEVENLABS VO] Saved ${path.basename(res.path)} -> ${res.path}`,
          });
        }
        return { isError: !res.ok, summary: res.ok ? `Saved ${path.basename(res.path ?? '')}` : res.error ?? 'Error', data: res };
      }

      case 'freesound_search_sfx': {
        if (!this.freesound) {
          return { isError: true, summary: 'Freesound missing', data: { error: 'Freesound client not attached.' } };
        }
        const res = await this.freesound.searchSfx(
          String(args.query ?? ''),
          typeof args.limit === 'number' ? args.limit : 6,
        );
        return { isError: !res.ok, summary: res.ok ? `Found ${res.results.length} sound(s)` : res.error ?? 'Error', data: res };
      }

      case 'freesound_download_sfx': {
        if (!this.freesound) {
          return { isError: true, summary: 'Freesound missing', data: { error: 'Freesound client not attached.' } };
        }
        const project = this.getProjectIndex();
        const outDir = project?.projectPath
          ? path.join(project.projectPath, 'Content', 'Imports', 'Audio', 'SFX')
          : path.join(this.getDefaultKimodoDir?.() ?? process.cwd(), '..', 'audio-sfx');
        const res = await this.freesound.downloadPreview(
          {
            id: Number(args.id ?? 0),
            name: String(args.name ?? 'sfx'),
            previewUrl: String(args.previewUrl ?? ''),
          },
          outDir,
        );
        if (res.ok && res.path) {
          this.bus.postMessage({
            from: botId,
            channel: 'studio',
            mentions: ['level-env', 'bp-tech'],
            content: `[FREESOUND SFX] Saved ${path.basename(res.path)} -> ${res.path}`,
          });
        }
        return { isError: !res.ok, summary: res.ok ? `Saved ${path.basename(res.path ?? '')}` : res.error ?? 'Error', data: res };
      }

      case 'analyze_mission_audio': {
        const filePath = String(args.filePath ?? '').trim();
        if (!filePath) {
          return { isError: true, summary: 'filePath required', data: { error: 'filePath is required' } };
        }
        try {
          const report = analyzeMissionWav(filePath, {
            silenceThresholdDb: typeof args.silenceThresholdDb === 'number' ? args.silenceThresholdDb : -45,
            minSilenceSec: typeof args.minSilenceSec === 'number' ? args.minSilenceSec : 2.0,
          });
          this.bus.postMessage({
            from: botId,
            channel: 'studio',
            mentions: ['sound-designer'],
            content: `[AUDIO ANALYSIS] ${path.basename(filePath)} — ${report.summaryCz}`,
          });
          return { summary: report.summaryCz, data: report };
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          return { isError: true, summary: msg, data: { error: msg } };
        }
      }

      case 'ue_get_editor_context': {
        const hb = this.getEditorHeartbeat?.() ?? null;
        if (!hb) {
          return {
            summary: 'No UE 5.9 C++ bridge heartbeat yet',
            data: {
              connected: false,
              hint: 'Install and enable Plugins/UnrealStudioBridge (v0.2.0 C++) in UE 5.9 to stream live map, selection, dirty packages, audio capture state, and Output Log errors.',
            },
          };
        }
        const ageSec = Math.round((Date.now() - hb.receivedAt) / 1000);
        return {
          summary: `${hb.projectName} · ${hb.mapName} (${hb.dirtyPackageCount} dirty, ${hb.recentErrors.length} err)`,
          data: {
            connected: ageSec < 20,
            ageSeconds: ageSec,
            ...hb,
          },
        };
      }

      case 'fs_list_dir': {
        const baseDir = this.getProjectIndex()?.projectPath || process.cwd();
        const rawDir = typeof args.dirPath === 'string' && args.dirPath.trim() ? args.dirPath.trim() : baseDir;
        const targetDir = path.isAbsolute(rawDir) ? rawDir : path.resolve(baseDir, rawDir);
        if (!fs.existsSync(targetDir)) {
          return { isError: true, summary: `Directory not found: ${targetDir}`, data: { error: `Directory not found: ${targetDir}` } };
        }
        const maxDepth = Math.min(Math.max(Number(args.maxDepth ?? 2), 1), 4);
        const maxEntries = Math.min(Math.max(Number(args.maxEntries ?? 150), 1), 400);
        const skipDirs = new Set(['node_modules', '.git', 'Intermediate', 'Binaries', 'DerivedDataCache']);
        const entries: Array<{ path: string; type: 'dir' | 'file'; sizeBytes?: number }> = [];
        const walk = (dir: string, depth: number) => {
          if (depth > maxDepth || entries.length >= maxEntries) return;
          let items: fs.Dirent[];
          try {
            items = fs.readdirSync(dir, { withFileTypes: true });
          } catch {
            return;
          }
          for (const item of items) {
            if (entries.length >= maxEntries) break;
            if (item.isDirectory() && skipDirs.has(item.name)) continue;
            const full = path.join(dir, item.name);
            const rel = path.relative(targetDir, full).replaceAll('\\', '/');
            if (item.isDirectory()) {
              entries.push({ path: rel, type: 'dir' });
              if (depth < maxDepth) walk(full, depth + 1);
            } else {
              let sizeBytes: number | undefined;
              try {
                sizeBytes = fs.statSync(full).size;
              } catch {
                // ignore
              }
              entries.push({ path: rel, type: 'file', sizeBytes });
            }
          }
        };
        walk(targetDir, 1);
        return {
          summary: `Listed ${entries.length} entries in ${path.basename(targetDir)}`,
          data: { root: targetDir, count: entries.length, truncated: entries.length >= maxEntries, entries },
        };
      }

      case 'fs_read_file': {
        const baseDir = this.getProjectIndex()?.projectPath || process.cwd();
        const rawPath = String(args.filePath ?? '').trim();
        if (!rawPath) {
          return { isError: true, summary: 'filePath required', data: { error: 'filePath is required' } };
        }
        const fullPath = path.isAbsolute(rawPath) ? rawPath : path.resolve(baseDir, rawPath);
        if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
          return { isError: true, summary: `File not found: ${fullPath}`, data: { error: `File not found: ${fullPath}` } };
        }
        const content = fs.readFileSync(fullPath, 'utf8');
        const lines = content.split(/\r?\n/);
        const startLine = typeof args.startLine === 'number' ? Math.max(1, Math.floor(args.startLine)) : 1;
        const endLine = typeof args.endLine === 'number' ? Math.min(lines.length, Math.floor(args.endLine)) : lines.length;
        const sliced = lines.slice(startLine - 1, endLine).join('\n');
        const capped = sliced.length > 32_000 ? `${sliced.slice(0, 32_000)}\n... [truncated at 32 KB]` : sliced;
        return {
          summary: `Read ${path.basename(fullPath)} (L${startLine}-L${endLine})`,
          data: { path: fullPath, totalLines: lines.length, startLine, endLine, content: capped },
        };
      }

      case 'fs_search_text': {
        const baseDir = this.getProjectIndex()?.projectPath || process.cwd();
        const rawDir = typeof args.dirPath === 'string' && args.dirPath.trim() ? args.dirPath.trim() : baseDir;
        const targetDir = path.isAbsolute(rawDir) ? rawDir : path.resolve(baseDir, rawDir);
        const query = String(args.query ?? '').trim();
        if (!query) {
          return { isError: true, summary: 'query required', data: { error: 'query is required' } };
        }
        if (!fs.existsSync(targetDir)) {
          return { isError: true, summary: `Directory not found: ${targetDir}`, data: { error: `Directory not found: ${targetDir}` } };
        }
        let re: RegExp;
        try {
          re = new RegExp(query, 'i');
        } catch {
          re = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
        }
        const maxMatches = Math.min(Math.max(Number(args.maxMatches ?? 60), 1), 200);
        const skipDirs = new Set(['node_modules', '.git', 'Intermediate', 'Binaries', 'DerivedDataCache', 'Saved']);
        const textExts = new Set(['.h', '.hpp', '.c', '.cpp', '.cs', '.ini', '.json', '.uproject', '.uplugin', '.py', '.ts', '.tsx', '.js', '.jsx', '.md', '.txt', '.xml', '.yaml', '.yml', '.toml', '.bat', '.ps1', '.sh']);
        const matches: Array<{ file: string; line: number; text: string }> = [];
        const walk = (dir: string, depth: number) => {
          if (depth > 6 || matches.length >= maxMatches) return;
          let items: fs.Dirent[];
          try {
            items = fs.readdirSync(dir, { withFileTypes: true });
          } catch {
            return;
          }
          for (const item of items) {
            if (matches.length >= maxMatches) break;
            const full = path.join(dir, item.name);
            if (item.isDirectory()) {
              if (!skipDirs.has(item.name)) walk(full, depth + 1);
              continue;
            }
            if (!textExts.has(path.extname(item.name).toLowerCase())) continue;
            let text: string;
            try {
              const st = fs.statSync(full);
              if (st.size > 1_000_000) continue;
              text = fs.readFileSync(full, 'utf8');
            } catch {
              continue;
            }
            const lines = text.split(/\r?\n/);
            for (let i = 0; i < lines.length && matches.length < maxMatches; i += 1) {
              if (re.test(lines[i])) {
                matches.push({
                  file: path.relative(targetDir, full).replaceAll('\\', '/'),
                  line: i + 1,
                  text: lines[i].slice(0, 220),
                });
              }
            }
          }
        };
        walk(targetDir, 0);
        return {
          summary: `Found ${matches.length} match(es) for "${query}"`,
          data: { root: targetDir, query, count: matches.length, matches },
        };
      }

      case 'fs_write_file': {
        const baseDir = this.getProjectIndex()?.projectPath || process.cwd();
        const rawPath = String(args.filePath ?? '').trim();
        if (!rawPath) {
          return { isError: true, summary: 'filePath required', data: { error: 'filePath is required' } };
        }
        const fullPath = path.isAbsolute(rawPath) ? rawPath : path.resolve(baseDir, rawPath);
        const content = String(args.content ?? '');
        try {
          fs.mkdirSync(path.dirname(fullPath), { recursive: true });
          fs.writeFileSync(fullPath, content, 'utf8');
          return {
            summary: `Wrote ${path.basename(fullPath)} (${Buffer.byteLength(content, 'utf8')} B)`,
            data: { ok: true, path: fullPath, bytes: Buffer.byteLength(content, 'utf8') },
          };
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          return { isError: true, summary: msg, data: { error: msg } };
        }
      }

      case 'fs_edit_file': {
        const baseDir = this.getProjectIndex()?.projectPath || process.cwd();
        const rawPath = String(args.filePath ?? '').trim();
        const target = String(args.target ?? '');
        const replacement = String(args.replacement ?? '');
        if (!rawPath || !target) {
          return { isError: true, summary: 'filePath and target required', data: { error: 'filePath and target are required' } };
        }
        const fullPath = path.isAbsolute(rawPath) ? rawPath : path.resolve(baseDir, rawPath);
        if (!fs.existsSync(fullPath)) {
          return { isError: true, summary: `File not found: ${fullPath}`, data: { error: `File not found: ${fullPath}` } };
        }
        const current = fs.readFileSync(fullPath, 'utf8');
        if (!current.includes(target)) {
          return { isError: true, summary: 'Target block not found in file', data: { error: 'Exact target string not found in file.' } };
        }
        const updated = current.replace(target, replacement);
        fs.writeFileSync(fullPath, updated, 'utf8');
        return {
          summary: `Edited ${path.basename(fullPath)}`,
          data: { ok: true, path: fullPath },
        };
      }

      case 'ue_list_toolsets':
      case 'ue_describe_toolsets':
      case 'ue_describe_tools':
      case 'ue_call_tool': {
        if (!this.ueProxy) {
          return {
            isError: true,
            summary: 'UE MCP proxy not attached',
            data: { error: 'UeMcpGuardProxy is not attached to StudioMcpServer.' },
          };
        }
        const ueToolMap: Record<string, string> = {
          ue_list_toolsets: 'list_toolsets',
          ue_describe_toolsets: 'describe_toolsets',
          ue_describe_tools: 'describe_tools',
          ue_call_tool: 'call_tool',
        };
        const outerName = ueToolMap[toolName];
        let callArgs: Record<string, unknown> = {
          tool_name: String(args.tool_name ?? ''),
          arguments: args.arguments ?? {},
        };
        if (toolName === 'ue_call_tool') {
          const qualifiedName = String(args.tool_name ?? '').trim();
          const explicitToolset = typeof args.toolset_name === 'string' ? args.toolset_name.trim() : '';
          const lastDot = qualifiedName.lastIndexOf('.');

          if (explicitToolset) {
            callArgs = {
              toolset_name: explicitToolset,
              tool_name: lastDot >= 0 ? qualifiedName.slice(lastDot + 1) : qualifiedName,
              arguments: args.arguments ?? {},
            };
          } else if (lastDot > 0) {
            callArgs = {
              toolset_name: qualifiedName.slice(0, lastDot),
              tool_name: qualifiedName.slice(lastDot + 1),
              arguments: args.arguments ?? {},
            };
          }
        }
        const rpcPayload = JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: {
            name: outerName,
            arguments: callArgs,
          },
        });
        const fwd = await this.ueProxy.forward(botId, 'POST', rpcPayload, {});
        const label =
          toolName === 'ue_call_tool'
            ? `ue_call_tool(${String(args.tool_name ?? '')})`
            : toolName;
        if (fwd.status >= 400 || /"isError"\s*:\s*true/i.test(fwd.body)) {
          return {
            isError: true,
            summary: `${label} failed (HTTP ${fwd.status})`,
            data: {
              ok: false,
              status: fwd.status,
              response: fwd.body.slice(0, 12_000),
              hint:
                fwd.status === 502 || fwd.status === 0
                  ? 'UE 5.9 MCP server (http://127.0.0.1:8000/mcp) is offline. Make sure the single Unreal Editor window is open. Do NOT launch a second UnrealEditor.exe from shell_exec!'
                  : undefined,
            },
          };
        }
        let parsed: unknown = fwd.body;
        try {
          parsed = JSON.parse(fwd.body);
        } catch {
          // keep raw SSE/text
        }
        return {
          summary: `${label} OK`,
          data: parsed,
        };
      }

      case 'memory_save': {
        if (!this.memoryStore) {
          return { isError: true, summary: 'Memory store not attached', data: { error: 'MemoryStore missing' } };
        }
        const entry = this.memoryStore.upsert({
          scope: typeof args.scope === 'string' && args.scope.trim() ? args.scope.trim() : 'studio',
          category: (typeof args.category === 'string' ? args.category : 'lesson') as MemoryCategory,
          title: String(args.title ?? ''),
          content: String(args.content ?? ''),
          tags: Array.isArray(args.tags) ? args.tags.map(String) : [],
          authorBotId: botId,
          pinned: typeof args.pinned === 'boolean' ? args.pinned : undefined,
        });
        return { summary: `Saved memory ${entry.id}: ${entry.title}`, data: entry };
      }

      case 'memory_search': {
        if (!this.memoryStore) {
          return { isError: true, summary: 'Memory store not attached', data: { error: 'MemoryStore missing' } };
        }
        const results = this.memoryStore.search(
          String(args.query ?? ''),
          botId,
          typeof args.limit === 'number' ? args.limit : 15,
        );
        return { summary: `Found ${results.length} memory entries`, data: { count: results.length, entries: results } };
      }

      case 'memory_list': {
        if (!this.memoryStore) {
          return { isError: true, summary: 'Memory store not attached', data: { error: 'MemoryStore missing' } };
        }
        const results = this.memoryStore.list({
          scope: botId,
          category: typeof args.category === 'string' ? (args.category as MemoryCategory) : undefined,
          limit: typeof args.limit === 'number' ? args.limit : 30,
        });
        return { summary: `Listed ${results.length} memory entries`, data: { count: results.length, entries: results } };
      }

      case 'memory_delete': {
        if (!this.memoryStore) {
          return { isError: true, summary: 'Memory store not attached', data: { error: 'MemoryStore missing' } };
        }
        const removed = this.memoryStore.delete(String(args.idOrTitle ?? ''));
        return {
          isError: !removed,
          summary: removed ? 'Memory entry deleted' : 'Memory entry not found',
          data: { ok: removed },
        };
      }

      case 'shell_exec': {
        const command = String(args.command ?? '').trim();
        if (!command) {
          return { isError: true, summary: 'command required', data: { error: 'command is required' } };
        }
        // HARD GUARD: never let bots spawn duplicate Unreal Editor windows via shell_exec!
        if (
          /(?:^|[\s"'\\/;])UnrealEditor(?:-Cmd)?(?:\.exe)?\b/i.test(command) &&
          !/tasklist|Get-Process|Stop-Process|Get-Item|Test-Path/i.test(command)
        ) {
          const msg =
            'BLOCKED: Launching UnrealEditor.exe or UnrealEditor-Cmd.exe from shell_exec is forbidden (causes multiple editor windows). Always use the SINGLE already-running UE 5.9 editor via native MCP tools: ue_list_toolsets -> ue_describe_toolsets -> ue_describe_tools -> ue_call_tool.';
          return { isError: true, summary: 'Blocked duplicate UnrealEditor launch', data: { ok: false, error: msg } };
        }
        const baseDir = this.getProjectIndex()?.projectPath || process.cwd();
        const rawCwd = typeof args.cwd === 'string' && args.cwd.trim() ? args.cwd.trim() : baseDir;
        const cwd = path.isAbsolute(rawCwd) ? rawCwd : path.resolve(baseDir, rawCwd);
        const timeoutMs = Math.min(Math.max(Number(args.timeoutSeconds ?? 30), 1), 120) * 1000;
        let commandToRun = command;
        let usedPythonExecutable = false;
        if (PYTHON3_COMMAND_RE.test(command)) {
          const python = await this.findPython3Executable(cwd, timeoutMs);
          if (!python.executable) {
            const advice = getPythonLauncherAdvice(command, python.errors.join('\n'));
            return {
              isError: true,
              summary: 'Python 3 interpreter unavailable',
              data: {
                ok: false,
                exitCode: 127,
                cwd,
                stdout: '',
                stderr: `${advice ?? 'Python 3 could not be found. Try `python` or `py -3`; if neither works, ask the user to install/configure Python. Do not install Python or change PATH automatically.'}${python.errors.length ? `\n\nLauncher checks:\n${python.errors.join('\n').slice(0, 4000)}` : ''}`,
              },
            };
          }
          commandToRun = normalizePython3Command(command, python.executable) ?? command;
          usedPythonExecutable = true;
        }
        try {
          const { stdout, stderr } = await execFileAsync(
            'powershell.exe',
            ['-NoProfile', '-NonInteractive', '-Command', commandToRun],
            { cwd: fs.existsSync(cwd) ? cwd : undefined, timeout: timeoutMs, maxBuffer: 2 * 1024 * 1024 },
          );
          const out = stdout.length > 24_000 ? `${stdout.slice(0, 24_000)}\n... [truncated]` : stdout;
          const err = stderr.length > 8_000 ? `${stderr.slice(0, 8_000)}\n... [truncated]` : stderr;
          return {
            summary: `Ran shell command (${command.slice(0, 48)}${command.length > 48 ? '…' : ''})${usedPythonExecutable ? ' using detected Python 3' : ''}`,
            data: { ok: true, exitCode: 0, cwd, stdout: out, stderr: err },
          };
        } catch (e: unknown) {
          const errObj = e as { code?: number; stdout?: string; stderr?: string; message?: string };
          const rawError = String(errObj.stderr ?? errObj.message ?? String(e));
          const pythonAdvice = getPythonLauncherAdvice(command, `${rawError}\n${errObj.message ?? ''}`);
          return {
            isError: true,
            summary: `Command failed (exit ${errObj.code ?? 1})`,
            data: {
              ok: false,
              exitCode: typeof errObj.code === 'number' ? errObj.code : 1,
              cwd,
              stdout: String(errObj.stdout ?? '').slice(0, 16_000),
              stderr: `${pythonAdvice ? `${pythonAdvice}\n\nOriginal error: ` : ''}${rawError}`.slice(0, 8_000),
            },
          };
        }
      }

      default:
        return { isError: true, summary: `Unknown tool: ${toolName}`, data: { error: `Unknown studio tool: ${toolName}` } };
    }
  }

  private async findPython3Executable(
    cwd: string,
    timeoutMs: number,
  ): Promise<{ executable?: string; errors: string[] }> {
    const errors: string[] = [];
    for (const launcher of ['python', 'py -3']) {
      try {
        const probe = `${launcher} -c "import sys; print(sys.executable); raise SystemExit(sys.version_info.major != 3)"`;
        const { stdout } = await execFileAsync(
          'powershell.exe',
          ['-NoProfile', '-NonInteractive', '-Command', probe],
          { cwd: fs.existsSync(cwd) ? cwd : undefined, timeout: Math.min(timeoutMs, 5000), maxBuffer: 16_000 },
        );
        const executable = stdout.trim().split(/\r?\n/).pop()?.trim();
        if (executable) return { executable, errors };
      } catch (err) {
        const error = err as { code?: string | number; stderr?: string; message?: string };
        if (error.code === 'ENOENT') throw err;
        errors.push(String(error.stderr ?? error.message ?? err).slice(0, 1000));
      }
    }
    return { errors };
  }
}

type BotProfileState = 'idle' | 'working' | 'waiting' | 'paused' | 'error';
