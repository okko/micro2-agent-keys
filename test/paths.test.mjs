import assert from 'node:assert/strict';
import test from 'node:test';
import { agentHostRegistryPath, sameProjectPath } from '../dist/paths.js';
import { buildProjectUrl, buildSessionUrl } from '../dist/session-url.js';

test('project links preserve native paths and exact session resources on both platforms', () => {
  const id = '00000000-0000-4000-8000-000000000001';
  const resource = `agent-host-copilotcli:/${id}#chat?value=%25&other=1`;
  for (const [platform, cwd, expectedPath] of [
    ['darwin', '/tmp/space \u00e9/%20#?\\project', '/tmp/space \u00e9/%20#?\\project'],
    ['win32', 'C:\\Users\\space \u00e9\\%20#project', '/C:/Users/space \u00e9/%20#project'],
    ['win32', 'd:/projects/mixed\\separators', '/d:/projects/mixed/separators'],
    ['win32', '\\\\server\\share\\space \u00e9\\%20#project', '//server/share/space \u00e9/%20#project'],
  ]) {
    for (const scheme of ['vscode', 'vscode-insiders']) {
      const project = new URL(buildProjectUrl(cwd, scheme, platform));
      assert.equal(project.host, 'file');
      assert.equal(decodeURIComponent(project.pathname), expectedPath);
      assert.equal(project.search, '');
      assert.equal(project.hash, '');
      const url = new URL(buildSessionUrl(cwd, id, resource, scheme, platform));
      assert.equal(url.pathname, project.pathname);
      assert.equal(url.protocol, `${scheme}:`);
      assert.equal(url.searchParams.get('session'), resource);
      assert.equal(url.hash, '');
      // VS Code uriToFsPath removes the drive's leading slash and converts separators.
      const native = platform === 'win32'
        ? decodeURIComponent(url.pathname).replace(/^\/([a-z]:)/i, '$1').replaceAll('/', '\\')
        : decodeURIComponent(url.pathname);
      assert.equal(native, platform === 'win32' ? cwd.replaceAll('/', '\\') : cwd);
    }
  }
});

test('project links reject relative, ambiguous and device-namespace paths', () => {
  for (const cwd of ['relative', 'C:relative', '/rooted', '\\rooted', '\\\\server',
    '\\\\?\\C:\\project', '\\\\.\\pipe\\test', 'C:\\bad?name']) {
    assert.throws(() => buildProjectUrl(cwd, 'vscode', 'win32'), /path/);
  }
  assert.throws(() => buildProjectUrl('/tmp/\0project', 'vscode', 'darwin'), /path/);
  assert.throws(() => buildProjectUrl('/tmp/project', 'invalid scheme', 'darwin'), /scheme/);
});

test('registry discovery supports native user data, profiles, custom directories and overrides', () => {
  for (const [platform, storage, expected] of [
    ['darwin', '/Users/test/Library/Application Support/Code/User/globalStorage/id',
      '/Users/test/Library/Application Support/Code/agent-host/local-endpoint'],
    ['win32', 'C:\\Users\\test\\AppData\\Roaming\\Code\\User\\globalStorage\\id',
      'C:\\Users\\test\\AppData\\Roaming\\Code\\agent-host\\local-endpoint'],
    ['win32', 'D:\\custom data\\User\\profiles\\profile-id\\globalStorage\\id',
      'D:\\custom data\\agent-host\\local-endpoint'],
    ['win32', '\\\\server\\share\\Code\\User\\globalStorage\\id',
      '\\\\server\\share\\Code\\agent-host\\local-endpoint'],
  ]) {
    assert.equal(agentHostRegistryPath(storage, '', platform), expected);
    assert.equal(agentHostRegistryPath(storage, expected, platform), expected);
    assert.throws(() => agentHostRegistryPath(storage, 'relative', platform), /absolute/);
  }
  assert.throws(() => agentHostRegistryPath('C:\\missing\\globalStorage', '', 'win32'), /Cannot locate/);
});

test('Windows project matching handles casing and separators without changing POSIX matching', () => {
  assert.equal(sameProjectPath('C:\\Users\\Test\\Project', 'c:/users/test/project/', 'win32'), true);
  assert.equal(sameProjectPath('\\\\SERVER\\Share\\Project', '//server/share/project', 'win32'), true);
  assert.equal(sameProjectPath('C:\\project', 'D:\\project', 'win32'), false);
  assert.equal(sameProjectPath('/Users/test/Project', '/Users/test/project', 'darwin'), false);
});
