/*
 * Device bridge — the Windows equivalent of Mac device pairing.
 *
 * Approach credited to the MIT-licensed community ports
 * treshepard/muse-desktop-windows and its fork JackalZheng/deskbridge-windows:
 * a small authenticated HTTP/JSON API inside the app, bound only to
 * 127.0.0.1 + Tailscale addresses (100.64.0.0/10), reached by your Muse
 * over your private tailnet (ideally SSH to the PC, then call localhost,
 * so the token never travels). This is an original Node implementation.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { execFile, spawn } = require('child_process');

const PORT = 8765;
let servers = new Map(), rescanTimer = null, opts = null, token = null;
const authFailures = new Map();

const isTailscale = (ip) => { const p = ip.split('.').map(Number); return p[0] === 100 && p[1] >= 64 && p[1] <= 127; };
const isLoopback = (ip) => ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
function tailscaleAddresses() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces()))
    for (const n of list || []) if (n.family === 'IPv4' && isTailscale(n.address)) out.push(n.address);
  return out;
}
function tokenPath() { return path.join(opts.userData, 'bridge-token.txt'); }
function loadToken() {
  try { token = fs.readFileSync(tokenPath(), 'utf8').trim(); } catch {}
  if (!token || token.length < 32) {
    token = crypto.randomBytes(32).toString('hex');
    fs.mkdirSync(opts.userData, { recursive: true });
    fs.writeFileSync(tokenPath(), token, { mode: 0o600 });
  }
  return token;
}
const fingerprint = () => crypto.createHash('sha256').update(token || '').digest('hex').slice(0, 12);
function audit(entry) {
  try {
    const file = path.join(opts.userData, 'bridge-log.jsonl');
    if (fs.existsSync(file) && fs.statSync(file).size > 10 * 1024 * 1024) fs.renameSync(file, file + '.1');
    fs.appendFileSync(file, JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n');
  } catch {}
}
function authOk(req) {
  const given = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!given || !token) return false;
  const a = crypto.createHash('sha256').update(given).digest();
  const b = crypto.createHash('sha256').update(token).digest();
  return crypto.timingSafeEqual(a, b);
}

function ps(script, timeout = 60000) {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') return resolve({ ok: false, error: 'PowerShell is Windows-only' });
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    execFile('powershell.exe', ['-NoProfile', '-EncodedCommand', encoded],
      { timeout, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) =>
        resolve(err ? { ok: false, error: String(stderr || err.message).slice(0, 4000) }
                    : { ok: true, data: String(stdout).trim() }));
  });
}
const psJson = (v) => `'${JSON.stringify(v).replace(/'/g, "''")}'`;

function guardPath(p) {
  const s = opts.getSettings();
  const full = path.resolve(String(p || ''));
  if ((s.blockedFolders || []).some(b => full.toLowerCase().startsWith(path.resolve(b).toLowerCase())))
    throw new Error('Path is in a blocked folder');
  if (!s.fullDiskAccess) {
    const home = os.homedir();
    if (!full.toLowerCase().startsWith(home.toLowerCase()))
      throw new Error('Full Disk Access is off: paths are limited to your user folder. Enable it in Settings → File System Access.');
  }
  return full;
}
function guardApp(name) {
  const s = opts.getSettings();
  if ((s.blockedApps || []).some(b => b.toLowerCase() === String(name || '').toLowerCase()))
    throw new Error(`App is blocked in Settings → Computer Use: ${name}`);
}

async function approve(route, summary) {
  const s = opts.getSettings();
  if (s.computerUsePolicy === 'deny') throw new Error('Computer use policy is Never allow');
  if (s.computerUsePolicy === 'allow' || opts.sessionAllowed()) return;
  const ok = await opts.askApproval(route, summary);
  if (!ok) throw new Error('Denied by user on this PC');
}

const routes = {
  'GET /health': async () => ({ bridge: 'muse-windows', version: opts.version, running: true, paused: !!opts.getSettings().bridgePaused }),
  'GET /info': async () => ({
    machine: os.hostname(), user: os.userInfo().username, os: `${os.type()} ${os.release()}`,
    arch: os.arch(), port: PORT, tailscale: tailscaleAddresses(),
    home: os.homedir(), fullDiskAccess: !!opts.getSettings().fullDiskAccess,
    policy: opts.getSettings().computerUsePolicy
  }),
  'POST /log': async (b) => {
    const file = path.join(opts.userData, 'bridge-log.jsonl');
    const lines = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n') : [];
    return lines.slice(-(b.count || 50)).map(l => { try { return JSON.parse(l); } catch { return l; } });
  },

  /* Files — Mac: files/folders on the paired device */
  'POST /files/list': async (b) => fs.readdirSync(guardPath(b.path), { withFileTypes: true }).slice(0, 2000)
    .map(e => ({ name: e.name, dir: e.isDirectory(), path: path.join(guardPath(b.path), e.name) })),
  'POST /files/stat': async (b) => { const p = guardPath(b.path), st = fs.statSync(p);
    return { path: p, size: st.size, dir: st.isDirectory(), modified: st.mtime.toISOString() }; },
  'POST /files/search': async (b) => {
    const root = guardPath(b.root || os.homedir()), q = String(b.pattern || '*').replace(/\*/g, '').toLowerCase();
    const out = [], deadline = Date.now() + 15000;
    (function walk(dir, depth) {
      if (out.length >= (b.max || 200) || depth > 8 || Date.now() > deadline) return;
      let entries; try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        const full = path.join(dir, e.name);
        try { guardPath(full); } catch { continue; }
        if (!q || e.name.toLowerCase().includes(q)) out.push({ name: e.name, path: full, dir: e.isDirectory() });
        if (e.isDirectory() && e.name !== 'node_modules') walk(full, depth + 1);
        if (out.length >= (b.max || 200)) return;
      }
    })(root, 0);
    return out;
  },
  'POST /files/read-text': async (b) => { const p = guardPath(b.path);
    if (fs.statSync(p).size > 25 * 1024 * 1024) throw new Error('File over 25 MB');
    return { text: fs.readFileSync(p, 'utf8') }; },
  'POST /files/read-base64': async (b) => { const p = guardPath(b.path);
    if (fs.statSync(p).size > 25 * 1024 * 1024) throw new Error('File over 25 MB');
    return { base64: fs.readFileSync(p).toString('base64') }; },
  'POST /files/write-text': async (b) => { const p = guardPath(b.path);
    fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, String(b.text ?? '')); return { path: p }; },
  'POST /files/write-base64': async (b) => { const p = guardPath(b.path);
    fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, Buffer.from(b.base64 || '', 'base64')); return { path: p }; },
  'POST /files/mkdir': async (b) => { fs.mkdirSync(guardPath(b.path), { recursive: true }); return { path: guardPath(b.path) }; },
  'POST /files/copy': async (b) => { fs.cpSync(guardPath(b.from), guardPath(b.to), { recursive: true, force: !!b.overwrite }); return { to: guardPath(b.to) }; },
  'POST /files/move': async (b) => { fs.renameSync(guardPath(b.from), guardPath(b.to)); return { to: guardPath(b.to) }; },
  'POST /files/zip': async (b) => ps(`Compress-Archive -LiteralPath ${psJson(guardPath(b.from))} -DestinationPath ${psJson(guardPath(b.to))} ${b.overwrite ? '-Force' : ''}`),
  'POST /files/unzip': async (b) => ps(`Expand-Archive -LiteralPath ${psJson(guardPath(b.from))} -DestinationPath ${psJson(guardPath(b.to))} ${b.overwrite ? '-Force' : ''}`),
  'POST /files/trash': async (b) => { const p = guardPath(b.path);
    if (process.platform === 'win32') {
      const r = await ps(`Add-Type -AssemblyName Microsoft.VisualBasic; $p=${psJson(p)}; if (Test-Path -LiteralPath $p -PathType Container) { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($p,'OnlyErrorDialogs','SendToRecycleBin') } else { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($p,'OnlyErrorDialogs','SendToRecycleBin') }`);
      if (!r.ok) throw new Error(r.error);
    } else fs.rmSync(p, { recursive: true, force: true });
    return { trashed: p }; },
  'POST /files/delete': async (b) => { if (b.confirm !== true) throw new Error('Permanent delete requires "confirm": true');
    await approve('/files/delete', b.path); fs.rmSync(guardPath(b.path), { recursive: true, force: true }); return { deleted: b.path }; },
  'POST /files/hash': async (b) => ({ sha256: crypto.createHash('sha256').update(fs.readFileSync(guardPath(b.path))).digest('hex') }),
  'POST /files/open': async (b) => { const p = guardPath(b.path); await opts.openPath(p); return { opened: p }; },
  'POST /files/reveal': async (b) => { opts.reveal(guardPath(b.path)); return { revealed: b.path }; },

  /* Exec — Mac: native programs / computer control */
  'POST /exec/run': async (b) => {
    await approve('/exec/run', `${b.program} ${(b.args || []).join(' ')}`);
    return new Promise((resolve) => {
      const child = spawn(String(b.program), b.args || [], { cwd: b.cwd ? guardPath(b.cwd) : os.homedir(), windowsHide: true });
      let out = '', err = '';
      const timer = setTimeout(() => child.kill(), Math.min(b.timeoutMs || 120000, 600000));
      child.stdout.on('data', d => { if (out.length < 1024 * 1024) out += d; });
      child.stderr.on('data', d => { if (err.length < 1024 * 1024) err += d; });
      child.on('error', e => { clearTimeout(timer); resolve({ ok: false, error: e.message }); });
      child.on('close', code => { clearTimeout(timer); resolve({ code, stdout: out, stderr: err }); });
    });
  },
  'POST /exec/powershell': async (b) => { await approve('/exec/powershell', String(b.script || '').slice(0, 200)); return ps(String(b.script || ''), Math.min(b.timeoutMs || 120000, 600000)); },

  /* Apps & windows */
  'POST /apps/list': async () => {
    const r = await ps(`Get-Process | Where-Object { $_.MainWindowTitle } | Select-Object Id,ProcessName,MainWindowTitle | ConvertTo-Json -Compress`);
    if (!r.ok) throw new Error(r.error);
    const v = JSON.parse(r.data || '[]'); return Array.isArray(v) ? v : [v];
  },
  'POST /apps/launch': async (b) => { guardApp(b.name || b.path); await approve('/apps/launch', b.path || b.name);
    const r = await ps(`Start-Process -FilePath ${psJson(String(b.path || b.name))} ${b.args ? `-ArgumentList ${psJson(String(b.args))}` : ''}`);
    if (!r.ok) throw new Error(r.error); return { launched: b.path || b.name }; },
  'POST /apps/focus': async (b) => { guardApp(b.name);
    const r = await ps(`$ws=New-Object -ComObject WScript.Shell; $ws.AppActivate(${psJson(String(b.name))})`);
    if (!r.ok) throw new Error(r.error); return { focused: b.name }; },
  'POST /apps/close': async (b) => { guardApp(b.name);
    const r = await ps(`Get-Process -Name ${psJson(String(b.name))} -ErrorAction SilentlyContinue | ForEach-Object { $_.CloseMainWindow() }`);
    if (!r.ok) throw new Error(r.error); return { closed: b.name }; },
  'POST /apps/kill': async (b) => { if (b.confirm !== true) throw new Error('Kill requires "confirm": true');
    guardApp(b.name); await approve('/apps/kill', b.name);
    const r = await ps(`Stop-Process -Name ${psJson(String(b.name))} -Force`);
    if (!r.ok) throw new Error(r.error); return { killed: b.name }; },

  /* Screen — Mac: screen capture of the paired device */
  'POST /screen/screenshot': async () => ({ pngBase64: await opts.screenshot() }),

  /* UI automation basics */
  'POST /ui/windows': async () => routes['POST /apps/list']({}),
  'POST /ui/click': async (b) => { await approve('/ui/click', `${b.x},${b.y}`);
    const r = await ps(`Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Cursor]::Position = New-Object System.Drawing.Point(${+b.x},${+b.y}); Add-Type -MemberDefinition '[DllImport("user32.dll")] public static extern void mouse_event(int f,int x,int y,int d,int e);' -Name M -Namespace W; [W.M]::mouse_event(2,0,0,0,0); [W.M]::mouse_event(4,0,0,0,0)`);
    if (!r.ok) throw new Error(r.error); return { clicked: [b.x, b.y] }; },
  'POST /ui/type': async (b) => { await approve('/ui/type', String(b.text || '').slice(0, 100));
    const esc = String(b.text || '').replace(/([+^%~(){}[\]])/g, '{$1}');
    const r = await ps(`Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SendKeys]::SendWait(${psJson(esc)})`);
    if (!r.ok) throw new Error(r.error); return { typed: String(b.text || '').length }; },
  'POST /ui/key': async (b) => { await approve('/ui/key', b.keys);
    const r = await ps(`Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SendKeys]::SendWait(${psJson(String(b.keys || ''))})`);
    if (!r.ok) throw new Error(r.error); return { sent: b.keys }; }
};

function handle(req, res) {
  const peer = (req.socket.remoteAddress || '').replace('::ffff:', '');
  const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
  if (!isLoopback(peer) && !isTailscale(peer)) { req.socket.destroy(); return; }
  if (req.headers.origin || req.headers['sec-fetch-mode'] || req.headers['sec-fetch-site'])
    return send(403, { ok: false, error: 'Browser requests are refused' });
  const host = String(req.headers.host || '').split(':')[0];
  if (!['localhost', '127.0.0.1', os.hostname().toLowerCase(), ...tailscaleAddresses()].includes(host.toLowerCase()))
    return send(403, { ok: false, error: 'Bad Host header' });
  const route = `${req.method} ${(req.url || '/').split('?')[0].replace(/\/+$/, '') || '/health'}`;
  const isHealth = route === 'GET /health';
  if (!isHealth) {
    const fails = (authFailures.get(peer) || []).filter(t => Date.now() - t < 60000);
    if (fails.length >= 10) return send(429, { ok: false, error: 'Too many auth failures' });
    if (!authOk(req)) {
      fails.push(Date.now()); authFailures.set(peer, fails);
      audit({ peer, route, status: 401, reason: req.headers.authorization ? 'token_mismatch' : 'no_token' });
      return send(401, { ok: false, error: 'Unauthorized' });
    }
    if (opts.getSettings().bridgePaused) return send(423, { ok: false, error: 'Bridge paused' });
  }
  const fn = routes[route];
  if (!fn) return send(404, { ok: false, error: `unknown endpoint: ${route}` });
  let body = '', size = 0;
  req.on('data', d => { size += d.length; if (size > 64 * 1024 * 1024) req.destroy(); else body += d; });
  req.on('end', async () => {
    let parsed = {};
    try { parsed = body ? JSON.parse(body) : {}; } catch { return send(400, { ok: false, error: 'Invalid JSON' }); }
    try {
      const data = await fn(parsed);
      audit({ peer, route, status: 200, summary: JSON.stringify(parsed).slice(0, 200) });
      send(200, { ok: true, data });
    } catch (e) {
      audit({ peer, route, status: 400, error: String(e.message || e).slice(0, 300) });
      send(400, { ok: false, error: String(e.message || e) });
    }
  });
}

function syncServers() {
  const wanted = new Set(['127.0.0.1', ...tailscaleAddresses()]);
  for (const [addr, srv] of servers) if (!wanted.has(addr)) { srv.close(); servers.delete(addr); }
  for (const addr of wanted) if (!servers.has(addr)) {
    const srv = http.createServer(handle);
    srv.on('error', () => {});
    srv.listen(PORT, addr);
    servers.set(addr, srv);
  }
}

module.exports = {
  start(o) {
    opts = o; loadToken(); syncServers();
    clearInterval(rescanTimer); rescanTimer = setInterval(syncServers, 30000);
  },
  stop() { clearInterval(rescanTimer); for (const srv of servers.values()) srv.close(); servers.clear(); },
  status() {
    return { running: servers.size > 0, port: PORT, addresses: [...servers.keys()],
             tailscale: tailscaleAddresses(), tokenFile: tokenPath(), fingerprint: fingerprint() };
  },
  rotateToken() { token = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(tokenPath(), token, { mode: 0o600 }); return fingerprint(); }
};
