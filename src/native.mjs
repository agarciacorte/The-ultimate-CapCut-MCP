import { access, link, lstat, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import path from 'node:path';
import { absoluteLocal, checked, contains, TESTED_BUILD } from './config.mjs';
import { UUID, sha256 } from './projects.mjs';
import { BatchSession, launchCapCut } from './batch-session.mjs';

const exec = promisify(execFile);
const MAX_BUFFER = 32 * 1024 * 1024;
const NUM = /^-?(?:\d+(?:\.\d+)?|\.\d+)(?:px|%|x|deg)?$/i;
const TIME = /^\d+(?:\.\d+)?(?:us|ms|s)$/i;
const ID = value => UUID.test(value);
const number = value => NUM.test(value);
const time = value => TIME.test(value);
const text = value => value.length <= 2000 && !/^--/.test(value);
const color = value => /^#[\da-f]{6}(?:[\da-f]{2})?$/i.test(value);
const positiveInt = value => /^\d{1,5}$/.test(value) && Number(value) > 0;
const paths = new Set(['--resource', '--font']);

// Fixed command and option names. Path arguments get a separate filesystem check.
const edits = new Map([
  ['video translate', { '--seg-id': ID, '--x': number, '--y': number }],
  ['video scale', { '--seg-id': ID, '--scale': number }],
  ['video replace', { '--seg-id': ID, '--resource': text, '--source-start': time,
    '--width': positiveInt, '--height': positiveInt }],
  ['video volume', { '--seg-id': ID, '--linear': number }],
  ['audio volume', { '--seg-id': ID, '--linear': number }],
  ['text add', { '--content': text, '--track': value => /^\d{1,3}$/.test(value),
    '--start': time, '--duration': time, '--text-type': value => /^(text|subtitle)$/.test(value),
    '--wrap-width': number, '--background-color': color, '--background-alpha': number }],
  ['text content', { '--seg-id': ID, '--content': text }],
  ['text translate', { '--seg-id': ID, '--x': number, '--y': number }],
  ['text style', { '--seg-id': ID, '--font': text, '--size': number, '--color': color,
    '--alignment': value => /^(left|center|right)$/.test(value),
    '--background-style': value => /^(square|wrap|1|2)$/.test(value), '--background-color': color,
    '--background-alpha': number, '--background-radius': number, '--outline-width': number,
    '--line-spacing': number }],
  ['keyframe add', { '--seg-id': ID, '--animated-property': value => /^[a-z][\w-]{0,40}$/i.test(value),
    '--points': value => /^[\d\s.,:xusm%+\-]+$/i.test(value),
    '--curve': value => /^[a-z][\w-]{0,30}$/i.test(value) }],
]);

export const supportedEdits = [...edits.keys()].map(command => 'draft ' + command);

export function validateEdit(args, helpOnly = false) {
  if (args[0] !== 'draft' || !edits.has(args.slice(1, 3).join(' '))) {
    throw new Error('Supported commands: ' + supportedEdits.join(', '));
  }
  if (helpOnly) {
    if (args.length !== 3) throw new Error('Help accepts exactly the three command tokens.');
    return [];
  }
  if (args.length < 5 || args.length % 2 === 0) throw new Error('Use explicit flag/value pairs.');
  const allowed = edits.get(args.slice(1, 3).join(' '));
  const supplied = new Map();
  for (let i = 3; i < args.length; i += 2) {
    const [flag, value] = args.slice(i, i + 2);
    if (!Object.hasOwn(allowed, flag) || supplied.has(flag) || typeof value !== 'string' ||
        value.includes('\0') || !allowed[flag](value)) {
      throw new Error(`Unsupported, repeated, or invalid option: ${flag}`);
    }
    supplied.set(flag, value);
  }
  const command = args.slice(1, 3).join(' ');
  const required = {
    'video translate': ['--x', '--y'], 'text translate': ['--x', '--y'], 'video scale': ['--scale'],
    'video replace': ['--resource', '--source-start', '--width', '--height'],
    'video volume': ['--linear'], 'audio volume': ['--linear'], 'text content': ['--content'],
    'text add': ['--track', '--content', '--start', '--duration', '--text-type'],
    'keyframe add': ['--animated-property', '--points'],
  }[command] ?? [];
  const requiredFlags = command === 'text add' ? required : ['--seg-id', ...required];
  if (requiredFlags.some(flag => !supplied.has(flag)) || supplied.size < 2) {
    throw new Error('The selected command is missing required options.');
  }
  return [...supplied].filter(([flag]) => paths.has(flag));
}

export async function resolveResource(value, roots, isFont = false) {
  if (!value.startsWith('local://')) throw new Error('Use local:// followed by an absolute path.');
  const candidate = absoluteLocal(value.slice(8));
  const ext = path.extname(candidate).toLowerCase();
  const extensions = isFont ? ['.ttf', '.otf'] : ['.mp4', '.mov', '.mkv', '.webm', '.png', '.jpg', '.jpeg', '.webp'];
  if (!extensions.includes(ext)) throw new Error('Unsupported local resource type.');
  const actual = await realpath(candidate);
  if (!roots.some(root => contains(root, actual)) || !(await lstat(actual)).isFile()) {
    throw new Error('Local resource resolves outside the allowed roots.');
  }
  return 'local://' + actual;
}

export function rangeFor(duration, { start_seconds = 0, end_seconds }) {
  const start = Math.round(start_seconds * 1e6);
  const end = end_seconds === undefined ? duration : Math.round(end_seconds * 1e6);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= end || end > duration) {
    throw new Error('Export range must be inside the native timeline, with end after start.');
  }
  return { start, end };
}

export async function tool(file, args, timeout = 30_000) {
  return exec(file, args, { windowsHide: true, timeout, maxBuffer: MAX_BUFFER, encoding: 'utf8' });
}

const LIMIT_MESSAGE = 'DRAFT_SESSION_LIMIT: save open work, exit CapCut fully, then retry the same project ID.';
class SessionLimit extends Error {
  constructor(beforeExecution = false) { super(LIMIT_MESSAGE); this.beforeExecution = beforeExecution; }
}

async function available(file, args) {
  try { await tool(file, args, 5_000); return true; } catch { return false; }
}

export class Native {
  constructor(config, projects) {
    this.config = config;
    this.projects = projects;
    this.client = path.join(config.app, 'Resources', 'common_agent', 'resources', 'lyra-cli-ipc', 'lyraCliIpcClient.mjs');
    this.bun = path.join(config.app, 'bun.exe');
    this.exe = path.join(config.app, 'CapCut.exe');
    this.active = new Set();
    this.batch = config.batchMode && process.platform === 'win32' ? new BatchSession(this.exe) : null;
    this.lifecyclePending = false;
    this.batchRestarts = 0;
    this.disconnected = false;
  }

  async health() {
    const [cli, runtime, app] = await Promise.all([this.client, this.bun, this.exe].map(
      file => access(file).then(() => true, () => false),
    ));
    const [ffprobe, ffmpeg] = await Promise.all([
      available(this.config.ffprobe, ['-version']), available(this.config.ffmpeg, ['-version']),
    ]);
    return { platform: process.platform, tested_build: TESTED_BUILD,
      native_client_present: cli, bundled_runtime_present: runtime, app_present: app,
      tested_build_selected: path.basename(this.config.app) === TESTED_BUILD,
      ffprobe_present: ffprobe, ffmpeg_present: ffmpeg, ipc_connected: null,
      batch_mode: Boolean(this.batch), batch_owned: Boolean(this.batch?.owner), batch_restarts: this.batchRestarts,
      app_directory: this.config.app, library: this.config.library, workspace: this.projects.workspace };
  }

  async start() {
    if (process.platform !== 'win32') throw new Error('Native CapCut operations require Windows.');
    if (this.batch) return this.lifecycle(() => this.batch.start());
    await launchCapCut(this.exe);
    return { launched: true };
  }

  async stopBatch() {
    if (!this.batch) throw new Error('BATCH_DISABLED: enable dedicated batch mode to use this tool.');
    return this.lifecycle(() => this.batch.stop());
  }

  async lifecycle(action) {
    if (this.lifecyclePending || this.active.size) throw new Error('BATCH_BUSY: wait for the active native operation.');
    this.lifecyclePending = true;
    try { return await action(); }
    finally { this.lifecyclePending = false; }
  }

  async close() {
    this.disconnected = true;
    if (this.batch?.owner && !this.active.size && !this.lifecyclePending) {
      await this.stopBatch().catch(error => process.stderr.write(error.message + '\n'));
    }
  }

  async exclusive(id, operation) {
    if (this.disconnected || this.lifecyclePending || this.active.has(id) || (this.batch && this.active.size)) {
      throw new Error('PROJECT_BUSY: wait for the current native operation.');
    }
    this.active.add(id);
    try { return await operation(); }
    finally {
      this.active.delete(id);
      if (this.disconnected) await this.close();
    }
  }

  async invoke(project, args, options) {
    try {
      return await this.invokeOnce(project, args, options);
    } catch (error) {
      if (!(error instanceof SessionLimit) || !error.beforeExecution || !this.batch?.owner) throw error;
      // CapCut explicitly rejected the bind, so the original edit or export
      // never ran. Recovery retries that command once and only once.
      await this.batch.stop();
      await this.batch.start();
      this.batchRestarts++;
      let current;
      for (let attempt = 0; ; attempt++) {
        try {
          current = await this.projects.discover(project.project_id);
          await this.invokeOnce(current, ['draft', 'extract', 'summary', '--jq'], { timeout: 4_000 });
          break;
        } catch (probeError) {
          if (probeError instanceof SessionLimit || attempt >= 19) throw probeError;
          await delay(250);
        }
      }
      return this.invokeOnce(current, args, options);
    }
  }

  async invokeOnce(project, args, { timeout = 30_000, preview = false, help = false } = {}) {
    if (process.platform !== 'win32') throw new Error('Native CapCut operations require Windows.');
    if (!UUID.test(project.library_id)) throw new Error('Project must be registered before native calls.');
    const argv = [this.client, '--product', 'capcut', '--socket-timeout-seconds',
      String(Math.ceil(timeout / 1000) - 2), '--draft-id', project.library_id,
      ...(preview ? ['--preview-draft'] : []), '--', ...args];
    let output;
    try {
      ({ stdout: output } = await tool(this.bun, argv, timeout));
    } catch (error) {
      output = error.stdout;
      const stderr = String(error.stderr ?? '');
      if (!error.killed && /^Hint: IPC error code: draft_session_limit_reached\s*$/m.test(stderr)) {
        throw new SessionLimit(true);
      }
      if (/draft_session_limit_reached/i.test(stderr + String(output ?? ''))) throw new SessionLimit();
      if (error.killed) throw new Error('NATIVE_TIMEOUT: check CapCut and try again after it is idle.');
      if (!output) {
        const detail = String(error.stderr ?? '').trim();
        throw new Error(`Native client failed. Open CapCut and check healthcheck. ${detail.slice(-1000)}`);
      }
    }
    let data;
    try { data = JSON.parse(output); } catch {
      if (help && output.trim()) return { help: output };
      throw new Error('Native client returned an unexpected response. Check the installed build.');
    }
    if (data.err_code !== 0) {
      const message = String(data.err_msg ?? data.error ?? 'Unknown error');
      if (/draft_session_limit_reached/i.test(message)) throw new SessionLimit();
      throw new Error(`CapCut error ${data.err_code}: ${message}`);
    }
    return data;
  }

  inspect(id, preview = false) {
    return this.exclusive(id, async () => {
      const project = await this.projects.discover(id);
      const result = await this.invoke(project, ['draft', 'extract', 'summary', '--jq'], { preview });
      const rows = JSON.parse(result.result.json_result);
      return { project, rows };
    });
  }

  edit(id, args, help = false) {
    return this.exclusive(id, async () => {
      const references = validateEdit(args, help);
      const project = await this.projects.discover(id);
      if (project.frozen && !help) throw new Error('FROZEN_PROJECT: edit a new copy.');
      const argv = [...args];
      for (const [flag, value] of references) {
        const roots = [this.projects.workspace];
        const assets = await realpath(path.join(project.target, 'assets')).catch(() => null);
        if (assets && contains(project.target, assets)) roots.push(assets);
        if (flag === '--font') {
          const fonts = await realpath(this.config.fonts).catch(() => null);
          if (fonts) roots.push(fonts);
        }
        argv[argv.indexOf(flag) + 1] = await resolveResource(value, roots, flag === '--font');
      }
      if (help) argv.push('--help');
      return this.invoke(project, argv, { help, timeout: help ? 30_000 : 120_000 });
    });
  }

  export(options) {
    return this.exclusive(options.project_id, async () => {
      const project = await this.projects.discover(options.project_id);
      const { start, end } = rangeFor(project.duration_us, options);
      if ((options.width === undefined) !== (options.height === undefined)) {
        throw new Error('Set both export dimensions or omit both.');
      }
      const final = absoluteLocal(options.output_file);
      const parent = await checked(this.projects.workspace, path.dirname(final), 'directory');
      const output = path.join(parent, path.basename(final));
      if (path.extname(output).toLowerCase() !== '.mp4') throw new Error('Use an .mp4 output path.');
      const receipt = output + '.capcut-export.json';
      for (const file of [output, receipt]) {
        try { await lstat(file); throw new Error('OUTPUT_EXISTS: choose a new MP4 name.'); }
        catch (error) { if (error.code !== 'ENOENT') throw error; }
      }
      if (!await available(this.config.ffprobe, ['-version'])) throw new Error('Install FFprobe or set CAPCUT_MCP_FFPROBE.');
      if (options.verify_decode && !await available(this.config.ffmpeg, ['-version'])) {
        throw new Error('Full decode requires FFmpeg on PATH or CAPCUT_MCP_FFMPEG.');
      }
      const stage = await mkdtemp(path.join(parent, '.capcut-mcp-export-'));
      const temp = path.join(stage, 'video.mp4');
      try {
        const args = ['draft', 'export', '--output', temp, '--codec', options.codec, '--quality', options.quality,
          '--start', start + 'us', '--end', end + 'us', '--timeout', '12min', '--jq'];
        for (const option of ['width', 'height', 'fps', 'bitrate']) {
          if (options[option] !== undefined) args.push('--' + option, String(options[option]));
        }
        await this.invoke(project, args, { timeout: 900_000 });
        const { stdout } = await tool(this.config.ffprobe, ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', temp]);
        const probe = JSON.parse(stdout);
        const video = probe.streams.find(stream => stream.codec_type === 'video');
        const expected = (end - start) / 1e6;
        const actual = Number(probe.format.duration);
        const [numerator, denominator] = String(video?.avg_frame_rate ?? '').split('/').map(Number);
        const fps = numerator / denominator;
        if (!video || !Number.isFinite(actual) || Math.abs(actual - expected) > 0.12 ||
            video.codec_name !== options.codec || Number(probe.format.size) <= 0 ||
            (options.width && (video.width !== options.width || video.height !== options.height)) ||
            (options.fps && (!Number.isFinite(fps) || Math.abs(fps - options.fps) > 0.05))) {
          throw new Error('Native MP4 failed independent validation for duration, codec, resolution, or FPS.');
        }
        if (options.verify_decode) {
          await tool(this.config.ffmpeg, ['-v', 'error', '-xerror', '-i', temp, '-map', '0:v:0', '-map', '0:a?', '-f', 'null', '-'], 900_000);
        }
        const proof = { renderer: 'capcut_native_lyra', project_id: project.project_id, file: output,
          sha256: await sha256(temp), full_decode_verified: options.verify_decode, expected_duration_seconds: expected,
          video: { codec: video.codec_name, width: video.width, height: video.height, fps },
          duration_seconds: actual, bytes: Number(probe.format.size) };
        const localProof = path.join(stage, 'proof.json');
        await writeFile(localProof, JSON.stringify(proof, null, 2) + '\n', { flag: 'wx' });
        // Hard links publish already-complete files and fail if either output exists.
        await link(localProof, receipt);
        try {
          await link(temp, output);
        } catch (error) {
          await rm(receipt, { force: true });
          throw error;
        }
        return { ...proof, receipt };
      } finally {
        await rm(stage, { recursive: true, force: true });
      }
    });
  }
}
