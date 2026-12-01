// Port and process helpers for devnet.mjs: tell whether a devnet port is really free, name whatever holds
// it, and (for `pnpm devnet --fresh`) stop the processes a previous devnet run left behind.
//
// A bind test alone is not enough on macOS: `next dev` listens on the IPv6 wildcard, and a new socket can
// still bind 127.0.0.1 on the same port. The new app then fails to start while the old one keeps
// answering http://localhost:3105 with the previous chain's deployment. So a port counts as busy if a bind
// on 127.0.0.1 fails OR a TCP connect to 127.0.0.1 or ::1 succeeds.
import { spawnSync } from 'node:child_process';
import { connect, createServer } from 'node:net';
import { sleep } from './common.mjs';

function canBind(port) {
  return new Promise((resolve) => {
    const s = createServer();
    s.once('error', () => resolve(false));
    s.once('listening', () => s.close(() => resolve(true)));
    s.listen(port, '127.0.0.1');
  });
}

function answers(port, host) {
  return new Promise((resolve) => {
    const sock = connect({ port, host });
    const done = (v) => {
      sock.destroy();
      resolve(v);
    };
    sock.setTimeout(500, () => done(false));
    sock.once('connect', () => done(true));
    sock.once('error', () => done(false));
  });
}

export async function portBusy(port) {
  if (!(await canBind(port))) return true;
  return (await answers(port, '127.0.0.1')) || (await answers(port, '::1'));
}

/** All processes: pid, ppid, pgid, command line. */
export function listProcs() {
  const r = spawnSync('ps', ['-axo', 'pid=,ppid=,pgid=,command='], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  if (r.status !== 0) return [];
  return r.stdout
    .split('\n')
    .map((l) => l.match(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/))
    .filter(Boolean)
    .map(([, pid, ppid, pgid, command]) => ({ pid: Number(pid), ppid: Number(ppid), pgid: Number(pgid), command }));
}

/** This process and its ancestors (pnpm, the sh -c wrapper, the shell): never signalled. */
function selfAndAncestors(procs) {
  const byPid = new Map(procs.map((p) => [p.pid, p]));
  const out = new Set();
  for (let pid = process.pid; pid > 1 && !out.has(pid); pid = byPid.get(pid)?.ppid ?? 0) out.add(pid);
  return out;
}

/** PIDs listening on a TCP port (lsof; empty if lsof is unavailable). */
export function portHolders(port) {
  const r = spawnSync('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t'], { encoding: 'utf8' });
  if (r.error || !r.stdout) return [];
  return [...new Set(r.stdout.split('\n').filter(Boolean).map(Number))];
}

const short = (cmd) => (cmd.length > 110 ? `${cmd.slice(0, 107)}...` : cmd);

/** "pid 123 (anvil --host ...)" for each process listening on the port, or a hint when lsof can't tell. */
export function describeHolders(port, procs = listProcs()) {
  const pids = portHolders(port);
  if (!pids.length) return 'holder unknown (lsof found no listener; check `lsof -nP -iTCP:' + port + '`)';
  return pids.map((pid) => `pid ${pid} (${short(procs.find((p) => p.pid === pid)?.command ?? '?')})`).join(', ');
}

// What a previous devnet run leaves behind. Matched on the command line; only node, anvil and next
// processes are touched.
const DEVNET_SCRIPT = /tools\/local-devnet\/(devnet|scenario|capture|hypercore)\.mjs/;
const KNOWN_HOLDER = /(^|\/)(anvil|node|next-server|next)(\s|$)|next dev|next-server|tools\/local-devnet\//;
const isNode = (cmd) => /(^|\/)node(\s|$)/.test(cmd.split(' ')[0]) || cmd.startsWith('node ');

function signal(pid, sig) {
  try {
    process.kill(pid, sig);
    return true;
  } catch {
    return false;
  }
}

async function waitGone(pids, ms) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (pids.every((pid) => !signal(pid, 0))) return true;
    await sleep(200);
  }
  return pids.every((pid) => !signal(pid, 0));
}

/**
 * Stops what a previous devnet left running: first any other devnet.mjs (its own Ctrl-C cleanup stops its
 * anvil, simulator and app), then stray scenario / capture / simulator scripts, then whatever still listens
 * on the devnet ports, if it is anvil, node or next (the whole process group, so `next dev` and its server
 * go together). Anything else on a devnet port is left alone and reported, and the caller stops.
 * Returns { stopped: string[], blocked: string[] }.
 */
export async function stopStaleDevnet(ports, log) {
  const stopped = [];
  const blocked = [];
  let procs = listProcs();
  const keep = selfAndAncestors(procs);

  const scripts = procs.filter((p) => !keep.has(p.pid) && isNode(p.command) && DEVNET_SCRIPT.test(p.command));
  const parents = scripts.filter((p) => /local-devnet\/devnet\.mjs/.test(p.command));
  const others = scripts.filter((p) => !parents.includes(p));
  for (const group of [parents, others]) {
    if (!group.length) continue;
    for (const p of group) {
      log(`stopping pid ${p.pid} from a previous run: ${short(p.command)}`);
      signal(p.pid, 'SIGTERM');
      stopped.push(`pid ${p.pid} ${short(p.command)}`);
    }
    // devnet.mjs SIGKILLs its children 2 s after SIGTERM, then exits.
    if (!(await waitGone(group.map((p) => p.pid), 4_000))) for (const p of group) signal(p.pid, 'SIGKILL');
  }

  for (const [port, what] of ports) {
    if (!(await portBusy(port))) continue;
    procs = listProcs();
    const pids = portHolders(port);
    if (!pids.length) {
      blocked.push(`port ${port} (${what}) is in use and lsof cannot name the process`);
      continue;
    }
    for (const pid of pids) {
      const p = procs.find((x) => x.pid === pid);
      if (!p || keep.has(pid)) continue;
      if (!KNOWN_HOLDER.test(p.command)) {
        blocked.push(`port ${port} (${what}) is held by pid ${pid} (${short(p.command)}), which is not a devnet process`);
        continue;
      }
      // Signal the process group only if nothing in it is one of our ancestors or an interactive shell.
      const group = procs.filter((x) => x.pgid === p.pgid);
      const groupSafe = p.pgid > 1 && !group.some((x) => keep.has(x.pid) || /(^|\/)-?(zsh|bash|fish|sh|login)(\s|$)/.test(x.command));
      log(`port ${port} (${what}): stopping pid ${pid}${groupSafe ? ` and its process group ${p.pgid}` : ''}: ${short(p.command)}`);
      if (groupSafe) signal(-p.pgid, 'SIGTERM');
      else signal(pid, 'SIGTERM');
      stopped.push(`port ${port}: pid ${pid} ${short(p.command)}`);
      if (!(await waitGone([pid], 3_000))) {
        if (groupSafe) signal(-p.pgid, 'SIGKILL');
        else signal(pid, 'SIGKILL');
        await waitGone([pid], 2_000);
      }
    }
  }
  // The OS can take a moment to release a listening socket.
  for (const [port, what] of ports) {
    for (let i = 0; i < 25 && (await portBusy(port)); i++) await sleep(200);
    if ((await portBusy(port)) && !blocked.some((b) => b.startsWith(`port ${port} `))) {
      blocked.push(`port ${port} (${what}) is still in use: ${describeHolders(port)}`);
    }
  }
  return { stopped, blocked };
}
