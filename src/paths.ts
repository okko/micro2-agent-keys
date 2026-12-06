import * as path from 'node:path';

export function agentHostRegistryPath(
  globalStoragePath: string, configured?: string, platform: NodeJS.Platform = process.platform,
): string {
  const paths = platform === 'win32' ? path.win32 : path.posix;
  if (configured) {
    if (!paths.isAbsolute(configured)) throw new Error('AgentKeys: Agent Host Registry must be an absolute path');
    return configured;
  }
  // globalStorageUri also respects --user-data-dir and VS Code profiles.
  let directory = globalStoragePath;
  while (paths.dirname(directory) !== directory) {
    if (paths.basename(directory) === 'User') return paths.join(paths.dirname(directory), 'agent-host', 'local-endpoint');
    directory = paths.dirname(directory);
  }
  throw new Error('Cannot locate VS Code user data; configure AgentKeys: Agent Host Registry in Settings');
}

export function sameProjectPath(left: string, right: string, platform: NodeJS.Platform = process.platform): boolean {
  if (platform !== 'win32') return path.posix.resolve(left) === path.posix.resolve(right);
  const normalize = (value: string): string => path.win32.resolve(value).replace(/[\\]+$/, '').toLowerCase();
  return normalize(left) === normalize(right);
}
