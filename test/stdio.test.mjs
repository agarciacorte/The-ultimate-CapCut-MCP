import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { call, withClient } from '../scripts/client.mjs';

test('an independent MCP client can discover and invoke the tools over stdio', async t => {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'capcut-mcp-stdio-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const env = { ...process.env, CAPCUT_MCP_WORKSPACE: path.join(temp, 'work'), CAPCUT_MCP_LIBRARY: path.join(temp, 'library'),
    CAPCUT_MCP_APP_DIR: path.join(temp, 'no-capcut-install') };
  await withClient(async client => {
    const names = (await client.listTools()).tools.map(tool => tool.name);
    for (const expected of ['create_video_project', 'copy_local_project', 'publish_native_project', 'export_native_project']) {
      assert.ok(names.includes(expected));
    }
    const health = await call(client, 'healthcheck');
    assert.equal(health.native_client_present, false);
    assert.equal(health.ipc_connected, null);
    assert.deepEqual((await call(client, 'list_managed_projects')).projects, []);
    await assert.rejects(call(client, 'discover_native_project', { project_id: 'invalid' }));
  }, env);
});
