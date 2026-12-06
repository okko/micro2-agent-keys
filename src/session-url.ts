import * as path from 'path';

export const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function buildProjectUrl(cwd: string, scheme = 'vscode', platform: NodeJS.Platform = process.platform): string {
  const paths = platform === 'win32' ? path.win32 : path.posix;
  if (!paths.isAbsolute(cwd)) throw new Error('project path is not absolute');
  if (cwd.includes('\0')) throw new Error('invalid project path');
  let uriPath = cwd;
  if (platform === 'win32') {
    uriPath = cwd.replaceAll('\\', '/');
    if (!/^[a-z]:\//i.test(uriPath) && !/^\/\/[^/]+\/[^/]+/.test(uriPath)) {
      throw new Error('project path must include a Windows drive or UNC share');
    }
    if (/^\/\/[?.]\//.test(uriPath) || /[<>:"|?*]/.test(uriPath.replace(/^[a-z]:/i, ''))) {
      throw new Error('unsupported Windows project path');
    }
    if (!uriPath.startsWith('/')) uriPath = `/${uriPath}`;
  }
  if (!/^[a-z][a-z0-9+.-]*$/i.test(scheme)) throw new Error('invalid VS Code URI scheme');
  // Encode each segment, including literal percent signs, before VS Code decodes it.
  return `${scheme}://file${uriPath.split('/').map(encodeURIComponent).join('/')}`;
}

export function buildSessionUrl(
  cwd: string, sessionId: string, resource: string, scheme = 'vscode',
  platform: NodeJS.Platform = process.platform,
): string {
  if (!SESSION_ID.test(sessionId)) throw new Error('invalid VS Code session id');
  if (!resource) throw new Error('missing advertised VS Code session resource');
  const url = new URL(buildProjectUrl(cwd, scheme, platform));
  url.searchParams.set('session', resource);
  return url.toString();
}
