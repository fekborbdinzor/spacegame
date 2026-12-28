// Zero-dependency online co-op launcher for SS Marigold.
// Starts server.js (if not already running), opens a public HTTPS tunnel
// (cloudflared if installed, otherwise built-in Windows ssh + localhost.run),
// and automatically copies the shareable URL to the clipboard.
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

let serverProc = null;
let tunnelProc = null;
let healthTimer = null;
let copiedUrl = '';

function cleanup() {
  if (healthTimer) {
    clearInterval(healthTimer);
    healthTimer = null;
  }
  if (tunnelProc && !tunnelProc.killed) {
    try { tunnelProc.kill(); } catch {}
  }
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

  if (process.platform === 'win32') {
    spawn('cmd.exe', ['/c', 'start', '', `http://localhost:${PORT}/`], { detached: true, stdio: 'ignore' }).unref();
  }

  const cloudflaredBin = findCloudflared();
  let urlRegex;

  if (cloudflaredBin) {
    console.log('  Opening Cloudflare Quick Tunnel (HTTPS + WebSockets)...');
    urlRegex = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i;
    tunnelProc = spawn(cloudflaredBin, ['tunnel', '--url', LOCAL_URL], {
      stdio: ['ignore', 'pipe', 'pipe']
    });
  } else if (hasCommand('ssh')) {
    console.log('  cloudflared not found — using built-in SSH tunnel (localhost.run)...');
    console.log('  Tip: For faster tunnels, run: winget install Cloudflare.cloudflared');
    urlRegex = /https:\/\/[a-z0-9-]+\.lhr\.life/i;
    tunnelProc = spawn('ssh', [
      '-o', 'StrictHostKeyChecking=accept-new',
      '-o', 'ServerAliveInterval=30',
      '-R', `80:127.0.0.1:${PORT}`,
      'nokey@localhost.run'
    ], {
      stdio: ['ignore', 'pipe', 'pipe']
    });
  } else {
    console.error('  Neither cloudflared nor ssh was found.');
    console.error('  Install Cloudflare Tunnel: winget install Cloudflare.cloudflared');
    cleanup();
    process.exit(1);
  }

  const waitForPublicHealth = async (url) => {
    const deadline = Date.now() + 60000;
    while (Date.now() < deadline) {
      try {
        const res = await fetch(`${url}/health`, { signal: AbortSignal.timeout(2500) });
        if (res.ok) return true;
      } catch {}
      await new Promise((r) => setTimeout(r, 1500));
    }
    return false;
  };

  let announcing = false;
  const handleChunk = async (chunk) => {
    const text = String(chunk);
    const match = text.match(urlRegex);
    if (match && match[0] && match[0] !== copiedUrl && !announcing) {
      announcing = true;
      const url = match[0];
      copiedUrl = url;
      console.log('');
      console.log('  Waiting for tunnel DNS to go live (usually 5–30s)...');
      const live = await waitForPublicHealth(url);
      if (live) {
        const copied = copyToClipboard(url);
        console.log('');
        console.log('  ================================================');
        console.log(`  READY! SHAREABLE URL: ${url}`);
        console.log(copied
          ? '  (Verified ONLINE & copied to your clipboard!)'
          : '  (Verified ONLINE — select & copy the link above!)');
        console.log('  Keep this window open while playing. Press Ctrl+C to close.');
        console.log('  (Silently checking tunnel health every 30s — will alert only if it drops.)');
        console.log('  ================================================');
        console.log('');
      } else {
        console.log('');
        console.log('  ================================================');
        console.log('  Still could not verify the tunnel after 60s.');
        console.log(`  Assigned URL: ${url}`);
        console.log('  Try waiting a moment, or run: ipconfig /flushdns');
        console.log('  (Not copied yet to avoid sharing an unready link.)');
        console.log('  ================================================');
        console.log('');
      }

      // Quiet periodic tunnel health monitor (alerts only on state changes)
      if (healthTimer) clearInterval(healthTimer);
      let wasOnline = live;
      let failStreak = 0;
      const stamp = () => new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
      healthTimer = setInterval(async () => {
        try {
          const res = await fetch(`${url}/health`, { signal: AbortSignal.timeout(4000) });
          if (res.ok) {
            failStreak = 0;
            if (!wasOnline) {
              wasOnline = true;
              const copied = copyToClipboard(url);
              console.log(`  [${stamp()}] Tunnel is ONLINE: ${url}${copied ? ' (copied to clipboard!)' : ''}`);
            }
            return;
          }
        } catch {}
        failStreak += 1;
        if (wasOnline && failStreak >= 2) {
          wasOnline = false;
          console.log(`  [${stamp()}] WARNING: Tunnel unreachable — friends may disconnect. Check internet or restart start-online.bat.`);
        }
      }, 30000);
      announcing = false;
    }
  };

  tunnelProc.stdout.on('data', handleChunk);
  tunnelProc.stderr.on('data', handleChunk);

  tunnelProc.on('exit', (code) => {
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
