// node tools/video/split-take.mjs <take.(m4a|wav|...)> <plan.json>
//
// Turns ONE continuous narration take, recorded by the presenter, into the per-segment clips that
// assemble.mjs expects (voice/S01.wav ... voice/S13.wav). It never generates, synthesizes, clones or re-voices
// anything. The only edits are the ones any audio editor makes:
//   - cutting the take at the pauses between segments (and removing listed false starts or over-long pauses),
//     with 12 ms fades at every cut so there are no clicks;
//   - a gentle clean-up of the whole take, applied once so every clip sounds the same: a 70 Hz high-pass
//     (desk rumble), mild FFT noise reduction (12 dB, room hiss), a soft downward expander that lowers room
//     noise in the pauses by at most 12 dB (never to digital silence), 2.5:1 compression on the loudest
//     syllables only, gain to -16 LUFS
//     and a peak limiter (about -1.8 dBFS, so true peak stays under -1.5 dBTP). No pitch, speed or timbre change.
//
// plan.json: { "sections": [ { "id": "S01", "from": 0.42, "to": 12.6, "cut": [[3.1, 3.9]] }, ... ] }
//   from/to are seconds in the original take; "cut" lists ranges inside the section to remove.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { OUT_DIR, VOICE_DIR, ensureDir, ffmpeg } from './lib/common.mjs';

const [takeArg, planArg] = process.argv.slice(2);
if (!takeArg || !planArg) {
  console.error('usage: node tools/video/split-take.mjs <take> <plan.json>');
  process.exit(1);
}
const TAKE = resolve(takeArg);
const plan = JSON.parse(readFileSync(resolve(planArg), 'utf8'));
if (!existsSync(TAKE)) throw new Error(`${TAKE} not found`);

const WORK = ensureDir(join(OUT_DIR, 'split-work'));
const FADE = 0.012;

const measure = async (file, pre = '') => {
  const { err } = await ffmpeg(['-loglevel', 'info', '-i', file, '-af', `${pre}loudnorm=I=-16:TP=-1.5:LRA=11:print_format=json`, '-f', 'null', '-']);
  return JSON.parse(err.slice(err.lastIndexOf('{'), err.lastIndexOf('}') + 1));
};

// 1. clean + compress the whole take once (48 kHz mono, 32-bit float to keep headroom between steps)
const CLEAN_CHAIN = 'aresample=48000,highpass=f=70:poles=2,afftdn=nr=12:nf=-66:tn=1,agate=threshold=0.0025:ratio=3:range=0.25:attack=8:release=220:knee=3,acompressor=threshold=-27dB:ratio=2.5:attack=5:release=120:knee=4';
const stage1 = join(WORK, 'take-clean.wav');
await ffmpeg(['-i', TAKE, '-vn', '-ac', '1', '-af', CLEAN_CHAIN, '-c:a', 'pcm_f32le', stage1]);

// 2. gain to -16 LUFS, then a true-peak limiter at -1.5 dBTP
const m1 = await measure(stage1);
const gain = -16 - Number(m1.input_i);
const stage2 = join(WORK, 'take-master.wav');
await ffmpeg(['-i', stage1, '-af', `volume=${gain.toFixed(2)}dB,alimiter=limit=0.81:attack=5:release=60:level=disabled`, '-c:a', 'pcm_f32le', stage2]);
const m2 = await measure(stage2);

// 3. cut the sections
ensureDir(VOICE_DIR);
const report = [];
for (const s of plan.sections) {
  const keep = [];
  let at = s.from;
  for (const [a, b] of [...(s.cut ?? [])].sort((x, y) => x[0] - y[0])) {
    if (a > at) keep.push([at, a]);
    at = Math.max(at, b);
  }
  if (s.to > at) keep.push([at, s.to]);
  const parts = keep.map(([a, b], i) => {
    const len = b - a;
    return `[0:a]atrim=${a.toFixed(3)}:${b.toFixed(3)},asetpts=PTS-STARTPTS,afade=t=in:d=${FADE},afade=t=out:st=${(len - FADE).toFixed(3)}:d=${FADE}[p${i}]`;
  });
  const graph = `${parts.join(';')};${keep.map((_, i) => `[p${i}]`).join('')}concat=n=${keep.length}:v=0:a=1[out]`;
  const out = join(VOICE_DIR, `${s.id}.wav`);
  await ffmpeg(['-i', stage2, '-filter_complex', graph, '-map', '[out]', '-c:a', 'pcm_s24le', '-ar', '48000', '-ac', '1', out]);
  const length = keep.reduce((t, [a, b]) => t + (b - a), 0);
  report.push({ id: s.id, from: s.from, to: s.to, removed: s.cut ?? [], seconds: +length.toFixed(3) });
  console.log(`  ${s.id}  ${s.from.toFixed(2).padStart(7)} → ${s.to.toFixed(2).padStart(7)}  ${length.toFixed(2).padStart(6)} s${s.cut?.length ? `  (removed ${s.cut.length} range${s.cut.length > 1 ? 's' : ''})` : ''}`);
}

writeFileSync(
  join(OUT_DIR, 'split-report.json'),
  JSON.stringify({ take: TAKE, chain: CLEAN_CHAIN, gainDb: +gain.toFixed(2), limiter: '-1.5 dBTP', before: m1, after: m2, sections: report }, null, 2),
);
console.log(`  take after clean-up: ${m2.input_i} LUFS, ${m2.input_tp} dBTP (gain ${gain.toFixed(2)} dB after compression)`);
