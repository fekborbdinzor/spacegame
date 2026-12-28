// Zero-dependency online co-op launcher for SS Marigold.
// 1. Starts server.js (if not already running) and opens http://localhost:3000/
// 2. Tries Cloudflare Quick Tunnel first (fast, best routing to India)
// 3. Automatically falls back to built-in Windows SSH (localhost.run) if Cloudflare DNS lags
// 4. Only prints and copies the shareable URL once it is verified LIVE online!
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import process from 'node:process';

const PORT = Number(process.env.PORT) || 3000;
const LOCAL_URL = `http://127.0.0.1:${PORT}`;
const HEALTH_URL = `${LOCAL_URL}/health`;

function hasCommand(cmd) {
  try {
    execFileSync(process.platform === 'win32' ? 'where.exe' : 'which', [cmd], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function findCloudflared() {
  if (hasCommand('cloudflared')) return 'cloudflared';
  const candidates = [
    'C:\\Program Files (x86)\\cloudflared\\cloudflared.exe',
    'C:\\Program Files\\cloudflared\\cloudflared.exe'
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

function copyToClipboard(text) {
  try {
    if (process.platform === 'win32') {
      execFileSync('clip.exe', [], { input: text, stdio: ['pipe', 'ignore', 'ignore'] });
      return true;
    }
    if (process.platform === 'darwin') {
      execFileSync('pbcopy', [], { input: text, stdio: ['pipe', 'ignore', 'ignore'] });
      return true;
    }
  } catch {}
  return false;
}

async function isServerRunning() {
  try {
    const res = await fetch(HEALTH_URL, { signal: AbortSignal.timeout(1200) });
    return res.ok;
  } catch {
    return false;
  }
}

async function waitForServer(timeoutMs = 6000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await isServerRunning()) return true;
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
}

async function probePublicHealth(url) {
  try {
    const res = await fetch(`${url}/health`, { signal: AbortSignal.timeout(4000) });
    return res.ok;
  } catch {
    return false;
  }
}

async function isDnsLiveOnCloudflare(url) {
  try {
    const host = new URL(url).hostname;
    const res = await fetch(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(host)}&type=A`, {
      headers: { Accept: 'application/dns-json' },
      signal: AbortSignal.timeout(3000)
    });
    if (!res.ok) return false;
    const data = await res.json();
    return data && data.Status === 0 && Array.isArray(data.Answer) && data.Answer.length > 0;
  } catch {
    return false;
  }
}

let serverProc = null;
let tunnelProc = null;
let healthTimer = null;
let shuttingDown = false;

function stopTunnel() {
  if (tunnelProc && !tunnelProc.killed) {
    try { tunnelProc.kill(); } catch {}
  }
  tunnelProc = null;
}

function cleanup() {
  shuttingDown = true;
  if (healthTimer) {
    clearInterval(healthTimer);
    healthTimer = null;
  }
  stopTunnel();
  if (serverProc && !serverProc.killed) {
    try { serverProc.kill(); } catch {}
  }
}

process.on('SIGINT', () => {
  console.log('\nStopping SS Marigold online tunnel...');
  cleanup();
  process.exit(0);
});
process.on('SIGTERM', () => {
  cleanup();
  process.exit(0);
});

function startHealthMonitor(url) {
  if (healthTimer) clearInterval(healthTimer);
  let wasOnline = true;
  let failStreak = 0;
  const stamp = () => new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  healthTimer = setInterval(async () => {
    if (shuttingDown) return;
    if (await probePublicHealth(url) || await isDnsLiveOnCloudflare(url)) {
      failStreak = 0;
      if (!wasOnline) {
        wasOnline = true;
        const copied = copyToClipboard(url);
        console.log(`  [${stamp()}] Tunnel is ONLINE: ${url}${copied ? ' (copied to clipboard!)' : ''}`);
      }
      return;
    }
    failStreak += 1;
    if (wasOnline && failStreak >= 2) {
      wasOnline = false;
      console.log(`  [${stamp()}] WARNING: Tunnel unreachable — friends may disconnect. Check internet or restart start-online.bat.`);
    }
  }, 30000);
}

function announceReady(url, providerLabel) {
  const copied = copyToClipboard(url);
  console.log('');
  console.log('  ================================================');
  console.log(`  READY! (${providerLabel})`);
  console.log(`  SHAREABLE URL: ${url}`);
  console.log(copied
    ? '  (Verified ONLINE & copied to your clipboard!)'
    : '  (Verified ONLINE — select & copy the link above!)');
  console.log('  Keep this window open while playing. Press Ctrl+C to close.');
  console.log('  (Silently checking tunnel health every 30s — will alert only if it drops.)');
  console.log('  ================================================');
  console.log('');
  startHealthMonitor(url);
}

function tryCloudflared(bin) {
  return new Promise((resolve) => {
    console.log('  Trying Cloudflare Quick Tunnel...');
    const urlRegex = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i;
    const proc = spawn(bin, ['tunnel', '--url', LOCAL_URL, '--protocol', 'http2'], {
      stdio: ['ignore', 'pipe', 'pipe']
    });
    tunnelProc = proc;

    let assignedUrl = '';
    let registered = false;
    let settled = false;
    let checking = false;

    const fail = (reason) => {
      if (settled) return;
      settled = true;
      console.log(`  Cloudflare tunnel not ready (${reason}).`);
      try { proc.kill(); } catch {}
      if (tunnelProc === proc) tunnelProc = null;
      resolve(null);
    };

    const failTimer = setTimeout(() => fail('timed out waiting for DNS'), 22000);

    const checkLive = async (url) => {
      if (checking || settled) return;
      checking = true;
      console.log('  Cloudflare connected — checking DNS...');
      await new Promise((r) => setTimeout(r, 4000));
      for (let i = 0; i < 4 && !settled && !shuttingDown; i++) {
        if (await probePublicHealth(url) || await isDnsLiveOnCloudflare(url)) {
          settled = true;
          clearTimeout(failTimer);
          resolve({ url, proc, label: 'Cloudflare' });
          return;
        }
        await new Promise((r) => setTimeout(r, 3500));
      }
      fail('DNS did not propagate yet');
    };

    const onData = (chunk) => {
      if (settled) return;
      const text = String(chunk);
      if (!assignedUrl) {
        const m = text.match(urlRegex);
        if (m && m[0]) assignedUrl = m[0];
      }
      if (!registered && /Registered tunnel connection/i.test(text)) {
        registered = true;
      }
      if (assignedUrl && registered) checkLive(assignedUrl);
    };

    proc.stdout.on('data', onData);
    proc.stderr.on('data', onData);
    proc.on('exit', () => {
      clearTimeout(failTimer);
      fail('exited');
    });
  });
}

function tryLocalhostRun() {
  return new Promise((resolve) => {
    console.log('  Trying built-in SSH backup tunnel (localhost.run)...');
    const urlRegex = /https:\/\/[a-z0-9.-]+\.lhr\.life/i;
    const proc = spawn('ssh', [
      '-T',
      '-o', 'StrictHostKeyChecking=accept-new',
      '-o', 'ServerAliveInterval=30',
      '-o', 'ConnectTimeout=8',
      '-R', `80:127.0.0.1:${PORT}`,
      'nokey@localhost.run'
    ], {
      stdio: ['ignore', 'pipe', 'pipe']
    });
    tunnelProc = proc;

    let settled = false;
    let checking = false;

    const fail = (reason) => {
      if (settled) return;
      settled = true;
      console.log(`  SSH backup tunnel failed (${reason}).`);
      try { proc.kill(); } catch {}
      if (tunnelProc === proc) tunnelProc = null;
      resolve(null);
    };

    const failTimer = setTimeout(() => fail('timed out'), 30000);

    const checkLive = async (url) => {
      if (checking || settled) return;
      checking = true;
      console.log('  Backup tunnel assigned — verifying live...');
      for (let i = 0; i < 6 && !settled && !shuttingDown; i++) {
        if (await probePublicHealth(url)) {
          settled = true;
          clearTimeout(failTimer);
          resolve({ url, proc, label: 'localhost.run SSH' });
          return;
        }
        await new Promise((r) => setTimeout(r, 2500));
      }
      fail('did not respond to health check');
    };

    const onData = (chunk) => {
      if (settled) return;
      const m = String(chunk).match(urlRegex);
      if (m && m[0]) checkLive(m[0]);
    };

    proc.stdout.on('data', onData);
    proc.stderr.on('data', onData);
    proc.on('exit', () => {
      clearTimeout(failTimer);
      fail('exited');
    });
  });
}

async function main() {
  console.log('');
  console.log('  === SS Marigold Online Co-op Launcher ===');
  console.log('');

  if (await isServerRunning()) {
    console.log(`  Reusing running SS Marigold server at http://localhost:${PORT}/`);
  } else {
    console.log(`  Starting local server on port ${PORT}...`);
    serverProc = spawn(process.execPath, ['server.js'], {
      cwd: process.cwd(),
      env: { ...process.env, PORT: String(PORT) },
      stdio: 'ignore'
    });
    const ok = await waitForServer();
    if (!ok) {
      console.error(`  Could not start server.js on port ${PORT}.`);
      cleanup();
      process.exit(1);
    }
    console.log(`  Local server ready at http://localhost:${PORT}/`);
  }

  if (process.platform === 'win32' && !process.argv.includes('--no-open')) {
    spawn('cmd.exe', ['/c', 'start', '', `http://localhost:${PORT}/`], { detached: true, stdio: 'ignore' }).unref();
  }

  let result = null;
  const cloudflaredBin = findCloudflared();
  if (cloudflaredBin) {
    result = await tryCloudflared(cloudflaredBin);
  }
  if (!result && !shuttingDown && hasCommand('ssh')) {
    result = await tryLocalhostRun();
  }

  if (!result) {
    console.error('');
    console.error('  Could not establish an online tunnel right now.');
    console.error('  Your local game still works at http://localhost:' + PORT + '/');
    console.error('  Wait a minute and try start-online.bat again.');
    cleanup();
    process.exit(1);
  }

  announceReady(result.url, result.label);

  result.proc.on('exit', (code) => {
    if (shuttingDown) return;
    console.log(`\n  Tunnel exited (code ${code}).`);
    cleanup();
    process.exit(code || 0);
  });
}

main().catch((err) => {
  console.error('Launcher error:', err);
  cleanup();
  process.exit(1);
});
