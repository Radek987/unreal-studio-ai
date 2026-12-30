import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { generateUeErrorHint } from '../server/errorHints.js';
import { analyzeMissionWav } from '../server/audioAnalyzer.js';
import { startStudioServer } from '../server/index.js';
import { LockGate } from '../server/lockGate.js';
import { scanUeProject } from '../server/projectScanner.js';
import { UeMcpGuardProxy } from '../server/mcpProxy.js';
import { StudioMcpServer } from '../server/studioMcp.js';

test('Studio MCP splits qualified UE tool names for the native call_tool wrapper', async () => {
  const forwardedPayloads: Array<{ params?: { arguments?: Record<string, unknown> } }> = [];
  const fakeProxy = {
    async forward(_botId: string, _method: string, bodyText: string) {
      forwardedPayloads.push(JSON.parse(bodyText));
      return {
        status: 200,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: '/Game/Highlands/Maps/RavenRegion' }] } }),
      };
    },
  };
  const fakeBus = {} as ConstructorParameters<typeof StudioMcpServer>[0];
  const gate = new LockGate();
  const studio = new StudioMcpServer(
    fakeBus,
    gate,
    () => null,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    fakeProxy as ConstructorParameters<typeof StudioMcpServer>[9],
  );

  await studio.handleJsonRpc('level-env', {
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: {
      name: 'ue_call_tool',
      arguments: { tool_name: 'EditorToolset.LevelToolset.GetCurrentLevel', arguments: {} },
    },
  });
  await studio.handleJsonRpc('level-env', {
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/call',
    params: {
      name: 'ue_call_tool',
      arguments: {
        toolset_name: 'EditorToolset.LevelToolset',
        tool_name: 'GetCurrentLevel',
        arguments: {},
      },
    },
  });
  await studio.handleJsonRpc('level-env', {
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: {
      name: 'ue_call_tool',
      arguments: { tool_name: 'GetCurrentLevel', arguments: {} },
    },
  });

  assert.deepEqual(forwardedPayloads[0].params?.arguments, {
    toolset_name: 'EditorToolset.LevelToolset',
    tool_name: 'GetCurrentLevel',
    arguments: {},
  });
  assert.deepEqual(forwardedPayloads[1].params?.arguments, {
    toolset_name: 'EditorToolset.LevelToolset',
    tool_name: 'GetCurrentLevel',
    arguments: {},
  });
  assert.deepEqual(forwardedPayloads[2].params?.arguments, {
    tool_name: 'GetCurrentLevel',
    arguments: {},
  });
});

test('UE guard proxy initializes, retains, and refreshes MCP sessions per bot', async () => {
  let initializeCount = 0;
  let staleOnce = true;
  const observedSessionIds: string[] = [];

  const ueServer = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    const bodyText = Buffer.concat(chunks).toString('utf8');

    let payload: { method?: string } = {};
    try {
      payload = JSON.parse(bodyText);
    } catch {
      payload = {};
    }

    if (payload.method === 'initialize') {
      initializeCount++;
      const sessionId = initializeCount === 1 ? 'session-a' : 'session-b';
      res.writeHead(200, {
        'content-type': 'application/json',
        'mcp-session-id': sessionId,
      });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { protocolVersion: '2025-03-26' } }));
      return;
    }

    const sessionId = String(req.headers['mcp-session-id'] ?? '');
    observedSessionIds.push(sessionId);
    if (sessionId === 'session-a' && staleOnce) {
      staleOnce = false;
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: 1, error: { code: -32001, message: 'Invalid MCP session ID' } }));
      return;
    }

    res.writeHead(200, {
      'content-type': 'application/json',
      ...(sessionId ? { 'mcp-session-id': sessionId } : {}),
    });
    res.end(JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      result: { content: [{ type: 'text', text: `session=${sessionId}` }] },
    }));
  });
  await new Promise<void>((resolve) => ueServer.listen(0, '127.0.0.1', resolve));
  const address = ueServer.address();
  assert.ok(address && typeof address === 'object');

  const fakeBus = {
    recordMcpLog() {},
  } as unknown as ConstructorParameters<typeof UeMcpGuardProxy>[0];
  const gate = new LockGate();
  const proxy = new UeMcpGuardProxy(fakeBus, gate, () => `http://127.0.0.1:${address.port}/mcp`);
  const rpc = JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: 'list_toolsets', arguments: {} },
  });

  try {
    const first = await proxy.forward('cpp-dev', 'POST', rpc, {});
    assert.equal(first.status, 200);

    const retained = await proxy.forward('cpp-dev', 'POST', rpc, {});
    assert.equal(retained.status, 200);
    assert.equal(initializeCount, 2);
    assert.deepEqual(observedSessionIds, ['session-a', 'session-b', 'session-b']);

    const compileRpc = JSON.stringify({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: {
        name: 'call_tool',
        arguments: {
          toolset_name: 'LiveCodingToolset',
          tool_name: 'CompileLiveCoding',
          arguments: {},
        },
      },
    });
    const compileBlocked = await proxy.forward('cpp-dev', 'POST', compileRpc, {});
    const compileJson = JSON.parse(compileBlocked.body) as {
      result?: { isError?: boolean; content?: Array<{ text?: string }> };
    };
    assert.equal(compileJson.result?.isError, true);
    assert.match(compileJson.result?.content?.[0]?.text ?? '', /studio_request_compile/);

    const external = await proxy.forward('level-env', 'POST', rpc, { 'mcp-session-id': 'external-session' });
    assert.equal(external.status, 200);
    assert.equal(observedSessionIds.at(-1), 'external-session');
  } finally {
    await new Promise<void>((resolve, reject) => ueServer.close((err) => err ? reject(err) : resolve()));
  }
});

test('LockGate prevents asset conflicts, allows concurrent Blender work, and enforces Pre-Compile Gate', async () => {
  const gate = new LockGate();

  // bp-tech locks a Blueprint asset
  const l1 = gate.acquire('bp-tech', 'asset', '/Game/BP/BP_Hero', 'Editing jump graph');
  assert.equal(l1.ok, true);

  // level-env tries to lock the SAME Blueprint -> blocked!
  const l2 = gate.acquire('level-env', 'asset', '/game/bp/bp_hero', 'Should conflict');
  assert.equal(l2.ok, false);
  assert.equal(l2.conflict?.heldBy, 'bp-tech');

  // blender-artist locks Blender scene -> allowed concurrently!
  const lb = gate.acquire('blender-artist', 'blender-scene', 'blender:scene', 'Modeling crate');
  assert.equal(lb.ok, true);

  // Pre-Compile Gate requested by cpp-dev should wait for bp-tech; mark ready -> passes!
  const compilePromise = gate.requestCompile({
    requestedBy: 'cpp-dev',
    reason: 'Added dash ability',
    activeUeBots: ['bp-tech'],
    waitTimeoutMs: 2000,
  });
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(gate.getCompileStatus().phase, 'waiting-bots');
  assert.deepEqual(gate.getCompileStatus().waitingForBots, ['bp-tech']);

  // bp-tech releases lock and signals ready
  gate.release('bp-tech', 'asset', '/Game/BP/BP_Hero');
  gate.markBotReadyForCompile('bp-tech');

  const res = await compilePromise;
  assert.equal(res.allowed, true);
  assert.equal(gate.getCompileStatus().phase, 'compiling');

  // While compiling, bp-tech cannot mutate UE editor
  assert.equal(gate.canMutateUe('bp-tech', 'BlueprintToolsets.Edit').allowed, false);

  // Finish compile -> UE write tools open again
  gate.finishCompile('cpp-dev', true, 'LiveCoding patch applied');
  assert.equal(gate.getCompileStatus().phase, 'succeeded');
  assert.equal(gate.canMutateUe('bp-tech', 'BlueprintToolsets.Edit').allowed, true);
});

test('UE Error Hints match common Aura HU03 patterns', () => {
  assert.match(
    generateUeErrorHint("module 'unreal' has no attribute 'EditorFooSubsystem'") ?? '',
    /EditorFooSubsystem/,
  );
  assert.match(
    generateUeErrorHint("Material object has no attribute 'expressions'") ?? '',
    /MaterialEditingLibrary/,
  );
  assert.match(
    generateUeErrorHint('Blueprint graph K2Node cannot be edited') ?? '',
    /BlueprintToolsets/,
  );
});

test('Project Scanner reads .uproject, C++ classes, and Content counts', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ue-scan-'));
  try {
    fs.writeFileSync(
      path.join(tmp, 'DemoGame.uproject'),
      JSON.stringify({
        EngineAssociation: '5.9',
        Plugins: [{ Name: 'ModelContextProtocol', Enabled: true }],
      }),
    );
    fs.mkdirSync(path.join(tmp, 'Source', 'DemoGame'), { recursive: true });
    fs.writeFileSync(
      path.join(tmp, 'Source', 'DemoGame', 'HeroCharacter.h'),
      'class DEMOGAME_API AHeroCharacter : public ACharacter {};',
    );
    fs.mkdirSync(path.join(tmp, 'Content', 'Blueprints'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'Content', 'Blueprints', 'BP_Hero.uasset'), '');

    const idx = scanUeProject(tmp);
    assert.equal(idx.engineAssociation, '5.9');
    assert.equal(idx.hasNativeMcpPluginHint, true);
    assert.equal(idx.totalCppFiles, 1);
    assert.deepEqual(idx.cppModules[0].classes, ['AHeroCharacter']);
    assert.equal(idx.totalAssets, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Orchestrator exposes live Studio MCP + Guarded UE Proxy blocking unapproved compile', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ue-studio-srv-'));
  const srv = await startStudioServer({ dataDir: tmp, port: 0 });
  try {
    // 1. List tools on Studio MCP bus
    const listResp = await fetch(`${srv.url}/mcp/studio/director`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    const listJson = (await listResp.json()) as { result: { tools: Array<{ name: string }> } };
    assert.ok(listJson.result.tools.some((t) => t.name === 'studio_request_compile'));
    assert.ok(listJson.result.tools.some((t) => t.name === 'studio_post_message'));

    // 2. Post a @mention message via Studio MCP
    const postResp = await fetch(`${srv.url}/mcp/studio/blender-artist`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'studio_post_message', arguments: { content: 'GLB ready for @level-env!' } },
      }),
    });
    assert.equal(postResp.status, 200);
    const msgs = srv.bus.readMessages({ mentionFor: 'level-env' });
    assert.ok(msgs.some((m) => m.content.includes('GLB ready')));

    // 3. Direct LiveCoding compile through Guard Proxy WITHOUT Pre-Compile Gate must be BLOCKED!
    const blockedResp = await fetch(`${srv.url}/mcp/ue/cpp-dev`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'call_tool', arguments: { tool_name: 'LiveCodingToolset.CompileLiveCoding' } },
      }),
    });
    const blockedJson = (await blockedResp.json()) as { result: { isError: boolean; content: Array<{ text: string }> } };
    assert.equal(blockedJson.result.isError, true);
    assert.match(blockedJson.result.content[0].text, /studio_request_compile/);

    // 4. OpenCode v2 config generation includes mcp.servers + guarded proxy + studio bus + blender MCP + NVIDIA NIM provider
    const ocCfg = srv.opencode.buildOpenCodeConfig() as {
      provider: { nvidia: { options: { baseURL: string; apiKey: string }; models: Record<string, unknown> } };
      mcp: { servers: Record<string, unknown> };
      agent: Record<string, unknown>;
    };
    assert.ok('blender' in ocCfg.mcp.servers);
    assert.ok('bus-cpp-dev' in ocCfg.mcp.servers);
    assert.ok('ue-cpp-dev' in ocCfg.mcp.servers);
    assert.ok('bus-motion-ai' in ocCfg.mcp.servers);
    assert.ok('elevenlabs' in ocCfg.mcp.servers);
    assert.ok('openart' in ocCfg.mcp.servers);
    assert.ok('context7' in ocCfg.mcp.servers);
    assert.ok('github' in ocCfg.mcp.servers);
    assert.ok('director' in ocCfg.agent);
    assert.ok('motion-ai' in ocCfg.agent);
    assert.equal(ocCfg.provider.nvidia.options.baseURL, 'https://integrate.api.nvidia.com/v1');
    assert.equal(ocCfg.provider.nvidia.options.apiKey, '{env:NVIDIA_API_KEY}');
    assert.ok('nvidia/nemotron-3-ultra-550b-a55b' in ocCfg.provider.nvidia.models);

    // 5. Masked API key never leaks via snapshot
    srv.configStore.update({ nvidiaApiKey: 'nvapi-secret-test-key' });
    const snapResp = await fetch(`${srv.url}/api/snapshot`);
    const snap = (await snapResp.json()) as { config: { nvidiaApiKey: string }; health: { nvidia: { configured: boolean } } };
    assert.equal(snap.config.nvidiaApiKey, '');

    // 6. Director can dynamically assign model & mode (plan/full) to another specialist bot
    const assignResp = await fetch(`${srv.url}/mcp/studio/director`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: {
          name: 'studio_assign_bot_model',
          arguments: {
            targetBotId: 'qa-playtest',
            model: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
            mode: 'plan',
            reason: 'Visual screenshot QA',
          },
        },
      }),
    });
    const assignJson = (await assignResp.json()) as { result: { isError: boolean } };
    assert.equal(assignJson.result.isError, false);
    assert.equal(srv.bus.getBot('qa-playtest')?.model, 'nvidia/nemotron-3.5-super-vl-120b-a12b');
    assert.equal(srv.bus.getBot('qa-playtest')?.permissionMode, 'plan');
  } finally {
    await srv.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Kimodo MCP tools serialize GPU lock, queue motion, and download GLB', async () => {
  // Mock local Kimodo server matching kimodo.cpp/demo/main.go
  const mockKimodo = http.createServer((req, res) => {
    if (req.url === '/api/models') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify([{ id: 'soma-rp-v1.1', label: 'SOMA RP v1.1', available: true, skeleton: 'SOMA 30', commercial: true }]));
      return;
    }
    if (req.url === '/api/text-quantizations') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify([{ id: 'q8_0', label: 'Q8_0', available: true }]));
      return;
    }
    if (req.url === '/api/generate' && req.method === 'POST') {
      res.writeHead(202, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id: 'anim01', prompt: 'knight sword swing', frames: 120, status: 'queued', model: 'soma-rp-v1.1', text_quantization: 'q8_0' }));
      return;
    }
    if (req.url === '/api/animations/anim01/animation.glb') {
      res.writeHead(200, { 'content-type': 'model/gltf-binary' });
      res.end(Buffer.from('glTFMOCK'));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((r) => mockKimodo.listen(0, '127.0.0.1', () => r()));
  const kmAddr = mockKimodo.address();
  const kmPort = typeof kmAddr === 'object' && kmAddr ? kmAddr.port : 0;

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ue-studio-km-'));
  const srv = await startStudioServer({ dataDir: tmp, port: 0 });
  try {
    srv.configStore.update({ kimodoUrl: `http://127.0.0.1:${kmPort}` });

    // kimodo_gpu lock must conflict with another bot, NOT with UE asset lock
    assert.equal(srv.lockGate.acquire('bp-tech', 'asset', '/Game/BP_Hero', 'Editing BP').ok, true);
    assert.equal(srv.lockGate.acquire('motion-ai', 'kimodo-gpu', 'kimodo:vulkan', 'Generating walk').ok, true);
    assert.equal(srv.lockGate.acquire('level-env', 'kimodo-gpu', 'kimodo:vulkan', 'Should conflict').ok, false);
    srv.lockGate.release('motion-ai', 'kimodo-gpu', 'kimodo:vulkan');

    // Generate via Studio MCP
    const genResp = await fetch(`${srv.url}/mcp/studio/motion-ai`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'kimodo_generate_motion', arguments: { prompt: 'knight sword swing', frames: 120 } },
      }),
    });
    const genJson = (await genResp.json()) as { result: { isError: boolean; content: Array<{ text: string }> } };
    assert.equal(genJson.result.isError, false);
    assert.match(genJson.result.content[0].text, /anim01/);

    // Download GLB via Studio MCP
    const outDir = path.join(tmp, 'glb-out');
    const dlResp = await fetch(`${srv.url}/mcp/studio/motion-ai`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'kimodo_download_glb', arguments: { animationId: 'anim01', outputDir: outDir } },
      }),
    });
    const dlJson = (await dlResp.json()) as { result: { isError: boolean } };
    assert.equal(dlJson.result.isError, false);
    assert.equal(fs.readFileSync(path.join(outDir, 'kimodo-anim01.glb'), 'utf8'), 'glTFMOCK');
  } finally {
    await srv.close();
    await new Promise<void>((r) => mockKimodo.close(() => r()));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Mission WAV analyzer detects awkward silence gap and loud peak', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ue-wav-'));
  const wavPath = path.join(tmp, 'mission.wav');
  try {
    // 6s mono 16-bit PCM @ 8000 Hz: 1s tone, 3s dead silence, 2s loud tone
    const sr = 8000;
    const totalSamples = sr * 6;
    const dataBytes = totalSamples * 2;
    const buf = Buffer.alloc(44 + dataBytes);
    buf.write('RIFF', 0, 'ascii');
    buf.writeUInt32LE(36 + dataBytes, 4);
    buf.write('WAVE', 8, 'ascii');
    buf.write('fmt ', 12, 'ascii');
    buf.writeUInt32LE(16, 16);
    buf.writeUInt16LE(1, 20); // PCM
    buf.writeUInt16LE(1, 22); // mono
    buf.writeUInt32LE(sr, 24);
    buf.writeUInt32LE(sr * 2, 28);
    buf.writeUInt16LE(2, 32);
    buf.writeUInt16LE(16, 34);
    buf.write('data', 36, 'ascii');
    buf.writeUInt32LE(dataBytes, 40);

    for (let i = 0; i < totalSamples; i++) {
      const t = i / sr;
      let sample = 0;
      if (t < 1) sample = Math.sin(2 * Math.PI * 440 * t) * 0.4;
      else if (t >= 4) sample = Math.sin(2 * Math.PI * 440 * t) * 0.8;
      buf.writeInt16LE(Math.round(sample * 32767), 44 + i * 2);
    }
    fs.writeFileSync(wavPath, buf);

    const report = analyzeMissionWav(wavPath, { silenceThresholdDb: -45, minSilenceSec: 2.0 });
    assert.equal(report.durationSec, 6);
    assert.equal(report.silenceSegments.length, 1);
    assert.ok(report.silenceSegments[0].durationSec >= 2.5);
    assert.ok(report.loudPeaks.length > 0);
    assert.match(report.summaryCz, /Hluché úseky: 1/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
