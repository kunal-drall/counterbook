// node tools/video/assemble.mjs [--allow-silent] [--single voice/full.m4a] [--out out/counterbook-demo.mp4] [--voice-dir DIR]
//
// Builds the final demo video from the silent segments (out/segments/SNN.mp4, from capture.mjs) and the
// presenter's OWN recorded voice. It never generates, synthesizes, clones or alters a voice: the only audio
// processing is placement in time, resampling, and EBU R128 loudness normalization (-16 LUFS) of the whole
// track, the same as any editor's "normalize loudness".
//
// Per segment (default): voice/SNN.(m4a|wav|mp3|aac|mov), one clip per segment.
//   final length = max(video length, voice length + 0.6 s); the voice starts 0.3 s into the segment; if the
//   voice is longer, the segment's last frame is held (tpad stop_mode=clone).
//   A missing clip stops the build with the list of what is missing; --allow-silent keeps those segments silent.
// --single FILE: one continuous take laid over the concatenated video from 0.3 s; the last frame is held if
//   the take is longer.
// Output: out/counterbook-demo.mp4 (1920x1080, H.264 crf 18, AAC 192 kbit/s 48 kHz, -16 LUFS), out/assemble-report.json.
// Fails when the result is longer than 5:00 (judges stop watching at five minutes).
import { existsSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { basename, isAbsolute, join, resolve } from 'node:path';
import { FPS, H, OUT_DIR, SEG_DIR, VOICE_DIR, W, duration, ensureDir, ffmpeg, fmtTime, probe, prober } from './lib/common.mjs';

const LIMIT_S = 300;
const LEAD_S = 0.3; // voice starts this far into its segment
const TAIL_S = 0.3; // and the segment runs at least this long after it ends (0.3 + 0.3 = the 0.6 s rule)
const EXTS = ['m4a', 'wav', 'mp3', 'aac', 'mov'];
// Segment ids come from the capture manifest (S01..S13 today), so a new segment can't be silently dropped.
const MANIFEST = join(OUT_DIR, 'manifest.json');
const IDS = existsSync(MANIFEST)
  ? JSON.parse(readFileSync(MANIFEST, 'utf8')).segments.map((s) => s.id)
  : Array.from({ length: 13 }, (_, i) => `S${String(i + 1).padStart(2, '0')}`);

const argv = process.argv.slice(2);
const opt = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : null);
const ALLOW_SILENT = argv.includes('--allow-silent');
const SINGLE = opt('--single');
const OUT = resolve(opt('--out') ?? join(OUT_DIR, 'counterbook-demo.mp4'));
// --voice-dir points at another folder of SNN clips (used to test the assembler with placeholder tones kept
// outside voice/, so a test tone can never end up in the real video).
const VOICES = resolve(opt('--voice-dir') ?? VOICE_DIR);
const WORK = ensureDir(join(OUT_DIR, 'assemble-work'));
const REPORT = join(OUT_DIR, 'assemble-report.json');

const die = (msg) => {
  console.error(`\n[assemble] ${msg}`);
  process.exit(1);
};

// ------------------------------------------------------------------ inputs

const segFiles = IDS.map((id) => ({ id, file: join(SEG_DIR, `${id}.mp4`) }));
const noVideo = segFiles.filter((s) => !existsSync(s.file)).map((s) => s.id);
if (noVideo.length) die(`missing video segments: ${noVideo.join(', ')} in ${SEG_DIR}. Run \`node tools/video/capture.mjs\` first (see tools/video/README.md).`);
const manifestFile = join(OUT_DIR, 'manifest.json');
const titles = existsSync(manifestFile) ? new Map(JSON.parse(readFileSync(manifestFile, 'utf8')).segments.map((s) => [s.id, s.title])) : new Map();

function findVoice(id) {
  const hits = EXTS.map((e) => join(VOICES, `${id}.${e}`)).filter((f) => existsSync(f));
  if (hits.length > 1) die(`more than one voice clip for ${id}: ${hits.map((h) => basename(h)).join(', ')}. Keep one.`);
  return hits[0] ?? null;
}

async function audioInfo(file) {
  const p = await probe(file);
  const a = p.streams.find((s) => s.codec_type === 'audio');
  if (!a) die(`${file} has no audio stream.`);
  return { duration: Number(p.format.duration), codec: a.codec_name, sampleRate: Number(a.sample_rate), channels: a.channels ?? null };
}

/** Video segment, padded by holding its last frame until `len` seconds (re-encoded at the final settings). */
async function videoPart(src, len, out) {
  const vlen = await duration(src);
  const pad = Math.max(0, len - vlen);
  const vf = `fps=${FPS},scale=${W}:${H}:flags=lanczos,format=yuv420p${pad > 0.001 ? `,tpad=stop_mode=clone:stop_duration=${pad.toFixed(3)}` : ''}`;
  await ffmpeg(['-i', src, '-vf', vf, '-t', len.toFixed(3), '-an', '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-pix_fmt', 'yuv420p', '-r', String(FPS), out]);
}

/** Audio for one segment: silence, then the voice from LEAD_S, padded with silence to exactly `len` seconds. */
async function audioPart(voice, len, out) {
  if (!voice) {
    await ffmpeg(['-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo', '-t', len.toFixed(3), '-c:a', 'pcm_s16le', out]);
    return;
  }
  const delayMs = Math.round(LEAD_S * 1000);
  const af = `aresample=48000,aformat=sample_fmts=s16:channel_layouts=stereo,adelay=${delayMs}:all=1,apad,atrim=0:${len.toFixed(3)}`;
  await ffmpeg(['-i', voice, '-vn', '-af', af, '-c:a', 'pcm_s16le', '-ar', '48000', '-ac', '2', out]);
}

// ------------------------------------------------------------------ plan

const plan = [];
if (SINGLE) {
  const voice = isAbsolute(SINGLE) ? SINGLE : existsSync(resolve(SINGLE)) ? resolve(SINGLE) : join(process.cwd(), SINGLE);
  const alt = join(VOICES, basename(SINGLE));
  const vfile = existsSync(voice) ? voice : existsSync(alt) ? alt : null;
  if (!vfile) die(`--single: ${SINGLE} not found.`);
  const a = await audioInfo(vfile);
  let videoTotal = 0;
  for (const s of segFiles) {
    const d = await duration(s.file);
    plan.push({ id: s.id, title: titles.get(s.id) ?? '', video: d, voice: null, voiceFile: null, final: d, held: 0 });
    videoTotal += d;
  }
  const finalTotal = Math.max(videoTotal, a.duration + LEAD_S + TAIL_S);
  plan[plan.length - 1].final += finalTotal - videoTotal;
  plan[plan.length - 1].held = +(finalTotal - videoTotal).toFixed(3);
  plan.single = { file: vfile, ...a };
} else {
  const missing = [];
  for (const s of segFiles) {
    const v = findVoice(s.id);
    if (!v) missing.push(s.id);
    const d = await duration(s.file);
    const a = v ? await audioInfo(v) : null;
    const final = Math.max(d, a ? a.duration + LEAD_S + TAIL_S : 0);
    plan.push({ id: s.id, title: titles.get(s.id) ?? '', video: d, voice: a?.duration ?? null, voiceFile: v, final, held: +(final - d).toFixed(3) });
  }
  if (missing.length && !ALLOW_SILENT) {
    die(
      `missing voice clips for: ${missing.join(', ')}\n` +
        `Record each in your own voice and save it as ${VOICES}/SNN.m4a (or .wav, .mp3, .aac, .mov), e.g. ${missing[0]}.m4a.\n` +
        'Or run with --allow-silent to keep those segments silent, or --single voice/full.m4a for one continuous take.',
    );
  }
}

const total = plan.reduce((s, p) => s + p.final, 0);
console.log(`\n  seg   video    voice    final   held  title`);
for (const p of plan) {
  console.log(
    `  ${p.id}  ${p.video.toFixed(2).padStart(6)}  ${p.voice != null ? p.voice.toFixed(2).padStart(6) : (SINGLE ? '     -' : ' (none)')}  ${p.final.toFixed(2).padStart(6)}  ${p.held > 0 ? `+${p.held.toFixed(2)}`.padStart(5) : '    -'}  ${p.title}`,
  );
}
if (SINGLE) console.log(`  single take: ${plan.single.file} (${plan.single.duration.toFixed(2)} s)`);
console.log(`  total ${fmtTime(total)} (${total.toFixed(2)} s), limit 5:00`);
if (total > LIMIT_S) {
  die(`the video would be ${fmtTime(total)}, over the 5:00 limit by ${(total - LIMIT_S).toFixed(1)} s. Judges stop watching at five minutes: shorten the longest voice clips (see the table) and run this again.`);
}

// ------------------------------------------------------------------ build

const vParts = [];
const aParts = [];
for (const p of plan) {
  const v = join(WORK, `${p.id}.mp4`);
  await videoPart(join(SEG_DIR, `${p.id}.mp4`), p.final, v);
  vParts.push(v);
  if (!SINGLE) {
    const a = join(WORK, `${p.id}.wav`);
    await audioPart(p.voiceFile, p.final, a);
    aParts.push(a);
  }
  process.stdout.write(`  built ${p.id}\r`);
}
process.stdout.write('\n');

const vList = join(WORK, 'video.txt');
writeFileSync(vList, vParts.map((f) => `file '${f}'`).join('\n') + '\n');
const videoAll = join(WORK, 'video-all.mp4');
await ffmpeg(['-f', 'concat', '-safe', '0', '-i', vList, '-c', 'copy', videoAll]);

const audioAll = join(WORK, 'audio-all.wav');
if (SINGLE) {
  await audioPart(plan.single.file, total, audioAll);
} else {
  const aList = join(WORK, 'audio.txt');
  writeFileSync(aList, aParts.map((f) => `file '${f}'`).join('\n') + '\n');
  await ffmpeg(['-f', 'concat', '-safe', '0', '-i', aList, '-c', 'copy', audioAll]);
}

// Two-pass loudnorm: measure, then normalize linearly to -16 LUFS integrated, -1.5 dBTP.
const TARGET = { I: -16, TP: -1.5, LRA: 11 };
let measured = null;
try {
  const { err } = await ffmpeg(['-loglevel', 'info', '-i', audioAll, '-af', `loudnorm=I=${TARGET.I}:TP=${TARGET.TP}:LRA=${TARGET.LRA}:print_format=json`, '-f', 'null', '-']);
  measured = JSON.parse(err.slice(err.lastIndexOf('{'), err.lastIndexOf('}') + 1));
} catch (e) {
  console.warn(`[assemble] loudness measurement failed (${e.message.split('\n')[0]}); using one-pass loudnorm`);
}
const silentTrack = !measured || !Number.isFinite(Number(measured.input_i)) || Number(measured.input_i) < -70;
const loud = silentTrack
  ? 'anull' // nothing to normalize (all segments silent)
  : `loudnorm=I=${TARGET.I}:TP=${TARGET.TP}:LRA=${TARGET.LRA}:measured_I=${measured.input_i}:measured_TP=${measured.input_tp}:measured_LRA=${measured.input_lra}:measured_thresh=${measured.input_thresh}:offset=${measured.target_offset}:linear=true,aresample=48000`;

await ffmpeg([
  '-i', videoAll,
  '-i', audioAll,
  '-map', '0:v:0', '-map', '1:a:0',
  '-c:v', 'copy',
  '-af', loud,
  '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2',
  '-t', total.toFixed(3),
  '-movflags', '+faststart',
  OUT,
]);

// ------------------------------------------------------------------ verify

const pr = await probe(OUT);
const usedProber = prober;
const v = pr.streams.find((s) => s.codec_type === 'video');
const a = pr.streams.find((s) => s.codec_type === 'audio');
const outDur = Number(pr.format.duration);
let outLoud = null;
try {
  const { err } = await ffmpeg(['-loglevel', 'info', '-i', OUT, '-vn', '-af', 'loudnorm=I=-16:TP=-1.5:LRA=11:print_format=json', '-f', 'null', '-']);
  outLoud = JSON.parse(err.slice(err.lastIndexOf('{'), err.lastIndexOf('}') + 1));
} catch {
  /* reported as null */
}
const checks = {
  video_h264: v?.codec_name === 'h264',
  size_1920x1080: v?.width === 1920 && v?.height === 1080,
  yuv420p: v?.pix_fmt === 'yuv420p',
  fps_30: v?.r_frame_rate === '30/1',
  audio_aac: a?.codec_name === 'aac',
  duration_matches_plan: Math.abs(outDur - total) < 0.25,
  under_5_minutes: outDur <= LIMIT_S,
  loudness_near_minus16_LUFS: silentTrack ? null : outLoud ? Math.abs(Number(outLoud.input_i) + 16) <= 1 : false,
};
const report = {
  createdAt: new Date().toISOString(),
  output: OUT,
  mode: SINGLE ? 'single take' : 'per-segment clips',
  allowSilent: ALLOW_SILENT,
  rules: { voiceStartsAt: LEAD_S, minTailAfterVoice: TAIL_S, finalLength: 'max(video, voice + 0.6 s)', hold: 'last frame (tpad stop_mode=clone)' },
  segments: plan.map((p) => ({
    id: p.id,
    title: p.title,
    video: +p.video.toFixed(3),
    voice: p.voice != null ? +p.voice.toFixed(3) : null,
    voiceFile: p.voiceFile ? basename(p.voiceFile) : null,
    final: +p.final.toFixed(3),
    heldLastFrame: p.held,
  })),
  single: SINGLE ? { file: basename(plan.single.file), duration: +plan.single.duration.toFixed(3) } : undefined,
  totalPlanned: +total.toFixed(3),
  totalPlannedHuman: fmtTime(total),
  probe: { tool: usedProber === 'ffprobe' ? 'ffprobe' : 'ffmpeg -i (ffprobe could not run on this machine)', duration: outDur, video: v, audio: a },
  loudness: { target: TARGET, measuredBefore: measured, measuredAfter: outLoud, silentTrack },
  checks,
};
writeFileSync(REPORT, JSON.stringify(report, null, 2));
rmSync(WORK, { recursive: true, force: true });

console.log(`\n  output   ${OUT}`);
console.log(`  probe    ${v?.codec_name} ${v?.profile ?? ''} ${v?.width}x${v?.height} ${v?.pix_fmt} ${v?.r_frame_rate}; ${a?.codec_name} ${a?.sample_rate} Hz ${a?.channel_layout ?? a?.channels ?? ''}; ${outDur.toFixed(2)} s (${usedProber})`);
console.log(`  loudness ${silentTrack ? 'silent track, not normalized' : outLoud ? `${outLoud.input_i} LUFS integrated, ${outLoud.input_tp} dBTP` : 'not measured'}`);
const bad = Object.entries(checks).filter(([, ok]) => ok === false).map(([k]) => k);
console.log(`  report   ${REPORT}`);
if (bad.length) die(`checks failed: ${bad.join(', ')} (see the report)`);
console.log(`  checks   all passed`);
