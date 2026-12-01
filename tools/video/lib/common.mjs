// Shared paths and ffmpeg / ffprobe helpers for the demo video tools (capture.mjs, assemble.mjs).
// ffmpeg and ffprobe come from tools/video/node_modules (ffmpeg-static, ffprobe-static); nothing global.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const VIDEO_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');
export const ROOT = join(VIDEO_DIR, '..', '..');
export const OUT_DIR = join(VIDEO_DIR, 'out');
export const RAW_DIR = join(OUT_DIR, 'raw');
export const SEG_DIR = join(OUT_DIR, 'segments');
export const VOICE_DIR = join(VIDEO_DIR, 'voice');
export const WEB_DIR = join(ROOT, 'apps', 'web');
export const CONTRACTS_DIR = join(ROOT, 'contracts');

const req = createRequire(join(VIDEO_DIR, 'package.json'));
export const FFMPEG = req('ffmpeg-static');
export const FFPROBE = req('ffprobe-static').path;

export const W = 1920;
export const H = 1080;
export const FPS = 30;

/** Font for the small honesty captions burned in by ffmpeg (drawtext). */
export const CAPTION_FONT = ['/System/Library/Fonts/SFNSMono.ttf', '/System/Library/Fonts/Menlo.ttc', '/System/Library/Fonts/Supplemental/Courier New.ttf'].find((f) =>
  existsSync(f),
);

export function ensureDir(d) {
  if (!existsSync(d)) mkdirSync(d, { recursive: true });
  return d;
}

/** Runs a binary to completion; rejects with its stderr tail on a non-zero exit. */
export function run(bin, args, { quiet = true, cwd } = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(bin, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => {
      err += d;
      if (!quiet) process.stderr.write(d);
    });
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve({ out, err }) : reject(new Error(`${bin.split('/').pop()} exited ${code}\n${args.join(' ')}\n${err.slice(-3000)}`))));
  });
}

export const ffmpeg = (args, opts) => run(FFMPEG, ['-hide_banner', '-nostdin', '-y', '-loglevel', 'error', ...args], opts);

let ffprobeUsable = null;
/** Which prober ran last: 'ffprobe', or 'ffmpeg' when the ffprobe binary can't run on this machine. */
export let prober = 'ffprobe';

/**
 * ffprobe -show_streams -show_format as JSON. ffprobe-static 3.1.0 ships an x86_64 binary even under
 * bin/darwin/arm64, which needs Rosetta on Apple silicon; without it this falls back to parsing `ffmpeg -i`
 * (same fields: duration, codec, profile, size, pixel format, frame rate, sample rate, channels).
 */
export async function probe(file) {
  if (ffprobeUsable !== false) {
    try {
      const { out } = await run(FFPROBE, ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', file]);
      ffprobeUsable = true;
      prober = 'ffprobe';
      return JSON.parse(out);
    } catch (e) {
      if (ffprobeUsable === true || !/ENOENT|EBADARCH|Bad CPU|spawn|EACCES/i.test(String(e.code ?? '') + String(e.message))) throw e;
      ffprobeUsable = false;
    }
  }
  prober = 'ffmpeg';
  return probeWithFfmpeg(file);
}

async function probeWithFfmpeg(file) {
  // `-f null` decodes nothing heavy with -c copy, and ffmpeg prints the input's header on stderr.
  const { err } = await run(FFMPEG, ['-hide_banner', '-nostdin', '-i', file, '-map', '0', '-c', 'copy', '-f', 'null', '-']);
  const d = /Duration: (\d+):(\d+):(\d+(?:\.\d+)?)/.exec(err);
  const streams = [];
  const input = err.split(/\nOutput #0|\nStream mapping/)[0]; // the output section repeats the stream lines
  for (const line of input.split('\n')) {
    const m = /Stream #\d+:(\d+)(?:\[[^\]]*\])?(?:\([^)]*\))?: (Video|Audio): (\w+)(?: \(([^)]+)\))?(.*)$/.exec(line.trim());
    if (!m) continue;
    const [, index, kind, codec, profile, rest] = m;
    if (kind === 'Video') {
      const size = /, (\d{2,5})x(\d{2,5})/.exec(rest);
      const pix = /^,\s*([a-z0-9_]+)/.exec(rest) ?? /, (yuv\w+|rgb\w+|nv12)/.exec(rest);
      const fps = /([\d.]+) fps/.exec(rest);
      streams.push({
        index: Number(index),
        codec_type: 'video',
        codec_name: codec,
        profile,
        width: size ? Number(size[1]) : null,
        height: size ? Number(size[2]) : null,
        pix_fmt: pix ? pix[1] : null,
        r_frame_rate: fps ? `${fps[1]}/1` : null,
      });
    } else {
      const sr = /(\d+) Hz/.exec(rest);
      const ch = /Hz, ([a-z0-9.() ]+?),/.exec(rest);
      streams.push({
        index: Number(index),
        codec_type: 'audio',
        codec_name: codec,
        profile,
        sample_rate: sr ? sr[1] : null,
        channel_layout: ch ? ch[1] : null,
        channels: ch ? (ch[1] === 'mono' ? 1 : ch[1] === 'stereo' ? 2 : null) : null,
      });
    }
  }
  return { streams, format: { filename: file, duration: d ? String(Number(d[1]) * 3600 + Number(d[2]) * 60 + Number(d[3])) : null }, prober: 'ffmpeg -i' };
}

export async function duration(file) {
  const j = await probe(file);
  return Number(j.format.duration);
}

/** Final H.264 settings shared by every segment, so the concat demuxer can join them without re-encoding. */
export const X264_SEGMENT = ['-c:v', 'libx264', '-preset', 'medium', '-crf', '16', '-pix_fmt', 'yuv420p', '-r', String(FPS), '-g', String(FPS * 2), '-movflags', '+faststart', '-an'];

export const fmtTime = (s) => {
  const m = Math.floor(s / 60);
  const r = s - m * 60;
  return `${m}:${r.toFixed(1).padStart(4, '0')}`;
};

/** Text for ffmpeg drawtext, escaped for the filtergraph. */
export function dtText(s) {
  return s.replace(/\\/g, '\\\\').replace(/'/g, "\u2019").replace(/:/g, '\\:').replace(/%/g, '\\%').replace(/,/g, '\\,');
}

/** A small caption box in a corner of the frame (drawtext), optionally only between t0 and t1 (output time). */
export function captionFilter(text, { corner = 'br', size = 26, t0 = null, t1 = null } = {}) {
  const pos = {
    br: ['w-tw-36', 'h-th-30'],
    bl: ['36', 'h-th-30'],
    tr: ['w-tw-36', '30'],
  }[corner];
  const font = CAPTION_FONT ? `fontfile='${CAPTION_FONT}':` : '';
  const enable = t0 != null ? `:enable='between(t,${t0.toFixed(3)},${t1.toFixed(3)})'` : '';
  return `drawtext=${font}text='${dtText(text)}':fontsize=${size}:fontcolor=0xECEDE8:box=1:boxcolor=0x14161A@0.82:boxborderw=12:x=${pos[0]}:y=${pos[1]}${enable}`;
}
