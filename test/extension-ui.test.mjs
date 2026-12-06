import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import http from 'node:http';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import test from 'node:test';

const require = createRequire(import.meta.url);

test('bundled extension activates with six keys, attempts connection, renders live rows, and disposes', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'agentkeys-extension-ui-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const registered = new Map();
  const errors = [];
  const warnings = [];
  const executed = [];
  const launched = [];
  let claudeEnabled = true;
  let credentialReads = 0;
  let provider;
  const vscode = {
    EventEmitter: class { event = () => ({ dispose() {} }); fire() {} dispose() {} },
    TreeItem: class { constructor(label) { this.label = label; } },
    ThemeIcon: class { constructor(id, color) { this.id = id; this.color = color; } },
    ThemeColor: class { constructor(id) { this.id = id; } },
    window: {
      createOutputChannel: () => ({ appendLine() {}, show() {}, dispose() {} }),
      createTreeView(_id, options) { provider = options.treeDataProvider; return { dispose() {} }; },
      async showErrorMessage(message) { errors.push(message); },
      async showWarningMessage(message, options) { warnings.push({ message, options }); return undefined; },
    },
    commands: {
      registerCommand(id, handler) { registered.set(id, handler); return { dispose() {} }; },
      async executeCommand(...args) { executed.push(args); },
    },
    workspace: {
      workspaceFolders: [{ uri: {
        scheme: 'file',
        fsPath: process.platform === 'win32' ? directory.toUpperCase().replaceAll('\\', '/') : directory,
      } }],
      getConfiguration: () => ({ get: () => '' }),
      onDidChangeConfiguration: () => ({ dispose() {} }),
    },
    extensions: {
      getExtension: (id) => id === 'anthropic.claude-code' && claudeEnabled ? { async activate() {} } : undefined,
    },
    Uri: { parse: (url) => new URL(url) },
    env: { uriScheme: 'vscode-insiders', async openExternal(uri) { launched.push(uri); return true; } },
  };
  const context = {
    asAbsolutePath: (relative) => path.resolve(relative),
    subscriptions: [],
    globalStorageUri: { fsPath: path.join(directory, 'Code', 'User', 'globalStorage', 'okko.agent-keys') },
    secrets: {
      async get() {
        credentialReads++;
        throw new Error('Test credential store unavailable');
      },
    },
  };
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(new URL('../dist/extension.cjs', import.meta.url), 'utf8'), {
    module, exports: module.exports,
    require(name) {
      if (name === 'vscode') return vscode;
      if (name === 'node:os') return { ...os, homedir: () => directory };
      if (name === 'node:http') return {
        ...http,
        createServer(...args) {
          const server = http.createServer(...args);
          const listen = server.listen;
          server.listen = function (_port, ...rest) { return listen.call(this, 0, ...rest); };
          return server;
        },
      };
      return require(name);
    },
    process, Buffer, URL, AbortController, TextEncoder, TextDecoder,
    setTimeout, clearTimeout, setInterval, clearInterval, setImmediate, clearImmediate, console,
  });
  t.after(async () => {
    await module.exports.deactivate();
    for (const subscription of context.subscriptions) subscription.dispose();
  });
  module.exports.activate(context);
  for (let attempt = 0; attempt < 100 && !provider.state.snapshot?.inputError; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(provider.state.role, 'owner', JSON.stringify(provider.state));
  assert.equal(provider.state.snapshot.keyCount, 6);
  assert.ok(credentialReads > 0, 'activation attempts Input authorization without configuration');
  assert.match(provider.state.snapshot.inputError, /Test credential store unavailable/);
  const configure = provider.getChildren().find((row) => row.label === '6 configured keys');
  assert.equal(configure?.command.command, 'eu.okko.agentkeys.configureKeys');
  const defaultKeys = provider.getChildren().filter((row) => row.id?.startsWith('eu.okko.agentkeys.slot-'));
  assert.deepEqual(Array.from(defaultKeys, (row) => row.label), [
    'vscode00', 'vscode01', 'vscode02', 'vscode03', 'vscode04', 'vscode05',
  ]);
  assert.ok(registered.has('eu.okko.agentkeys.reset'));
  assert.ok(registered.has('eu.okko.agentkeys.restart'));
  await registered.get('eu.okko.agentkeys.openKey')('invalid');
  assert.match(errors[0], /Select a bound key/);
  assert.ok(registered.has('eu.okko.agentkeys.addLayer'));
  await registered.get('eu.okko.agentkeys.addLayer')();
  assert.match(errors[1], /report its current profile/);
  provider.update({
    role: 'follower', error: null,
    snapshot: {
      keyCount: 2, connected: true, connecting: false, inputError: null,
      registryPath: directory, availableSessions: 1, trackedSessions: 1, logs: [],
      slots: [
        { slot: 0, state: 'input', label: 'project', sessionId: 'session', cwd: '/tmp/project', runError: null },
        { slot: 1, state: 'idle' },
      ],
    },
  });
  const keys = provider.getChildren().filter((row) => row.id?.startsWith('eu.okko.agentkeys.slot-'));
  assert.deepEqual(Array.from(keys, (row) => row.label), ['vscode00', 'vscode01']);
  assert.equal(keys[0].description, 'input - project');
  assert.equal(keys[0].command.command, 'eu.okko.agentkeys.openKey');
  assert.equal(keys[0].command.arguments[0], 0);
  assert.equal(keys[0].iconPath.color.id, 'charts.orange');
  assert.equal(keys[1].command, undefined);
  assert.match(keys[0].tooltip, /\/tmp\/project/);
  await registered.get('eu.okko.agentkeys.addLayer')();
  assert.match(errors[2], /report its current profile/);
  provider.update({
    ...provider.state,
    snapshot: { ...provider.state.snapshot, keyCount: 15, layerTarget: { deviceType: 'codex_micro', serial: 'SN1', profileIndex: 1 } },
  });
  await registered.get('eu.okko.agentkeys.addLayer')();
  assert.equal(warnings.length, 1, 'cancelling the confirmation sends nothing');
  assert.match(warnings[0].message, /Add a new Agent Keys layer with 13 keys/);
  assert.equal(warnings[0].options.modal, true);
  assert.match(warnings[0].options.detail, /Device: codex_micro \(SN1\)\nProfile: 2\nKeys: vscode00–vscode12/);
  assert.match(warnings[0].options.detail, /Map vscode13–vscode14 manually/);
  assert.match(warnings[0].options.detail, /Existing layers are not changed/);
  const endpoint = JSON.parse(fs.readFileSync(path.join(
    directory, '.local', 'state', 'eu.okko.agentkeys', 'claude-hooks-endpoint.json',
  )));
  const sessionId = '00000000-0000-4000-8000-000000000001';
  for (const name of ['UserPromptSubmit', 'Stop']) {
    const response = await fetch(`http://127.0.0.1:${endpoint.port}/event`, {
      method: 'POST', headers: { authorization: `Bearer ${endpoint.token}` },
      body: JSON.stringify({ hook_event_name: name, session_id: sessionId, cwd: directory }),
    });
    assert.equal(response.status, 204);
  }
  claudeEnabled = false;
  await registered.get('eu.okko.agentkeys.openKey')(0);
  assert.match(errors.at(-1), /Install or enable Claude Code/);
  claudeEnabled = true;
  await registered.get('eu.okko.agentkeys.openKey')(0);
  await registered.get('eu.okko.agentkeys.openKey')(0);
  assert.deepEqual(executed, [
    ['claude-vscode.primaryEditor.open', sessionId],
    ['claude-vscode.primaryEditor.open', sessionId],
  ]);
  assert.ok(launched.every((uri) => uri.protocol === 'vscode-insiders:' &&
    fileURLToPath(`file://${uri.pathname}`) === directory));
});
