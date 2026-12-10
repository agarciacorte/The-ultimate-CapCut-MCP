import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { configuration, workspaceOf } from './config.mjs';
import { Projects, UUID } from './projects.mjs';
import { Native, supportedEdits } from './native.mjs';
import { createVideoProject } from './create.mjs';

const config = configuration();
const projects = new Projects(config, await workspaceOf(config));
const native = new Native(config, projects);
const server = new McpServer({ name: 'the-ultimate-capcut-mcp', version: '0.1.1' }, {
  instructions: 'Local Windows bridge. Start with healthcheck, create a managed copy, then discover its CapCut library ID. Only edit managed IDs. Keep original media and drafts. Export to a fresh path inside the workspace.',
});
const managedId = z.string().regex(UUID).transform(value => value.toLowerCase());
const pid = { project_id: managedId };
const filename = z.string().min(1).max(1024);

function register(name, description, inputSchema, handler, readOnlyHint = false, destructiveHint = false) {
  server.registerTool(name, { description, inputSchema, annotations: {
    readOnlyHint, destructiveHint, openWorldHint: false,
  } }, async args => {
    try {
      const value = { ok: true, ...await handler(args) };
      return { structuredContent: value, content: [{ type: 'text', text: JSON.stringify(value) }] };
    } catch (error) {
      const value = { ok: false, error: error.message ?? String(error) };
      return { isError: true, structuredContent: value, content: [{ type: 'text', text: value.error }] };
    }
  });
}

register('healthcheck', 'Check local paths, executables and supported native commands without opening a draft.', {},
  async () => ({ ...await native.health(), supported_edits: supportedEdits }), true);
register('start_capcut', 'Start the configured CapCut executable. No draft is opened automatically.', {}, () => native.start());
register('stop_batch_capcut', 'End the headless dedicated batch started by this MCP server after it is idle.',
  {}, () => native.stopBatch(), false, true);
register('list_managed_projects', 'List editable copies created by this bridge.', {},
  async () => ({ projects: await projects.list() }), true);
register('create_video_project', 'Create a new editable timeline from local video clips using the chosen order and source trims.',
  { name: z.string().min(4).max(80), clips: z.array(z.object({
    file: filename, in_seconds: z.number().nonnegative().optional(), out_seconds: z.number().positive().optional(),
  })).min(1).max(32), width: z.number().int().min(16).max(8192).default(1920),
    height: z.number().int().min(16).max(8192).default(1080), fps: z.number().int().min(1).max(120).default(30) },
  async args => ({ project: await createVideoProject(config, projects, args),
    next: 'Return to CapCut Home, then discover_native_project.' }));
register('copy_local_project', 'Make a new independently editable copy of a closed local test draft. Stage its media in the workspace first.',
  { draft_folder: filename, name: z.string().min(4).max(80) },
  async args => ({ project: await projects.publish(args), next: 'Return to CapCut Home, then discover_native_project.' }));
register('publish_native_project', 'Make an editable CapCut copy from a verified Video Editor native-export/1 receipt.',
  { receipt_file: filename, name: z.string().min(4).max(80) },
  async args => ({ project: await projects.publish(args), next: 'Return to CapCut Home, then discover_native_project.' }));
register('discover_native_project', 'Read the ID assigned by CapCut to this managed copy.', pid,
  async args => ({ project: await projects.discover(args.project_id) }), true);
register('inspect_native_project', 'Read tracks, media and segment IDs through CapCut’s native engine.', pid,
  args => native.inspect(args.project_id), true);
register('open_native_project', 'Request a native preview of an already registered project.', pid,
  args => native.inspect(args.project_id, true));
register('native_help', 'Get CapCut’s local help for an allowlisted edit, bound to a managed project.',
  { ...pid, command: z.array(z.string().max(70)).length(3) },
  async args => ({ result: await native.edit(args.project_id, args.command, true) }), true);
register('native_command', 'Edit a managed copy with one allowlisted command and explicit flag/value pairs.',
  { ...pid, args: z.array(z.string().max(2000)).min(5).max(35) },
  async args => ({ result: await native.edit(args.project_id, args.args) }), false, true);
register('export_native_project', 'Render MP4 with CapCut, inspect it with FFprobe, and optionally decode it with FFmpeg.',
  { ...pid, output_file: filename, width: z.number().int().min(16).max(8192).optional(),
    height: z.number().int().min(16).max(8192).optional(), fps: z.number().positive().max(120).optional(),
    codec: z.enum(['h264', 'hevc']).default('h264'), quality: z.enum(['high', 'balance', 'fast']).default('high'),
    bitrate: z.number().int().positive().max(200_000_000).optional(),
    start_seconds: z.number().nonnegative().default(0), end_seconds: z.number().positive().optional(),
    verify_decode: z.boolean().default(false) }, args => native.export(args));

const transport = new StdioServerTransport();
process.stdin.once('end', () => { void native.close(); });
await server.connect(transport);
