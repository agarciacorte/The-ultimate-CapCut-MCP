import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { checked } from './config.mjs';
import { tool } from './native.mjs';
import { validateName } from './projects.mjs';

const videoExtensions = new Set(['.mp4', '.mov', '.mkv', '.webm']);
const platform = { app_id: 359289, app_source: 'cc', app_version: '9.6.0', os: 'windows' };

async function probeVideo(config, workspace, input) {
  const source = await checked(workspace, input.file);
  if (!videoExtensions.has(path.extname(source).toLowerCase())) throw new Error('Use a local MP4, MOV, MKV, or WebM clip.');
  const { stdout } = await tool(config.ffprobe, [
    '-v', 'error', '-protocol_whitelist', 'file,pipe', '-format_whitelist', 'mov,matroska,webm',
    '-show_streams', '-show_format', '-of', 'json', source,
  ]);
  const info = JSON.parse(stdout);
  const video = info.streams.find(stream => stream.codec_type === 'video' && !stream.disposition?.attached_pic);
  const duration = Math.floor(Number(video?.duration ?? info.format?.duration) * 1e6);
  if (!video?.width || !video.height || !Number.isSafeInteger(duration) || duration <= 0) {
    throw new Error('The video must have dimensions and a finite duration.');
  }
  const start = Math.round((input.in_seconds ?? 0) * 1e6);
  const end = input.out_seconds === undefined ? duration : Math.round(input.out_seconds * 1e6);
  if (start < 0 || end > duration || start >= end) throw new Error('Clip trim lies outside its source duration.');
  return { file: source, video, duration, start, length: end - start,
    hasAudio: info.streams.some(stream => stream.codec_type === 'audio') };
}

export async function createVideoProject(config, projects, options) {
  const name = validateName(options.name);
  const clips = [];
  for (const input of options.clips) clips.push(await probeVideo(config, projects.workspace, input));
  const timelineId = randomUUID();
  const now = Date.now() * 1000;
  const videos = [];
  const segments = [];
  let start = 0;
  for (const clip of clips) {
    const id = randomUUID();
    videos.push({ id, type: 'video', material_name: path.basename(clip.file), path: clip.file,
      duration: clip.duration, width: clip.video.width, height: clip.video.height, has_audio: clip.hasAudio });
    segments.push({ id: randomUUID(), material_id: id, extra_material_refs: [],
      source_timerange: { start: clip.start, duration: clip.length },
      target_timerange: { start, duration: clip.length },
      speed: 1, volume: 1, last_nonzero_volume: 1, visible: true, common_keyframes: [],
      uniform_scale: { on: true, value: 1 },
      clip: { transform: { x: 0, y: 0 }, scale: { x: 1, y: 1 }, rotation: 0,
        flip: { horizontal: false, vertical: false }, alpha: 1 } });
    start += clip.length;
  }
  const draft = { id: timelineId, name, version: 360000, new_version: '189.0.0', duration: start,
    fps: options.fps, color_space: -1, platform, last_modified_platform: platform, draft_type: 'video',
    canvas_config: { width: options.width, height: options.height, ratio: 'original', background: null },
    tracks: [{ id: randomUUID(), type: 'video', name: 'Video', flag: 0, attribute: 0, segments }],
    materials: { videos, audios: [], texts: [], speeds: [], canvases: [], transitions: [] } };
  const registry = { id: randomUUID(), main_timeline_id: timelineId, version: 0,
    create_time: now, update_time: now, config: { color_space: -1 },
    timelines: [{ id: timelineId, name: 'Timeline 01', create_time: now, update_time: now, is_marked_delete: false }] };
  return projects.publish({ name }, [draft, { draft_type: 'video', draft_new_version: '189.0.0' }, registry]);
}
