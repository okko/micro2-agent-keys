const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vscode = require('vscode');

async function run() {
  assert.equal(typeof globalThis.WebSocket, 'function', 'InputKit requires the host WebSocket implementation');
  const extension = vscode.extensions.getExtension('okko.agent-keys');
  assert.ok(extension, 'AgentKeys must be discovered by the real extension host');
  await extension.activate();
  assert.equal(extension.isActive, true);
  const commands = await vscode.commands.getCommands(true);
  for (const command of ['showStatus', 'configureKeys', 'addLayer', 'reset', 'restart', 'showLogs',
    'forgetAuthorization', 'configureClaudeHooks']) {
    assert.ok(commands.includes(`eu.okko.agentkeys.${command}`), `Missing command: ${command}`);
  }
  assert.ok(commands.includes('workbench.view.extension.eu-okko-agentkeys'), 'Activity Bar container must be registered, not silently moved to Explorer');
  await vscode.commands.executeCommand('workbench.view.extension.eu-okko-agentkeys');
  await vscode.commands.executeCommand('eu.okko.agentkeys.showStatus');
  const directory = path.join(os.homedir(), '.local', 'state', 'eu.okko.agentkeys');
  const endpoint = path.join(directory, 'claude-hooks-endpoint.json');
  for (let attempt = 0; attempt < 100 && !fs.existsSync(endpoint); attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.ok(fs.existsSync(endpoint), 'Core runtime and optional hook receiver must start without external Node');
  for (const file of ['dist/claude-hook.cjs', 'dist/licenses/input-kit-LICENSE',
    'dist/licenses/ws-LICENSE', 'dist/licenses/agent-host-protocol-LICENSE']) {
    assert.ok(fs.existsSync(path.join(extension.extensionPath, file)), `Packaged file missing: ${file}`);
  }
  console.log('AgentKeys extension-host smoke test passed: activated, commands registered, sidebar opened.');
  if (process.env.AGENTKEYS_SMOKE_RESULT) {
    fs.writeFileSync(process.env.AGENTKEYS_SMOKE_RESULT, JSON.stringify({
      extension: extension.id, version: extension.packageJSON.version, platform: process.platform,
    }));
  }
}

exports.run = async () => {
  try {
    await run();
  } catch (error) {
    const diagnostic = error instanceof Error ? error.stack ?? error.message : String(error);
    console.error('AgentKeys extension-host smoke test failed:', diagnostic);
    if (process.env.AGENTKEYS_SMOKE_RESULT) {
      try {
        fs.writeFileSync(`${process.env.AGENTKEYS_SMOKE_RESULT}.failure.log`, diagnostic);
      } catch (writeError) {
        console.error('Could not write smoke-test failure report:', writeError);
      }
    }
    throw error;
  }
};
