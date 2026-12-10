import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { mkdir, readFile } from 'node:fs/promises';
import { call, withClient } from './client.mjs';
import { sha256 } from '../src/projects.mjs';
import { configuration } from '../src/config.mjs';
import { tool } from '../src/native.mjs';

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const fixture = process.argv[2];
try { await withClient(run); }
catch (error) { console.error(error.message); process.exitCode = 1; }

async function run(client) {
  const { workspace } = await call(client, 'healthcheck');
  const out = path.join(workspace, 'smoke-exports');
  await mkdir(out, { recursive: true });
  const session = randomUUID().slice(0, 8);
  const name = 'MCP_Smoke_' + session;
  let original, result, created = false;
  if (fixture) {
    const input = JSON.parse((await readFile(fixture, 'utf8')).replace(/^\uFEFF/, ''));
    original = input.draft_folder ? path.join(input.draft_folder, 'draft_content.json') : input.receipt_file;
    result = { call: input.receipt_file ? 'publish_native_project' : 'copy_local_project', args: { ...input, name } };
  } else {
    original = path.join(out, session + '-input.mp4');
    await tool(configuration().ffmpeg, [
      '-v', 'error', '-nostdin', '-n', '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=30:d=3',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3', '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-shortest', original,
    ]);
    result = { call: 'create_video_project', args: { name, width: 640, height: 360, fps: 30,
      clips: [{ file: original, in_seconds: 0.3, out_seconds: 1.3 },
        { file: original, in_seconds: 1.5, out_seconds: 2.5 }] } };
    created = true;
  }
  const originalHash = await sha256(original);
  const { project } = await call(client, result.call, result.args);
  const id = { project_id: project.project_id };
  console.log(JSON.stringify({ published: project.name, ...id, target: project.target }));
  for (let attempt = 0; ; attempt++) {
    try { await call(client, 'discover_native_project', id); break; }
    catch (error) {
      if (!error.message.includes('REGISTRATION_PENDING') || attempt === 29) throw error;
      await delay(1_000);
    }
  }
  const getContent = async () => JSON.parse(await readFile(path.join(project.target, 'draft_content.json'), 'utf8'));
  const before = await getContent();
  const segment = before.tracks.flatMap(track => track.type === 'video' ? track.segments : []).at(-1);
  assert.ok(segment, 'Supply a test draft with at least one video clip.');
  const inspected = await call(client, 'inspect_native_project', id);
  assert.ok(inspected.rows.length > 0);
  const command = ['draft', 'video', 'scale'];
  await call(client, 'native_help', { ...id, command });
  await call(client, 'native_command', { ...id, args: [...command, '--seg-id', segment.id, '--scale', '1.08x'] });
  const after = await getContent();
  const changed = after.tracks.flatMap(track => track.segments).find(item => item.id === segment.id);
  assert.ok(Math.abs(changed.clip.scale.x - segment.clip.scale.x * 1.08) < 0.001,
    'Relative scale must persist in the native editable project.');
  if (created) {
    assert.equal(before.tracks[0].segments.length, 2);
    await call(client, 'native_command', { ...id, args: ['draft', 'text', 'add', '--content', 'MCP smoke test',
      '--track', '1', '--start', '0s', '--duration', '1s', '--text-type', 'text'] });
    assert.ok((await getContent()).tracks.some(track => track.type === 'text' && track.segments.length === 1));
  }
  const target = path.join(out, session + '.mp4');
  const options = { ...id, output_file: target, width: 640, height: 360, fps: 30,
    end_seconds: Math.min(2, project.duration_us / 1e6), verify_decode: true };
  const exportResult = await call(client, 'export_native_project', options);
  assert.equal(exportResult.renderer, 'capcut_native_lyra');
  assert.equal(exportResult.full_decode_verified, true);
  assert.equal(exportResult.sha256, await sha256(target));
  await assert.rejects(call(client, 'export_native_project', options), /OUTPUT_EXISTS/);
  assert.equal(await sha256(original), originalHash, 'Smoke test must preserve its source.');
  console.log(JSON.stringify({ verified: true, edited_segment: segment.id, ...exportResult }, null, 2));
}
