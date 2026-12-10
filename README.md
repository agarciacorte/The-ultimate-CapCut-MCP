# The Ultimate CapCut MCP

Create an editable video timeline from local clips, finish it with CapCut Desktop, and export an MP4 through CapCut's native engine. The server connects to MCP clients over stdio.

[Guía en español](docs/ES.md) · [Tool reference](docs/TOOLS.md)

| What you can do | How it works |
| --- | --- |
| Start a new edit | Give the server your local video files, their order, optional source trims, and a canvas size. |
| Continue a simple edit | Copy a local test draft or publish a verified Video Editor MCP bundle. |
| Finish in CapCut | Inspect tracks, add editable titles and subtitle segments, adjust transforms and volume, replace media, and add keyframes with supported native commands. |
| Deliver the video | Export H.264 or HEVC from CapCut. Get an MP4, a verification receipt, and the editable draft in your local library. |

## Requirements

- Windows and **CapCut Desktop 9.6.0.4097**, the build tested end to end. The bridge uses the local IPC client bundled with CapCut. Compatibility may change across app updates.
- **Node.js 22 or newer** with npm.
- **FFprobe** for media inspection and export verification. **FFmpeg** is needed for the built-in smoke test and optional full decoding. CapCut performs the final encoding.
- A local NTFS workspace with space for source media, project copies, and exports.

Install CapCut and FFmpeg separately from their official distributions. This repository ships JavaScript source and documentation.

## Quick start

Open PowerShell:

```powershell
git clone https://github.com/agarciacorte/The-ultimate-CapCut-MCP.git
Set-Location The-ultimate-CapCut-MCP
npm ci --ignore-scripts
$env:CAPCUT_MCP_WORKSPACE = Join-Path (Get-Location).Path 'workspace'
npm run call -- healthcheck
```

`healthcheck` reports the executables it can find. Start CapCut Desktop and leave it on Home before running the native workflow. You can also start the configured build with `npm run call -- start_capcut`.

For a complete first run without your own media, run:

```powershell
npm run test:native
```

That command generates a short synthetic clip, builds a new two-cut project, edits the scale, adds an editable title, and exports a fully decoded 640 × 360 H.264 MP4. The terminal prints the project card name and the files under `workspace/smoke-exports`. Each run creates a fresh card and files. You can remove your test card through CapCut when you're done.

### Connect your MCP client

For Codex, add the following entry to your local MCP configuration. Replace the example paths with your own and restart the client to refresh its tools.

```toml
[mcp_servers.capcut]
command = "C:/Program Files/nodejs/node.exe"
args = ["C:/Dev/The-ultimate-CapCut-MCP/src/server.mjs"]

[mcp_servers.capcut.env]
CAPCUT_MCP_WORKSPACE = "C:/Video/CapCutWorkspace"
```

Other stdio MCP clients can use the same executable, script argument, and environment variable. Configure a client timeout long enough for native renders. Run a small test first on a new installation.

### Edit your own video

1. Put clips inside your configured workspace. Use `create_video_project` with their desired order, optional trims, resolution, and FPS. The bridge creates a fresh draft and copies the media it uses.
2. Keep the returned `project.project_id`. Use `discover_native_project` once the card appears in CapCut. Then call `inspect_native_project` to find track and segment IDs. CapCut may assign its own library ID. The bridge resolves it internally.
3. Use `native_help` and `native_command` for edits, or open the editable card in CapCut. Close the edit and return to Home before resuming automated changes from another client.
4. Call `export_native_project` with an unused absolute `.mp4` path inside the workspace. Choose `verify_decode: true` for a full FFmpeg decode check after the native export.
5. Review the actual MP4 for framing, title readability, timing and audio. The receipt records technical verification.

Example request for `create_video_project`:

```json
{
  "name": "School_Edit_R01",
  "clips": [
    {"file": "C:/Video/CapCutWorkspace/intro.mp4", "out_seconds": 3},
    {"file": "C:/Video/CapCutWorkspace/interview.mp4", "in_seconds": 1.2, "out_seconds": 9}
  ],
  "width": 1920,
  "height": 1080,
  "fps": 30
}
```

Save a request as JSON and run `npm run call -- create_video_project request.json` if your MCP client is unavailable. This is a client for the same stdio server.

### Local configuration

| Environment variable | Default |
| --- | --- |
| `CAPCUT_MCP_WORKSPACE` | `%LOCALAPPDATA%/UltimateCapCutMCP` |
| `CAPCUT_MCP_APP_DIR` | `%LOCALAPPDATA%/CapCut/Apps/9.6.0.4097` |
| `CAPCUT_MCP_LIBRARY` | `%LOCALAPPDATA%/CapCut/User Data/Projects/com.lveditor.draft` |
| `CAPCUT_MCP_FFPROBE` | `ffprobe` from PATH |
| `CAPCUT_MCP_FFMPEG` | `ffmpeg` from PATH |

Use an absolute path for each override. The workspace and draft library must be separate. Set the library override to match CapCut's own draft location. Use trusted local folders and media you intend to work with.

### Compatibility and troubleshooting

- **`REGISTRATION_PENDING`** — Open CapCut Home and refresh or reopen CapCut if the project card is still missing. Retry discovery with the same managed ID.
- **`DRAFT_SESSION_LIMIT`** — Save any open work, exit CapCut completely, reopen it, and retry with the same managed ID. CapCut limits native draft sessions.
- **`OUTPUT_EXISTS` or `PROJECT_EXISTS`** — Use a new name, for example a new revision suffix.
- **Other CapCut builds** — Native commands, draft schema, and IPC behavior can change. Test with disposable media first. This release's compatibility claim applies to 9.6.0.4097 on Windows.
- **Existing drafts** — Copy only a closed, local, single-timeline draft with readable metadata and local media. Cloud, encrypted and complex effect-based drafts may be unsupported. For a fresh video or a portable example, start with `create_video_project`.

The server assumes one editing client at a time. It binds operations to managed copies, leaves CapCut's library index to CapCut, and publishes exports under fresh names. Keep your own backups before making production edits. Platform integrations such as CapCut effects, templates, cloud, AI, and automatic caption transcription are outside the scope of this release.

## Development

`npm test` runs unit tests and a real stdio handshake without CapCut. `npm run test:native` exercises project creation, edit persistence, input preservation, export and overwrite protection on a Windows machine with CapCut running. The optional argument is a JSON file containing either `draft_folder` or `receipt_file` to exercise a copy flow.

The release was tested with Node.js 24.14, CapCut 9.6.0.4097 and the installed FFmpeg/FFprobe on Windows. The [example GitHub Actions workflow](docs/examples/test-workflow.yml) checks the portable units and MCP connection on Windows and Linux. To enable it, a maintainer with workflow permissions can copy it to `.github/workflows/test.yml`. Native verification is a separate local test.

## Independence and licensing

Independent project for use with a locally installed CapCut Desktop. CapCut belongs to its respective owner. See [NOTICE](NOTICE.md) for dependency and distribution notes.
