import { mkdir, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';

export const TESTED_BUILD = '9.6.0.4097';

export function contains(root, target) {
  const rel = path.relative(root, target);
  return rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
}

export function absoluteLocal(input) {
  if (typeof input !== 'string' || !path.isAbsolute(input) ||
      (process.platform === 'win32' && !/^[a-z]:[\\/]/i.test(input))) {
    throw new Error('Expected an absolute local path.');
  }
  if (process.platform === 'win32' && input.slice(2).includes(':')) {
    throw new Error('Alternate data streams are not supported.');
  }
  return path.resolve(input);
}

export async function checked(root, input, kind = 'file') {
  const candidate = absoluteLocal(input);
  if (!contains(root, candidate)) throw new Error('Path is outside the allowed directory.');
  const actual = await realpath(candidate);
  if (!contains(root, actual)) throw new Error('Path resolves outside the allowed directory.');
  const info = await stat(actual);
  if (!(kind === 'directory' ? info.isDirectory() : info.isFile())) {
    throw new Error(`Expected a ${kind}.`);
  }
  return actual;
}

export function configuration(env = process.env) {
  const local = env.LOCALAPPDATA || path.join(homedir(), 'AppData', 'Local');
  const app = path.join(local, 'CapCut', 'Apps', TESTED_BUILD);
  return {
    workspace: absoluteLocal(env.CAPCUT_MCP_WORKSPACE || path.join(local, 'UltimateCapCutMCP')),
    library: absoluteLocal(env.CAPCUT_MCP_LIBRARY ||
      path.join(local, 'CapCut', 'User Data', 'Projects', 'com.lveditor.draft')),
    app: absoluteLocal(env.CAPCUT_MCP_APP_DIR || app),
    ffprobe: env.CAPCUT_MCP_FFPROBE ? absoluteLocal(env.CAPCUT_MCP_FFPROBE) : 'ffprobe',
    ffmpeg: env.CAPCUT_MCP_FFMPEG ? absoluteLocal(env.CAPCUT_MCP_FFMPEG) : 'ffmpeg',
    fonts: path.join(env.WINDIR || 'C:/Windows', 'Fonts'),
    batchMode: env.CAPCUT_MCP_BATCH_MODE === '1',
  };
}

export async function workspaceOf(config) {
  await mkdir(config.workspace, { recursive: true });
  const workspace = await realpath(config.workspace);
  const library = await realpath(config.library).catch(error => {
    if (error.code === 'ENOENT') return config.library;
    throw error;
  });
  if (contains(library, workspace) || contains(workspace, library)) {
    throw new Error('Use a dedicated workspace separate from the CapCut draft library.');
  }
  return workspace;
}
