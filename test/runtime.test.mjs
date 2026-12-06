import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { AgentKeysRuntime } from '../dist/runtime.js';
import { readConfig, writeConfig } from '../dist/config.js';
import { STATES } from '../dist/states.js';
import { execFile } from 'node:child_process';

const ID = '00000000-0000-4000-8000-000000000001';
const active = (id = 'turn') => ({ turns: [], activeTurn: { id, responseParts: [] } });

async function waitFor(check) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail('runtime did not reach expected state');
}

function fixture(t, overrides = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'agentkeys-runtime-'));
  const sources = [];
  const devices = [];
  const opened = [];
  let removed = 0;
  const options = {
    directory, registryPath: directory, uriScheme: 'vscode-insiders', retryMs: 10,
    log() {},
    credentials: { async load() { return null; }, async save() {}, async remove() { removed++; } },
    launch: async (url) => { opened.push(url); },
    createSource: () => {
      const source = {
        start(handler) { this.handler = handler; }, stop() { this.stopped = true; }, setSessions() {},
        emit: (state) => source.handler(ID, state, {
          id: ID, cwd: directory, resource: `agent-host-copilotcli:/${ID}`, chatResource: `ahp-chat:/${ID}`,
        }),
      };
      sources.push(source);
      return source;
    },
    createDevice: async (options) => {
      const device = {
        options, connected: true, writes: [], refreshed: 0,
        async setLighting(slots) { this.writes.push(slots); },
        refreshLighting() { this.refreshed++; },
        async close() { this.connected = false; },
      };
      devices.push(device);
      return device;
    },
    ...overrides,
  };
  const runtime = new AgentKeysRuntime(options);
  t.after(async () => { await runtime.stop(); fs.rmSync(directory, { recursive: true, force: true }); });
  return { runtime, options, directory, sources, devices, opened, removed: () => removed };
}

test('configure, live states, key opening and reset replace the CLI and persist across ownership changes', async (t) => {
  const f = fixture(t);
  await f.runtime.start();
  assert.equal(f.runtime.snapshot().keyCount, 6);
  assert.deepEqual(f.runtime.snapshot().slots.map((slot) => slot.slot), [0, 1, 2, 3, 4, 5]);
  await waitFor(() => f.runtime.snapshot().connected);
  await f.sources[0].emit(active('default'));
  assert.equal(f.devices[0].writes.at(-1).length, 6);
  assert.equal(f.runtime.snapshot().slots[0].state, 'running');
  await f.runtime.execute({ type: 'configure', keyCount: 2 });
  await waitFor(() => f.runtime.snapshot().connected);
  assert.deepEqual(readConfig(path.join(f.directory, 'config.json')), { keyCount: 2 });
  await f.sources[0].emit(active());
  assert.equal(f.runtime.snapshot().slots[0].state, 'running');
  assert.equal(f.devices.at(-1).writes.at(-1)[0].color, STATES.running.color);
  await f.sources[0].emit({ turns: [{ id: 'turn', state: 'complete', responseParts: [] }] });
  f.devices.at(-1).options.onKey(0);
  await waitFor(() => f.runtime.snapshot().slots[0].state === 'idle');
  assert.equal(new URL(f.opened[0]).protocol, 'vscode-insiders:');
  await f.sources[0].emit(active('next'));
  await f.runtime.execute({ type: 'reset' });
  assert.ok(f.runtime.snapshot().slots.every((slot) => slot.state === 'idle' && !slot.sessionId));
  await f.sources[0].emit(active('next'));
  assert.equal(f.runtime.snapshot().slots[0].sessionId, undefined);
  await f.runtime.stop();
  const restored = new AgentKeysRuntime(f.options);
  t.after(() => restored.stop());
  await restored.start();
  assert.equal(restored.snapshot().keyCount, 2);
  await f.sources.at(-1).emit(active('next'));
  assert.equal(restored.snapshot().slots[0].sessionId, undefined);
  await f.sources.at(-1).emit(active('third'));
  assert.equal(restored.snapshot().slots[0].sessionId, ID);
  await restored.stop();
});

test('Claude helper drives runtime lighting and survives receiver restart', async (t) => {
  const f = fixture(t, { claudeHookScript: path.resolve('scripts/claude-hook.cjs') });
  await f.runtime.start();
  await f.runtime.execute({ type: 'configure', keyCount: 1 });
  await waitFor(() => f.runtime.snapshot().connected);
  const emit = (name) => new Promise((resolve, reject) => {
    const child = execFile(process.execPath, [path.join(f.directory, 'claude-hook.cjs')], (error) => {
      if (error) reject(error);
      else resolve();
    });
    child.stdin.end(JSON.stringify({ session_id: ID, cwd: f.directory, hook_event_name: name }));
  });
  await emit('UserPromptSubmit');
  assert.equal(f.runtime.snapshot().slots[0].state, 'running');
  assert.equal(f.devices.at(-1).writes.at(-1)[0].color, STATES.running.color);
  await f.runtime.execute({ type: 'restart' });
  assert.equal(f.runtime.snapshot().slots[0].state, 'error');
  await waitFor(() => f.runtime.snapshot().connected);
  await emit('Stop');
  assert.equal(f.runtime.snapshot().slots[0].state, 'done');
  assert.equal(f.devices.at(-1).writes.at(-1)[0].color, STATES.done.color);
  await f.runtime.stop();
  assert.equal(fs.existsSync(path.join(f.directory, 'claude-hooks-endpoint.json')), false);
});

test('optional hook setup failure preserves Input and AHP and restart retries setup', async (t) => {
  const f = fixture(t, { claudeHookScript: path.join(os.tmpdir(), 'missing-agentkeys-helper.cjs') });
  await f.runtime.start();
  await waitFor(() => f.runtime.snapshot().connected);
  await f.sources[0].emit(active());
  assert.equal(f.runtime.snapshot().slots[0].state, 'running');
  assert.ok(f.runtime.snapshot().logs.some((line) => line.includes('Optional Claude hooks unavailable:')));
  assert.equal(fs.existsSync(path.join(f.directory, 'claude-hooks-endpoint.json')), false);
  f.options.claudeHookScript = path.resolve('scripts/claude-hook.cjs');
  await f.runtime.execute({ type: 'restart' });
  await waitFor(() => f.runtime.snapshot().connected);
  const endpoint = JSON.parse(fs.readFileSync(path.join(f.directory, 'claude-hooks-endpoint.json')));
  const response = await fetch(`http://127.0.0.1:${endpoint.port}/event`, {
    method: 'POST',
    headers: { authorization: `Bearer ${endpoint.token}` },
    body: JSON.stringify({ session_id: 'claude-retry', cwd: f.directory, hook_event_name: 'UserPromptSubmit' }),
  });
  assert.equal(response.status, 204);
  assert.ok(f.runtime.snapshot().slots.some((slot) => slot.sessionId === 'claude:claude-retry'));
});

test('changing key count clears disabled lights and rejects disabled key commands', async (t) => {
  const f = fixture(t);
  await f.runtime.start();
  await waitFor(() => f.runtime.snapshot().connected);
  const original = f.devices[0];
  await f.runtime.execute({ type: 'configure', keyCount: 1 });
  await waitFor(() => f.devices.length === 2);
  assert.equal(original.connected, false);
  const cleared = original.writes.findLast((slots) => slots.length === 6);
  assert.ok(cleared.slice(1).every((slot) => slot.color === STATES.idle.color));
  assert.equal(f.runtime.snapshot().slots.length, 1);
  await assert.rejects(f.runtime.execute({ type: 'open', slot: 1 }), /not activated/);
  await assert.rejects(f.runtime.execute({ type: 'configure', keyCount: 21 }), /keyCount/);
  assert.equal(f.runtime.snapshot().keyCount, 1);
});

test('Input failures reconnect and repaint; restart preserves bindings and forget clears authorization', async (t) => {
  const f = fixture(t);
  writeConfig({ keyCount: 1 }, path.join(f.directory, 'config.json'));
  await f.runtime.start();
  await waitFor(() => f.runtime.snapshot().connected);
  await f.sources[0].emit(active());
  f.devices[0].options.onFailure(new Error('Input disconnected'));
  await waitFor(() => f.devices.length === 2 && f.runtime.snapshot().connected);
  assert.equal(f.devices[1].writes.at(-1)[0].color, STATES.running.color);
  await f.runtime.execute({ type: 'restart' });
  assert.equal(f.sources[0].stopped, true);
  assert.equal(f.runtime.snapshot().slots[0].sessionId, ID);
  assert.equal(f.runtime.snapshot().slots[0].state, 'error');
  await f.sources.at(-1).emit(active());
  assert.equal(f.runtime.snapshot().slots[0].state, 'running');
  await f.runtime.execute({ type: 'forgetAuthorization' });
  assert.equal(f.removed(), 1);
  await f.runtime.stop();
  assert.ok(f.devices.every((device) => !device.connected));
});

test('shutdown cancels an Input connection in progress without terminating the extension host', async (t) => {
  let aborted = false;
  const f = fixture(t, {
    createDevice: ({ signal }) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => { aborted = true; reject(new Error('aborted')); });
    }),
  });
  await f.runtime.start();
  await f.runtime.stop();
  assert.equal(aborted, true);
  assert.equal(f.runtime.snapshot().connecting, false);
  await assert.rejects(f.runtime.execute({ type: 'reset' }), /stopping/);
});

test('add layer writes the configured keys once, keeps keys working, and blocks reconfiguration meanwhile', async (t) => {
  const target = { deviceType: 'codex_micro', serial: 'SN1', profileIndex: 0 };
  let finish;
  const f = fixture(t);
  await f.runtime.start();
  await assert.rejects(f.runtime.execute({ type: 'addLayer', keyCount: 3, ...target }), /key count changed\. No layer was sent/);
  await f.runtime.execute({ type: 'configure', keyCount: 3 });
  await waitFor(() => f.runtime.snapshot().connected);
  const device = f.devices.at(-1);
  device.target = target;
  device.layers = [];
  let layerPending;
  const setLighting = device.setLighting.bind(device);
  device.setLighting = async (slots) => {
    await layerPending;
    await setLighting(slots);
  };
  device.addLayer = (definition, expected) => {
    device.layers.push({ definition, expected });
    layerPending = new Promise((resolve) => { finish = resolve; });
    return layerPending;
  };
  assert.deepEqual(f.runtime.snapshot().layerTarget, target);
  await assert.rejects(f.runtime.execute({ type: 'addLayer', keyCount: 2, ...target }), /key count changed\. No layer was sent/);

  const adding = f.runtime.execute({ type: 'addLayer', keyCount: 3, ...target });
  await waitFor(() => finish);
  t.after(() => finish());
  assert.deepEqual(device.layers[0].expected, target);
  assert.deepEqual(device.layers[0].definition.smartActions.map(({ payload }) => payload.id), ['vscode00', 'vscode01', 'vscode02']);
  await assert.rejects(f.runtime.execute({ type: 'addLayer', keyCount: 3, ...target }), /already being added/);
  await assert.rejects(f.runtime.execute({ type: 'configure', keyCount: 4 }), /wait for it to finish/);
  const writes = device.writes.length;
  const opening = (async () => {
    await f.sources[0].emit(active());
    await f.sources[0].emit({ turns: [{ id: 'turn', state: 'complete', responseParts: [] }] });
    await f.runtime.execute({ type: 'open', slot: 0 });
    await f.runtime.execute({ type: 'open', slot: 0 });
  })();
  try {
    await waitFor(() => f.opened.length === 2);
    assert.equal(device.writes.length, writes, 'lighting is deferred while Input serializes the layer write');
  } finally {
    finish();
  }
  const refreshed = device.refreshed;
  await Promise.all([adding, opening]);
  assert.equal(device.layers.length, 1);
  assert.equal(device.writes.at(-1)[0].color, STATES.idle.color, 'latest state is painted after the layer write');
  assert.equal(device.refreshed, refreshed + 1, 'newly mapped keys are repainted');

  device.addLayer = async () => { throw new Error('Input refused the layer: full'); };
  await assert.rejects(f.runtime.execute({ type: 'addLayer', keyCount: 3, ...target }), /full/);
  await f.runtime.execute({ type: 'configure', keyCount: 4 });
});
