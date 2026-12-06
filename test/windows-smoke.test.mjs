import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import test from 'node:test';

const require = createRequire(import.meta.url);

test('extension-host smoke failure writes the assertion stack and still rejects', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'agentkeys-smoke-report-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const result = path.join(directory, 'smoke-passed.json');
  const module = { exports: {} };
  const errors = [];
  vm.runInNewContext(fs.readFileSync(new URL('./extension-smoke.cjs', import.meta.url), 'utf8'), {
    exports: module.exports,
    require: (name) => name === 'vscode' ? { extensions: { getExtension() {} } } : require(name),
    process: { env: { AGENTKEYS_SMOKE_RESULT: result } },
    WebSocket: function () {},
    Error,
    console: { error: (...args) => errors.push(args) },
  });
  await assert.rejects(module.exports.run(), /AgentKeys must be discovered/);
  assert.equal(fs.existsSync(result), false);
  const report = fs.readFileSync(`${result}.failure.log`, 'utf8');
  assert.match(report, /AssertionError/);
  assert.match(report, /AgentKeys must be discovered/);
  assert.match(report, /at run/);
  assert.equal(errors[0][0], 'AgentKeys extension-host smoke test failed:');
});

test('smoke checks packaged files using the Extension API and reports missing files', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'agentkeys-smoke-api-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const extensionPath = path.join(directory, 'extension');
  const files = ['dist/claude-hook.cjs', 'dist/licenses/input-kit-LICENSE',
    'dist/licenses/ws-LICENSE', 'dist/licenses/agent-host-protocol-LICENSE'];
  for (const file of [...files.map((name) => path.join(extensionPath, name)),
    path.join(directory, '.local/state/eu.okko.agentkeys/claude-hooks-endpoint.json')]) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '');
  }
  const result = path.join(directory, 'smoke-passed.json');
  const extension = {
    id: 'okko.agent-keys', extensionPath, packageJSON: { version: 'test' }, isActive: false,
    async activate() { this.isActive = true; },
  };
  const commands = ['showStatus', 'configureKeys', 'addLayer', 'reset', 'restart', 'showLogs',
    'forgetAuthorization', 'configureClaudeHooks'].map((name) => `eu.okko.agentkeys.${name}`);
  commands.push('workbench.view.extension.eu-okko-agentkeys');
  const vscode = {
    extensions: { getExtension: () => extension },
    commands: { async getCommands() { return commands; }, async executeCommand() {} },
  };
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(new URL('./extension-smoke.cjs', import.meta.url), 'utf8'), {
    exports: module.exports,
    require: (name) => name === 'vscode' ? vscode :
      name === 'node:os' ? { homedir: () => directory } : require(name),
    process: { env: { AGENTKEYS_SMOKE_RESULT: result }, platform: process.platform },
    WebSocket: function () {}, Error, console: { log() {}, error() {} },
  });
  await module.exports.run();
  assert.equal(JSON.parse(fs.readFileSync(result)).extension, extension.id);
  fs.rmSync(result);
  fs.rmSync(path.join(extensionPath, files[0]));
  await assert.rejects(module.exports.run(), /Packaged file missing: dist\/claude-hook.cjs/);
  assert.equal(fs.existsSync(result), false);
});

test('Windows launcher prints captured process errors in public diagnostics and fails', {
  skip: process.platform !== 'win32' ? 'Requires Windows PowerShell and Start-Process' : false,
}, (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'agentkeys-smoke-launcher-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const fixture = path.join(directory, 'fixture');
  for (const name of ['package.json', 'dist/extension.cjs', 'dist/claude-hook.cjs',
    'dist/licenses/ws-LICENSE', 'dist/licenses/input-kit-LICENSE', 'dist/licenses/input-kit-NOTICE',
    'dist/licenses/agent-host-protocol-LICENSE']) {
    const target = path.join(fixture, 'extension', name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, name === 'package.json' ? '{}' : '');
  }
  fs.writeFileSync(path.join(fixture, 'extension.vsixmanifest'), '<PackageManifest/>');
  const vsix = path.join(directory, 'fixture.vsix');
  const zip = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    'Add-Type -AssemblyName System.IO.Compression.FileSystem; ' +
    '[IO.Compression.ZipFile]::CreateFromDirectory($env:SMOKE_FIXTURE, $env:SMOKE_VSIX)'], {
    encoding: 'utf8', timeout: 30_000,
    env: { ...process.env, SMOKE_FIXTURE: fixture, SMOKE_VSIX: vsix },
  });
  assert.ifError(zip.error);
  assert.equal(zip.status, 0, zip.stdout + zip.stderr);
  // Node rejects the editor-only flags: no editor download or real VS Code is needed.
  const launched = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', path.resolve('scripts/windows-smoke.ps1'), '-Vsix', vsix, '-CodeExecutable', process.execPath], {
    encoding: 'utf8', timeout: 30_000,
    env: { ...process.env, TEMP: directory, TMP: directory },
  });
  assert.ifError(launched.error);
  assert.notEqual(launched.status, 0);
  assert.match(launched.stdout, /::group::Smoke diagnostic: vscode-stderr\.log/);
  assert.match(launched.stdout, /bad option: --extensionDevelopmentPath/);
  assert.match(launched.stderr, /VSIX smoke test exited with code 9\b/);
});
