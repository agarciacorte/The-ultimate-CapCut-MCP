# MCP tool reference

Each successful response includes `ok: true`. Errors are returned through the MCP error flag and an explanatory message. All times passed to project creation and export are seconds. Native edit commands use explicit units such as `500ms` or `2s`.

| Tool | Main input | Result |
| --- | --- | --- |
| `healthcheck` | None | Paths, probe availability, tested build and supported edits. |
| `start_capcut` | None | Starts the configured executable. Readiness requires discovery and a successful native call. |
| `stop_batch_capcut` | None | Ends the idle, dedicated background CapCut instance started by the current server. Requires `CAPCUT_MCP_BATCH_MODE=1`. |
| `create_video_project` | `name`, `clips` with `file` and optional `in_seconds` / `out_seconds`, optional `width` / `height` / `fps` | New editable draft with sequential clips on a video track. |
| `copy_local_project` | `name`, `draft_folder` | Managed copy of a local draft, with copied assets. Source clip paths must resolve inside the workspace or the source's assets folder. |
| `publish_native_project` | `name`, `receipt_file` | Managed copy from a checksum-verified Video Editor MCP `video-editor.native-export/1` bundle. Keep the bundle and referenced files at the paths in its receipt. |
| `list_managed_projects` | None | Project names, IDs and folders belonging to this workspace. |
| `discover_native_project` | Managed `project_id` | Actual library ID and timeline information. |
| `inspect_native_project` | Managed `project_id` | Native rows with track and segment IDs. |
| `open_native_project` | Managed `project_id` | Requests a preview through IPC and returns native rows. To see the timeline, open the card in CapCut. |
| `native_help` | `project_id`, `command` | Installed CapCut help for an allowlisted command. |
| `native_command` | `project_id`, `args` | One allowlisted edit, bound to a managed copy. |
| `export_native_project` | `project_id`, `output_file`, optional range, dimensions, codec, quality, bitrate, FPS and `verify_decode` | Native MP4 and verification receipt. |

## Add an editable title

```json
{
  "project_id": "00000000-0000-4000-8000-000000000000",
  "args": ["draft", "text", "add", "--content", "The opening scene", "--track", "1", "--start", "0s", "--duration", "2s", "--text-type", "text"]
}
```

Replace the example UUID with the returned managed ID. Inspect the project first. The example uses track 1 in a project with video on track 0. Use `subtitle` as the text type for subtitle segments. Sync their text and times to your audio.

## Adjust a clip

```json
{
  "project_id": "00000000-0000-4000-8000-000000000000",
  "args": ["draft", "video", "scale", "--seg-id", "11111111-1111-4111-8111-111111111111", "--scale", "1.08x"]
}
```

Scale factors are relative to the current scale. Inspect before retrying a timed-out mutation. The bridge supports a subset of the options shown by CapCut's help. Call `healthcheck` for the current command list. Every option uses a flag/value pair. For replacement media and fonts, use `local://C:/...` paths inside the workspace, the managed project's assets, or the Windows Fonts folder for fonts.

## Export a fresh MP4

```json
{
  "project_id": "00000000-0000-4000-8000-000000000000",
  "output_file": "C:/Video/CapCutWorkspace/exports/school_edit_r01.mp4",
  "width": 1920,
  "height": 1080,
  "fps": 30,
  "codec": "h264",
  "quality": "high",
  "verify_decode": true
}
```

Create the output directory first. Supply both dimensions or let CapCut use the project's canvas. The default range is the full timeline. `start_seconds` and `end_seconds` can select a shorter range. The receipt records the observed size, resolution, codec, duration, FPS and SHA-256.
