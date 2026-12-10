import {
  copyFile, lstat, mkdir, readFile, readdir, realpath, rename, rm, writeFile,
} from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { absoluteLocal, checked, contains, TESTED_BUILD } from './config.mjs';

export const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const OWNER = 'ultimate-capcut-mcp/1';
const MARKER = 'ultimate_capcut_mcp.json';
const MEDIA = new Set(['.mp4', '.mov', '.mkv', '.webm', '.wav', '.mp3', '.aac', '.m4a',
  '.png', '.jpg', '.jpeg', '.webp', '.ttf', '.otf']);
const CORE_FILES = ['draft_content.json', 'draft_meta_info.json', 'Timelines/project.json'];
const OPTIONAL_FILES = ['timeline_layout.json', 'draft_agency_config.json', 'draft_settings'];

export const forward = value => value.replaceAll('\\', '/');
export const readJson = async file => JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''));

export async function sha256(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

export async function atomicJson(file, data) {
  const temporary = file + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temporary, JSON.stringify(data, null, 2) + '\n', { flag: 'wx' });
    await rename(temporary, file);
  } finally {
    await rm(temporary, { force: true });
  }
}

async function exists(file) {
  try { await lstat(file); return true; }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}

export function validateName(name) {
  if (!/^[A-Za-z][A-Za-z0-9_-]{3,79}$/.test(name) || /^(COM|LPT)[1-9]$/i.test(name)) {
    throw new Error('Use a unique 4–80 character name starting with a letter.');
  }
  return name;
}

export function validateTimeline(content, registry) {
  if (!UUID.test(content.id) || !Number.isSafeInteger(content.duration) || content.duration <= 0 ||
      !Array.isArray(content.tracks) || !content.tracks.some(track => track.segments?.length) ||
      !content.materials || content.platform?.app_version !== '9.6.0') {
    throw new Error('Use a nonempty, readable CapCut 9.6 timeline.');
  }
  if (registry.main_timeline_id !== content.id || registry.timelines?.length !== 1 ||
      registry.timelines[0].id !== content.id) {
    throw new Error('Only one local timeline per project is supported.');
  }
  if (content.tracks.some(track => !['video', 'audio', 'text'].includes(track.type))) {
    throw new Error('The input contains a track type outside the supported local timeline.');
  }
}

export function findEntry(index, expectedPath, name) {
  const key = value => forward(path.resolve(value)).toLowerCase();
  const rows = (index.all_draft_store ?? []).filter(entry =>
    typeof entry.draft_fold_path === 'string' &&
    key(entry.draft_fold_path) === key(expectedPath) && entry.draft_name === name);
  if (rows.length !== 1) {
    throw new Error('REGISTRATION_PENDING: open CapCut Home and retry discovery.');
  }
  if (!UUID.test(rows[0].draft_id)) throw new Error('Unexpected CapCut library ID.');
  return rows[0];
}

async function listFiles(folder, prefix = '') {
  const files = [];
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    const relative = prefix + entry.name;
    const target = path.join(folder, entry.name);
    // On Windows, realpath also catches junctions outside the inspected folder.
    if (entry.isSymbolicLink() || !contains(folder, await realpath(target))) {
      throw new Error('Linked files and directories are unsupported in a project bundle.');
    }
    if (entry.isDirectory()) files.push(...await listFiles(target, relative + '/'));
    else if (entry.isFile()) files.push(relative);
    else throw new Error('Unsupported entry in project bundle.');
  }
  return files;
}

export async function checkedReceipt(workspace, input) {
  const file = await checked(workspace, input);
  const receipt = await readJson(file);
  if (receipt.schema !== 'video-editor.native-export/1' || receipt.native_build !== TESTED_BUILD ||
      !receipt.files || typeof receipt.files !== 'object' || Array.isArray(receipt.files)) {
    throw new Error('Expected a Video Editor native-export/1 receipt for CapCut 9.6.0.4097.');
  }
  const source = await checked(workspace, receipt.folder, 'directory');
  if (path.basename(source) !== 'native' || await exists(path.join(source, '.locked'))) {
    throw new Error('Use a closed generated native export.');
  }
  const actual = (await listFiles(source)).sort();
  if (JSON.stringify(actual) !== JSON.stringify(Object.keys(receipt.files).sort())) {
    throw new Error('Receipt does not match the complete native bundle.');
  }
  for (const relative of actual) {
    if (await sha256(path.join(source, relative)) !== receipt.files[relative]) {
      throw new Error(`Receipt checksum mismatch: ${relative}`);
    }
  }
  return { source, receipt };
}

function sourcePath(value, source) {
  if (value.startsWith('##_draftpath_placeholder_')) {
    const relative = value.replace(/^##_draftpath_placeholder_[^#]+_##[\\/]?/, '');
    const result = path.resolve(source, relative);
    if (!contains(source, result)) throw new Error('Invalid draft-relative resource.');
    return result;
  }
  if (path.isAbsolute(value)) return absoluteLocal(value);
  if (value.includes(':') || /^(?:[\\/]|\.\.)/.test(value)) {
    throw new Error('Only local media paths are supported.');
  }
  return path.resolve(source, value);
}

async function copyMedia(context, value, isFont) {
  const { config, source, stage, target, workspace, receipt } = context;
  const candidate = sourcePath(value, source);
  const actual = await realpath(candidate);
  const fontRoot = isFont ? await realpath(config.fonts).catch(() => null) : null;
  const allowed = contains(path.join(source, 'assets'), actual) || (!receipt && contains(workspace, actual)) ||
    (isFont && (contains(workspace, actual) || (fontRoot && contains(fontRoot, actual))));
  const extension = path.extname(actual).toLowerCase();
  if (!allowed || !MEDIA.has(extension) || !(await lstat(actual)).isFile()) {
    throw new Error('Stage every local clip or font in the bridge workspace before copying the project.');
  }
  const hash = await sha256(actual);
  if (receipt && !isFont && receipt.files[forward(path.relative(source, actual))] !== hash) {
    throw new Error('Project asset differs from its receipt.');
  }
  const filename = hash + extension;
  const copy = path.join(stage, 'assets', filename);
  if (!await exists(copy)) await copyFile(actual, copy);
  if (await sha256(copy) !== hash) throw new Error('Copied media failed verification.');
  return forward(path.join(target, 'assets', filename));
}

async function relocateMaterials(content, context) {
  for (const [kind, rows] of Object.entries(content.materials)) {
    if (!Array.isArray(rows)) throw new Error('Unsupported native material table.');
    for (const item of rows) {
      if (item.remote_url || item.web_url) throw new Error('Online materials are unsupported.');
      for (const [key, value] of Object.entries(item)) {
        if (typeof value !== 'string' || !value) continue;
        if (['path', 'media_path'].includes(key) && ['videos', 'audios', 'images'].includes(kind)) {
          item[key] = await copyMedia(context, value, false);
        } else if (key === 'font_path' && kind === 'texts') {
          item.font_path = await copyMedia(context, value, true);
        } else if (/(^|_)(path|url)$/.test(key) && /[\\/:]/.test(value) &&
                   key !== 'source_platform') {
          throw new Error(`Unsupported external reference in ${kind}.${key}.`);
        }
      }
    }
  }
}

export class Projects {
  constructor(config, workspace) {
    this.config = config;
    this.workspace = workspace;
    this.store = path.join(workspace, 'managed');
  }

  async library() { return realpath(this.config.library); }

  async get(id) {
    if (!UUID.test(id)) throw new Error('A managed project UUID is required.');
    const manifest = await checked(this.workspace, path.join(this.store, id.toLowerCase() + '.json'));
    const record = await readJson(manifest);
    if (record.owner !== OWNER || record.project_id !== id.toLowerCase()) throw new Error('Unmanaged project.');
    validateName(record.name);
    const library = await this.library();
    const expected = path.join(library, record.name);
    const target = await checked(library, expected, 'directory');
    if (path.relative(expected, target)) throw new Error('Managed draft folder has moved.');
    const marker = await readJson(await checked(target, path.join(target, MARKER)));
    if (marker.owner !== OWNER || marker.project_id !== record.project_id) {
      throw new Error('Project ownership marker does not match.');
    }
    return { ...record, target };
  }

  async discover(id) {
    const record = await this.get(id);
    const library = await this.library();
    let index;
    try { index = await readJson(await checked(library, path.join(library, 'root_meta_info.json'))); }
    catch (error) {
      if (error.code === 'ENOENT') throw new Error('REGISTRATION_PENDING: start CapCut Desktop.');
      throw error;
    }
    const entry = findEntry(index, record.target, record.name);
    const content = await readJson(await checked(record.target, path.join(record.target, 'draft_content.json')));
    if (!Number.isSafeInteger(content.duration) || content.duration <= 0) throw new Error('Project is empty.');
    return { ...record, library_id: entry.draft_id, duration_us: content.duration,
      tracks: content.tracks.length, segments: content.tracks.reduce((total, track) => total + track.segments.length, 0) };
  }

  async list() {
    if (!await exists(this.store)) return [];
    const items = [];
    for (const entry of await readdir(this.store)) {
      if (!entry.endsWith('.json') || !UUID.test(entry.slice(0, -5))) continue;
      // Ignore incomplete records left by an interrupted local operation.
      try { items.push(await this.get(entry.slice(0, -5))); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    return items;
  }

  async publish({ name, draft_folder, receipt_file }, generated) {
    validateName(name);
    const library = await this.library();
    const target = path.join(library, name);
    if (await exists(target)) throw new Error('PROJECT_EXISTS: choose a different name.');
    let source, receipt, originals = [], rawSources = [];
    if (generated) {
      source = this.workspace;
    } else if (receipt_file) {
      ({ source, receipt } = await checkedReceipt(this.workspace, receipt_file));
    } else {
      if (!draft_folder) throw new Error('A draft folder or receipt is required.');
      const requested = absoluteLocal(draft_folder);
      if (path.relative(path.dirname(requested), library)) {
        throw new Error('Select a test draft directly inside the configured CapCut library.');
      }
      source = await checked(library, requested, 'directory');
      if (path.relative(requested, source) || await exists(path.join(source, '.locked'))) {
        throw new Error('Return to CapCut Home and use a closed, directly contained test draft.');
      }
    }

    if (!generated) {
      originals = await Promise.all(CORE_FILES.map(file => checked(source, path.join(source, file))));
      rawSources = await Promise.all(originals.map(file => readFile(file, 'utf8')));
    }
    const [content, metadata, registry] = generated ?? rawSources.map(
      value => JSON.parse(value.replace(/^\uFEFF/, '')),
    );
    validateTimeline(content, registry);
    if (metadata.cloud_draft_sync || metadata.cloud_draft_cover) throw new Error('Use a local draft.');
    const id = randomUUID();
    const stage = path.join(library, '.ultimate-capcut-staging-' + id);
    await mkdir(stage);
    let published = false;
    const record = { owner: OWNER, project_id: id, name, frozen: false };
    try {
      await mkdir(path.join(stage, 'assets'));
      await relocateMaterials(content, { config: this.config, source, stage, target, workspace: this.workspace, receipt });
      const timeline = path.join(stage, 'Timelines', content.id);
      await mkdir(timeline, { recursive: true });
      const raw = JSON.stringify(content);
      for (const [dir, names] of [[stage, ['draft_content.json', 'draft_content.json.bak', 'template-2.tmp']],
        [timeline, ['draft_content.json', 'draft_content.json.bak', 'template-2.tmp', 'template.tmp']]]) {
        await Promise.all(names.map(file => writeFile(path.join(dir, file), raw, { flag: 'wx' })));
      }
      const newMeta = { ...metadata, draft_id: id, draft_name: name, draft_fold_path: forward(target),
        draft_root_path: forward(library), tm_duration: content.duration,
        tm_draft_create: Date.now() * 1000, tm_draft_modified: Date.now() * 1000,
        draft_materials: [], draft_materials_copied_info: [], draft_cover: '', cloud_draft_sync: false,
        cloud_draft_cover: false, draft_need_rename_folder: false };
      await atomicJson(path.join(stage, 'draft_meta_info.json'), newMeta);
      const newRegistry = { ...registry, id: randomUUID() };
      for (const filename of ['project.json', 'project.json.bak']) {
        await atomicJson(path.join(stage, 'Timelines', filename), newRegistry);
      }
      for (const file of generated ? [] : OPTIONAL_FILES) {
        if (await exists(path.join(source, file))) {
          await copyFile(await checked(source, path.join(source, file)), path.join(stage, file));
        }
      }
      await atomicJson(path.join(stage, MARKER), record);
      await mkdir(this.store, { recursive: true });
      await checked(this.workspace, this.store, 'directory');
      const currentSources = await Promise.all(originals.map(file => readFile(file, 'utf8')));
      if (currentSources.some((value, i) => value !== rawSources[i])) {
        throw new Error('Source draft changed while it was being copied. Return to CapCut Home and retry.');
      }
      await atomicJson(path.join(this.store, id + '.json'), record);
      if (await exists(target)) throw new Error('PROJECT_EXISTS: choose a different name.');
      await rename(stage, target);
      published = true;
    } finally {
      if (!published) {
        await rm(path.join(this.store, id + '.json'), { force: true }).catch(() => {});
        await rm(stage, { recursive: true, force: true });
      }
    }
    return { ...record, target, duration_us: content.duration };
  }
}
