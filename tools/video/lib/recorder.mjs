// Records a Playwright page to an MP4 at a constant 30 fps from Chrome's own screencast (CDP
// Page.startScreencast, JPEG frames of the rendered page, no OS cursor). Chrome only sends a frame when the
// page changes, so a wall-clock pump writes the latest frame to ffmpeg 30 times a second: the file's
// timeline is the real elapsed time, and a mark taken with `t()` lines up with the frames around it.
// Higher quality than Playwright's recordVideo (VP8 at about 1 Mbit/s), which blurs small text.
import { spawn } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { FFMPEG, FPS, H, W } from './common.mjs';

export class Recorder {
  constructor(page, file, { fps = FPS, quality = 90 } = {}) {
    this.page = page;
    this.file = file;
    this.fps = fps;
    this.quality = quality;
    this.last = null;
    this.frames = 0;
    this.received = 0;
    this.marks = [];
  }

  async start() {
    this.cdp = await this.page.context().newCDPSession(this.page);
    this.ff = spawn(
      FFMPEG,
      [
        '-hide_banner', '-loglevel', 'error', '-y',
        '-f', 'image2pipe', '-c:v', 'mjpeg', '-framerate', String(this.fps), '-i', '-',
        // A near-lossless intermediate; segments are cut and re-encoded from it.
        '-vf', `scale=${W}:${H}:flags=lanczos,format=yuv420p`,
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '12', '-g', String(this.fps), '-r', String(this.fps),
        this.file,
      ],
      { stdio: ['pipe', 'ignore', 'pipe'] },
    );
    this.ffErr = '';
    this.ff.stderr.on('data', (d) => (this.ffErr += d));
    this.ffDone = new Promise((resolve, reject) => {
      this.ff.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`recorder ffmpeg exited ${code}: ${this.ffErr.slice(-2000)}`))));
      this.ff.on('error', reject);
    });
    this.ff.stdin.on('error', () => {}); // surfaced through ffDone
    this.cdp.on('Page.screencastFrame', ({ data, sessionId }) => {
      this.last = Buffer.from(data, 'base64');
      this.received++;
      this.cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
    });
    await this.cdp.send('Page.startScreencast', { format: 'jpeg', quality: this.quality, maxWidth: W, maxHeight: H, everyNthFrame: 1 });
    // Chrome sends a frame on start; nudge a repaint in case the page is idle.
    const t = performance.now();
    while (!this.last) {
      if (performance.now() - t > 1000) await this.page.evaluate(() => document.body.style.setProperty('--rec-nudge', String(Math.random()))).catch(() => {});
      if (performance.now() - t > 15000) throw new Error('no screencast frame from Chrome after 15 s');
      await new Promise((r) => setTimeout(r, 20));
    }
    this.t0 = performance.now();
    this.timer = setInterval(() => this.pump(), 4);
    return this;
  }

  pump() {
    const due = Math.floor(((performance.now() - this.t0) / 1000) * this.fps);
    while (this.frames < due) {
      this.ff.stdin.write(this.last);
      this.frames++;
    }
  }

  /** Seconds since the recording started (its own timeline). */
  t() {
    return (performance.now() - this.t0) / 1000;
  }

  mark(name, extra = {}) {
    const m = { name, t: this.t(), ...extra };
    this.marks.push(m);
    return m.t;
  }

  async stop() {
    this.pump();
    clearInterval(this.timer);
    await this.cdp.send('Page.stopScreencast').catch(() => {});
    this.ff.stdin.end();
    await this.ffDone;
    return { file: this.file, seconds: this.frames / this.fps, framesWritten: this.frames, framesReceived: this.received, marks: this.marks };
  }
}
