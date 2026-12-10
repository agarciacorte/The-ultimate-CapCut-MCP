import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { fileURLToPath } from 'node:url';

export async function withClient(callback, env = process.env) {
  const client = new Client({ name: 'capcut-mcp-local-client', version: '0.1.0' });
  const launch = new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(new URL('../src/server.mjs', import.meta.url))],
    env,
    stderr: 'inherit',
  });
  try {
    await client.connect(launch);
    return await callback(client);
  } finally {
    await client.close();
  }
}

export async function call(client, name, args = {}, timeout = 2_000_000) {
  const result = await client.callTool({ name, arguments: args }, undefined, { timeout });
  if (result.isError) {
    throw new Error(result.structuredContent?.error ?? result.content?.find(item => item.type === 'text')?.text ?? 'MCP call failed.');
  }
  return result.structuredContent;
}
