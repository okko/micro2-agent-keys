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
  assert.match(launched.stderr, /VSIX smoke test exited with code/);
});
