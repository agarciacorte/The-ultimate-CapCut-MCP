import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { checked, workspaceOf } from '../src/config.mjs';
import { checkedReceipt, findEntry, Projects, sha256, validateName } from '../src/projects.mjs';
import { rangeFor, validateEdit } from '../src/native.mjs';
import { ownedTree } from '../src/batch-session.mjs';

async function sandbox(t) {
  const folder = await realpath(await mkdtemp(path.join(os.tmpdir(), 'capcut-mcp-unit-')));
  t.after(() => rm(folder, { recursive: true, force: true }));
  return folder;
}

test('registration uses a unique exact folder and its app-assigned ID', () => {
  const id = randomUUID();
  const project = path.resolve('library', 'Fixture');
  const entry = { draft_id: id, draft_fold_path: project, draft_name: 'Fixture' };
  const index = { all_draft_store: [entry, { ...entry, draft_fold_path: project + '-other' }] };
  assert.equal(findEntry(index, project, 'Fixture').draft_id, id);
  assert.throws(() => findEntry(index, project, 'wrong'), /REGISTRATION_PENDING/);
  index.all_draft_store.push(entry);
  assert.throws(() => findEntry(index, project, 'Fixture'), /REGISTRATION_PENDING/);
});

test('workspace containment and names are checked independently', async t => {
  const root = await sandbox(t);
  const one = path.join(root, 'one');
  const two = path.join(root, 'two');
  await mkdir(one);
  await writeFile(two, 'test');
  await assert.rejects(checked(one, two), /outside/);
  await assert.rejects(workspaceOf({ workspace: root, library: one }), /separate/);
  for (const name of ['abc', '../name', 'COM1', 'folder/name']) assert.throws(() => validateName(name));
  assert.equal(validateName('My_Project'), 'My_Project');
});

test('edit tool restricts commands, option names, values, and required arguments', () => {
  const id = randomUUID();
  const scale = ['draft', 'video', 'scale', '--seg-id', id, '--scale', '1.08x'];
  assert.deepEqual(validateEdit(scale), []);
  assert.throws(() => validateEdit([...scale, '--output', 'other.mp4']), /unsupported/i);
  assert.throws(() => validateEdit([...scale, '--scale', '2x']), /repeated/i);
  assert.throws(() => validateEdit(scale.slice(0, -2)), /missing/i);
  assert.throws(() => validateEdit(['draft', 'project', 'delete'], true));
  assert.throws(() => validateEdit([...scale.slice(0, 3), '--help'], true), /exactly/);
});

test('export range is resolved in integer microseconds', () => {
  assert.deepEqual(rangeFor(2_000_000, { start_seconds: 0.12 }), { start: 120_000, end: 2_000_000 });
  assert.throws(() => rangeFor(2_000_000, { end_seconds: 2.01 }), /inside/);
  assert.throws(() => rangeFor(2_000_000, { start_seconds: 2 }), /inside/);
});

test('batch recovery only selects the original headless CapCut tree', () => {
  const root = { id: 100, parentId: 1, started: '134000000000000001',
    executable: 'C:/Programs/CapCut/CapCut.exe', hasWindow: false };
  const child = { ...root, id: 101, parentId: 100, started: '134000000000000002' };
  assert.deepEqual(ownedTree([child, root], root).map(row => row.id), [100, 101]);
  assert.throws(() => ownedTree([root, { ...child, parentId: 7 }], root), /BATCH_NOT_EXCLUSIVE/);
  assert.throws(() => ownedTree([root, { ...child, executable: null }], root), /BATCH_NOT_EXCLUSIVE/);
  assert.throws(() => ownedTree([{ ...root, started: child.started }], root), /BATCH_NOT_OWNED/);
  assert.throws(() => ownedTree([root, { ...child, hasWindow: true }], root), /BATCH_WINDOW_OPEN/);
});

test('legacy receipt verifies completeness and file hashes', async t => {
  const workspace = await sandbox(t);
  const source = path.join(workspace, 'native');
  await mkdir(source);
  const file = path.join(source, 'draft_content.json');
  await writeFile(file, '{}');
  const receipt = path.join(workspace, 'receipt.json');
  const data = { schema: 'video-editor.native-export/1', native_build: '9.6.0.4097', folder: source,
    files: { 'draft_content.json': await sha256(file) } };
  await writeFile(receipt, JSON.stringify(data));
  await checkedReceipt(workspace, receipt);
  await writeFile(file, '{"changed":true}');
  await assert.rejects(checkedReceipt(workspace, receipt), /checksum/);
});

test('publication copies media, protects its source and owns only the new draft', async t => {
  const root = await sandbox(t);
  const library = path.join(root, 'capcut');
  const workspace = path.join(root, 'workspace');
  const source = path.join(library, 'Test_Seed');
  await mkdir(path.join(source, 'Timelines'), { recursive: true });
  await mkdir(workspace);
  const media = path.join(workspace, 'clip.mp4');
  await writeFile(media, 'unit test placeholder');
  const id = randomUUID();
  const draftFile = path.join(source, 'draft_content.json');
  const original = JSON.stringify({ id, platform: { app_version: '9.6.0' }, duration: 1_000_000,
    tracks: [{ type: 'video', segments: [{}] }], materials: { videos: [{ path: media }] } });
  await writeFile(draftFile, original);
  await writeFile(path.join(source, 'draft_meta_info.json'), '{}');
  await writeFile(path.join(source, 'Timelines', 'project.json'), JSON.stringify({
    main_timeline_id: id, timelines: [{ id }],
  }));
  const projects = new Projects({ library, fonts: root }, workspace);
  const copy = await projects.publish({ name: 'New_Copy', draft_folder: source });
  const destination = JSON.parse(await readFile(path.join(copy.target, 'draft_content.json'), 'utf8'));
  assert.equal(await sha256(destination.materials.videos[0].path), await sha256(media));
  assert.equal(await readFile(draftFile, 'utf8'), original);
  assert.equal((await projects.get(copy.project_id)).name, 'New_Copy');
  await assert.rejects(projects.get(id), { code: 'ENOENT' });
  await assert.rejects(projects.publish({ name: 'New_Copy', draft_folder: source }), /PROJECT_EXISTS/);
});
