// Renders the captured stdout of a real `forge test --color always` run as a terminal-styled HTML page
// (1920x1080) for the proof segment. The text is the run's output verbatim (ANSI colours kept); the page adds
// only the window chrome, the prompt line that was typed, and a caption saying it is recorded output.

const COLORS = { 30: '#5c6370', 31: '#e06c5b', 32: '#7fbf8f', 33: '#d9b45a', 34: '#7aa2d6', 35: '#c38fd6', 36: '#6fc2c2', 37: '#d8dad3', 90: '#7d828c', 91: '#ef8a7a', 92: '#9ad6a8', 93: '#e8c878', 94: '#9bbbe6', 95: '#d4a8e3', 96: '#8fd6d6', 97: '#f2f3ee' };

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** ANSI SGR (colours, bold, dim) to HTML spans; other escape sequences are dropped. */
export function ansiToHtml(text) {
  let out = '';
  let open = false;
  let state = { color: null, bold: false, dim: false };
  const style = () => {
    const parts = [];
    if (state.color) parts.push(`color:${state.color}`);
    if (state.bold) parts.push('font-weight:600');
    if (state.dim) parts.push('opacity:.7');
    return parts.join(';');
  };
  const re = /\x1b\[([0-9;]*)([A-Za-z])/g;
  let last = 0;
  let m;
  const flush = (chunk) => {
    if (!chunk) return;
    out += esc(chunk);
  };
  while ((m = re.exec(text))) {
    flush(text.slice(last, m.index));
    last = re.lastIndex;
    if (m[2] !== 'm') continue;
    const codes = m[1] === '' ? [0] : m[1].split(';').map(Number);
    for (const c of codes) {
      if (c === 0) state = { color: null, bold: false, dim: false };
      else if (c === 1) state.bold = true;
      else if (c === 2) state.dim = true;
      else if (c === 22) state.bold = state.dim = false;
      else if (c === 39) state.color = null;
      else if (COLORS[c]) state.color = COLORS[c];
    }
    if (open) out += '</span>';
    const st = style();
    open = !!st;
    if (open) out += `<span style="${st}">`;
  }
  flush(text.slice(last));
  if (open) out += '</span>';
  return out;
}

export function forgeTermHtml({ ansi, cwd = 'counterbook/contracts', command = 'forge test', caption }) {
  const body = ansiToHtml(ansi.replace(/\r/g, '').replace(/\n+$/, ''));
  return `<!doctype html>
<html><head><meta charset="utf-8"><title>forge test</title>
<style>
  :root { --bg: #111317; --chrome: #1b1e24; --fg: #d8dad3; --muted: #7d828c; --brass: #d9b45a; }
  html, body { margin: 0; height: 100%; background: #0b0c0f; overflow: hidden; }
  .win { position: absolute; inset: 28px 36px 28px 36px; background: var(--bg); border: 1px solid #2a2e36; border-radius: 10px; overflow: hidden; display: flex; flex-direction: column; }
  .bar { height: 40px; flex: none; background: var(--chrome); display: flex; align-items: center; gap: 9px; padding: 0 16px; border-bottom: 1px solid #2a2e36; }
  .dot { width: 13px; height: 13px; border-radius: 50%; background: #3a3f48; }
  .title { flex: 1; text-align: center; color: var(--muted); font: 500 15px/1 "SF Mono", Menlo, monospace; margin-right: 60px; }
  #scroll { flex: 1; overflow: hidden; padding: 18px 26px 120px; } /* the caption sits in the bottom padding, below the summary */
  pre { margin: 0; color: var(--fg); font: 400 19px/1.5 "SF Mono", Menlo, monospace; white-space: pre; }
  .prompt { color: var(--brass); }
  .cap { position: absolute; right: 64px; bottom: 50px; font: 500 22px/1 "SF Mono", Menlo, monospace; color: #ecede8; background: rgba(20,22,26,.86); border: 1px solid #3a3f48; padding: 12px 14px; border-radius: 4px; }
</style></head>
<body>
  <div class="win">
    <div class="bar"><span class="dot"></span><span class="dot"></span><span class="dot"></span><span class="title">${esc(cwd)}</span></div>
    <div id="scroll"><pre><span class="prompt">${esc(cwd.split('/').pop())} $</span> ${esc(command)}
${body}
<span class="prompt">${esc(cwd.split('/').pop())} $</span> </pre></div>
  </div>
  <div class="cap">${esc(caption)}</div>
</body></html>`;
}
