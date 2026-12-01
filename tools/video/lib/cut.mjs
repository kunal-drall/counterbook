// Cuts segments out of raw recordings: trim, honest speed-ups (setpts, with an "Nx speed" caption burned in
// while the speed-up plays), and joins. Every output uses the same H.264 settings so the preview can be
// concatenated without re-encoding.
import { writeFileSync } from 'node:fs';
import { FPS, X264_SEGMENT, captionFilter, ffmpeg } from './common.mjs';

/** Splits [start, end] into normal and sped-up parts. `speeds` use the raw file's timeline. */
export function planParts(start, end, speeds = []) {
  const parts = [];
  let t = start;
  for (const s of [...speeds].sort((a, b) => a.t0 - b.t0)) {
    const a = Math.max(s.t0, t);
    const b = Math.min(s.t1, end);
    if (b <= a) continue;
    if (a > t) parts.push({ a: t, b: a, factor: 1 });
    parts.push({ a, b, factor: s.factor });
    t = b;
  }
  if (t < end) parts.push({ a: t, b: end, factor: 1 });
  return parts;
}

/** Output duration of a plan, in seconds. */
export const planDuration = (parts) => parts.reduce((s, p) => s + (p.b - p.a) / p.factor, 0);

export async function cutSegment(raw, out, { start, end, speeds = [] }) {
  const parts = planParts(start, end, speeds);
  const n = parts.length;
  let fc = `[0:v]split=${n}${parts.map((_, i) => `[s${i}]`).join('')};`;
  parts.forEach((p, i) => {
    const a = (p.a - start).toFixed(3);
    const b = (p.b - start).toFixed(3);
    fc += `[s${i}]trim=start=${a}:end=${b},setpts=(PTS-STARTPTS)/${p.factor}`;
    if (p.factor !== 1) fc += `,fps=${FPS},${captionFilter(`${p.factor}x speed`, { size: 24 })}`;
    fc += `[p${i}];`;
  });
  fc += `${parts.map((_, i) => `[p${i}]`).join('')}concat=n=${n}:v=1:a=0,fps=${FPS},format=yuv420p[v]`;
  await ffmpeg(['-ss', start.toFixed(3), '-to', end.toFixed(3), '-i', raw, '-filter_complex', fc, '-map', '[v]', ...X264_SEGMENT, out]);
  return parts.map((p) => ({ from: +p.a.toFixed(2), to: +p.b.toFixed(2), factor: p.factor, outSeconds: +((p.b - p.a) / p.factor).toFixed(2) }));
}

/** Joins clips that share size and frame rate into one segment (re-encoded). */
export async function joinClips(files, out) {
  const inputs = files.flatMap((f) => ['-i', f]);
  const fc = `${files.map((_, i) => `[${i}:v]`).join('')}concat=n=${files.length}:v=1:a=0,fps=${FPS},format=yuv420p[v]`;
  await ffmpeg([...inputs, '-filter_complex', fc, '-map', '[v]', ...X264_SEGMENT, out]);
}

/** Concatenates finished segments (same encoding) without re-encoding. */
export async function concatCopy(files, out, listFile) {
  writeFileSync(listFile, files.map((f) => `file '${f.replace(/'/g, "'\\''")}'`).join('\n') + '\n');
  await ffmpeg(['-f', 'concat', '-safe', '0', '-i', listFile, '-c', 'copy', '-movflags', '+faststart', out]);
}
