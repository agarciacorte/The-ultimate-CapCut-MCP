import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { call, withClient } from './client.mjs';
import { configuration } from '../src/config.mjs';
import { sha256 } from '../src/projects.mjs';
import { tool } from '../src/native.mjs';

const env = { ...process.env, CAPCUT_MCP_BATCH_MODE: '1' };
try {
  await withClient(async client => {
    const health = await call(client, 'healthcheck');
    assert.ok(health.batch_mode && health.ffmpeg_present && health.ffprobe_present);
    const dir = path.join(health.workspace, 'smoke-exports', 'batch-' + randomUUID().slice(0, 8));
    await mkdir(dir, { recursive: true });
    const input = path.join(dir, 'testsrc.mp4');
    await tool(configuration(env).ffmpeg, ['-v', 'error', '-nostdin', '-n', '-f', 'lavfi', '-i',
      'testsrc2=s=320x180:r=30:d=1.5', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', input]);
    const inputHash = await sha256(input);
    const started = await call(client, 'start_capcut');
    assert.deepEqual({ launched: started.launched, owned: started.batch_owned }, { launched: true, owned: true });
    let failure;
    try {
      for (let i = 1; i <= 7; i++) {
        const { project } = await call(client, 'create_video_project', {
          name: `MCP_Batch_${path.basename(dir).slice(-8)}_${i}`,
          clips: [{ file: input }], width: 320, height: 180, fps: 30,
        });
        const id = { project_id: project.project_id };
        for (let attempt = 0; ; attempt++) {
          try { await call(client, 'discover_native_project', id); break; }
          catch (error) {
            if (!error.message.includes('REGISTRATION_PENDING') || attempt >= 29) throw error;
            await delay(500);
          }
        }
        const original = JSON.parse(await readFile(path.join(project.target, 'draft_content.json'), 'utf8'));
        const segment = original.tracks[0].segments[0].id;
        // A read-only call primes the first draft while CapCut starts up.
        if (i === 1) {
          for (let attempt = 0; ; attempt++) {
            try { await call(client, 'inspect_native_project', id); break; }
            catch (error) { if (attempt >= 19) throw error; await delay(500); }
          }
        }
        // This mutation is deliberately the first IPC command for later drafts.
        // An automatic retry must apply its relative scale only once.
        await call(client, 'native_command', { ...id,
          args: ['draft', 'video', 'scale', '--seg-id', segment, '--scale', '1.08x'] });
        const edited = JSON.parse(await readFile(path.join(project.target, 'draft_content.json'), 'utf8'));
        assert.ok(Math.abs(edited.tracks[0].segments[0].clip.scale.x - 1.08) < 0.001);
        const result = await call(client, 'export_native_project', { ...id,
          output_file: path.join(dir, `project-${i}.mp4`), width: 320, height: 180, fps: 30,
          end_seconds: 1, verify_decode: true });
        assert.equal(result.renderer, 'capcut_native_lyra');
        assert.ok(result.full_decode_verified);
        assert.equal(await sha256(input), inputHash);
        console.log(`Project ${i}/7: native edit persisted and export decoded.`);
      }
      const final = await call(client, 'healthcheck');
      console.log(`Native automatic restarts: ${final.batch_restarts}`);
    } catch (error) {
      failure = error;
      throw error;
    } finally {
      try {
        const result = await call(client, 'stop_batch_capcut');
        console.log(`Ended the dedicated batch, stopped ${result.stopped} owned CapCut processes.`);
      } catch (stopError) {
        if (!failure) throw stopError;
        console.error('Batch cleanup also failed:', stopError.message);
      }
    }
  }, env);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
