import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { Store, WEB_DIST, DATA_DIR } from './core.js';
import { createApi, send } from './api.js';
import { addClient, removeClient } from './push.js';

const PORT = Number(process.env.PORT || process.env.AEGIS_PORT || 8787);
const HOST = process.env.HOST || '0.0.0.0';
// 飞牛桌面网关把 /app/<应用名>/ 原样转发到 Unix socket（不剥前缀），这里剥掉。
// 用动态前缀而非硬编码应用名，兼容应用重命名 / 多实例挂载。
const GATEWAY_SOCK = process.env.AEGIS_GATEWAY_SOCK || '';

function gatewayBaseOf(pathname) {
  const m = /^\/app\/[^/]+/.exec(pathname);
  return m ? m[0] : '';
}

function stripGatewayPrefix(pathname) {
  const base = gatewayBaseOf(pathname);
  if (!base) return pathname;
  return pathname.slice(base.length) || '/';
}

const store = new Store().load();
const api = createApi(store);

// 兜底守护：未捕获异常安全落盘后退出（部署层 cmd/main 的看门狗会自动拉起）；
// 未处理的 Promise 拒绝只记录不退出，避免偶发异步错误导致服务反复重启。
process.on('uncaughtException', (err) => {
  console.error('[lpn] 未捕获异常，落盘后退出', err);
  try { store.save(); } catch { /* 落盘失败也要退出 */ }
  process.exit(1);
});
process.on('unhandledRejection', (err) => {
  console.error('[lpn] 未处理的 Promise 拒绝', err);
});

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.webp': 'image/webp', '.ico': 'image/x-icon',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8', '.map': 'application/json; charset=utf-8'
};

const FALLBACK_PAGE = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>龙密记</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0f1117;color:#e7e9f0;font:15px/1.7 system-ui,-apple-system,"Segoe UI",sans-serif}main{max-width:560px;padding:40px;background:#191c26;border:1px solid #2b3040;border-radius:20px}h1{margin:0 0 8px;font-size:24px}p{color:#9aa1b5}code{background:#232838;padding:2px 8px;border-radius:6px;color:#a5b4fc}</style></head>
<body><main><h1>龙密记服务已启动</h1><p>后端 API 运行正常（<code>GET /api/health</code>）。前端静态资源尚未构建。</p><p>开发环境执行 <code>npm run dev</code> 后访问 5173 端口；生产环境执行 <code>npm run build</code> 后再启动服务。</p></main></body></html>`;

function serveStatic(req, res, pathname, base = '') {
  if (req.method !== 'GET' && req.method !== 'HEAD') { send(res, req, 405, { error: '方法不允许' }); return; }
  if (!fs.existsSync(WEB_DIST)) {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...api.corsHeaders(req) });
    res.end(FALLBACK_PAGE);
    return;
  }
  let rel;
  try { rel = decodeURIComponent(pathname); } catch { rel = '/'; }
  if (rel.includes('\0')) rel = '/';
  let filePath = path.join(WEB_DIST, rel);
  if (!filePath.startsWith(WEB_DIST)) filePath = path.join(WEB_DIST, 'index.html');
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    const direct = path.join(WEB_DIST, rel.replace(/^\/+/, ''), 'index.html');
    filePath = fs.existsSync(direct) ? direct : path.join(WEB_DIST, 'index.html');
  }
  if (!fs.existsSync(filePath)) { send(res, req, 404, { error: '资源不存在' }); return; }
  const ext = path.extname(filePath).toLowerCase();
  const headers = {
    'content-type': MIME[ext] || 'application/octet-stream',
    ...api.corsHeaders(req)
  };
  if (filePath.endsWith('index.html') || filePath.endsWith('sw.js')) headers['cache-control'] = 'no-store';
  else if (filePath.includes(`${path.sep}assets${path.sep}`)) headers['cache-control'] = 'public, max-age=31536000, immutable';
  else headers['cache-control'] = 'public, max-age=3600';
  // index.html 注入运行时网关 base：飞牛 micro_app 的 WebView 里 location.pathname
  // 不一定保留 /app/<应用名>/ 段，前端无法可靠推断 API 前缀，必须由服务端告知
  if (ext === '.html') {
    let html = fs.readFileSync(filePath, 'utf8');
    if (base) html = html.replace('</head>', `<script>window.__LPN_BASE__=${JSON.stringify(base)};</script></head>`);
    headers['content-length'] = Buffer.byteLength(html);
    res.writeHead(200, headers);
    if (req.method === 'HEAD') { res.end(); return; }
    res.end(html);
    return;
  }
  headers['content-length'] = fs.statSync(filePath).size;
  res.writeHead(200, headers);
  if (req.method === 'HEAD') { res.end(); return; }
  fs.createReadStream(filePath).pipe(res);
}

// 实时通知流：鉴权后把连接登记为 userId 的订阅者，持续推送 SSE 事件；
// 通知产生时（notify / alertAdmins）服务端会主动 write，无需前端轮询。
// 鉴权优先用一次性票据（POST /api/stream/ticket 换取，30 秒有效、用后即焚），
// 避免会话令牌进入反向代理/网关访问日志；兼容旧客户端的 token 参数。
function handleStream(req, res, url) {
  const ticket = (url.searchParams.get('ticket') || '').toString().slice(0, 128);
  let userId = ticket ? api.consumeStreamTicket(ticket) : null;
  if (!userId) {
    const token = (url.searchParams.get('token') || '').toString().slice(0, 200);
    const session = store.session(token);
    userId = session ? session.userId : null;
  }
  if (!userId) { send(res, req, 401, { error: '未授权' }); return; }
  const user = store.user(userId);
  if (!user || user.status !== 'active') { send(res, req, 403, { error: '账号不可用' }); return; }
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    'connection': 'keep-alive',
    'x-accel-buffering': 'no',
    ...api.corsHeaders(req)
  });
  res.write('retry: 3000\n\n');
  res.write(`: connected ${user.username}\n\n`);
  addClient(user.id, res);
  // 用户（重新）连上 SSE 时，补推其离线期间到期却未送达的备忘提醒
  try { api.flushReminders(user.id); } catch { /* noop */ }
  // WebView / 网关可能缓冲无活动连接，定时心跳保活
  const ping = setInterval(() => { try { res.write(': ping\n\n'); } catch { /* 连接已断 */ } }, 25000);
  req.on('close', () => { clearInterval(ping); removeClient(user.id, res); });
}

const handler = async (req, res) => {
  let url;
  try { url = new URL(req.url, `http://${req.headers.host || 'localhost'}`); }
  catch { send(res, req, 400, { error: '非法请求地址' }); return; }
  const gatewayBase = gatewayBaseOf(url.pathname);
  const pathname = stripGatewayPrefix(url.pathname);
  // 实时通知流（SSE）：在 api.handle 之前拦截，直接持有原始 res 做长连接。
  if (pathname === '/api/stream') { handleStream(req, res, url); return; }
  if (pathname !== url.pathname) {
    try { url = new URL(pathname + url.search, url); }
    catch { send(res, req, 400, { error: '非法请求地址' }); return; }
  }
  try {
    const handled = await api.handle(req, res, url);
    if (!handled) serveStatic(req, res, url.pathname, gatewayBase);
  } catch (err) {
    console.error('[server]', err);
    if (!res.headersSent) send(res, req, 500, { error: '服务器内部错误' });
    else res.end();
  }
};

const attachCommon = (srv) => {
  srv.on('clientError', (err, socket) => {
    if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
  });
};

const tcpServer = http.createServer(handler);
attachCommon(tcpServer);
tcpServer.on('error', (err) => console.error('[lpn] TCP 监听失败', err.message));

function autoBackupLoop() {
  const check = () => {
    const s = store.data.settings;
    if (!s.backupEnabled) return;
    const d = new Date();
    // 判重键与到点判断必须统一到同一时区。backupTime（如 03:00）是用户设置的本地时间，
    // nowMin 也用 getHours()（本地小时），因此 today 必须用本地年月日。
    // 旧实现用 toISOString() 的 UTC 日期：东八区下 UTC 日切发生在北京 08:00，
    // 会导致每天 08:00 误触发一次，而 03:00 反被判重跳过。
    const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    if (s.lastAutoBackupDate === today) return;
    const [h, m] = String(s.backupTime || '03:00').split(':').map(Number);
    const nowMin = d.getHours() * 60 + d.getMinutes();
    const targetMin = (h || 0) * 60 + (m || 0);
    // 到达计划时刻或之后即补备一次，并用持久化的本地日期防止重启重复/漏备
    if (nowMin >= targetMin) {
      try {
        store.createBackup('auto');
        s.lastAutoBackupDate = today;
        store.save();
        console.log('[lpn] 自动备份完成', today, s.backupTime);
      } catch (e) { console.error('[lpn] 自动备份失败', e.message); }
    }
  };
  setInterval(check, 60_000).unref();
}
autoBackupLoop();

// 统一网关模式下 TCP 与 Unix socket 必须各用一个 http.Server 实例：
// 同一个 server 重复 listen() 会同步抛 ERR_SERVER_ALREADY_LISTEN，进程直接崩溃，
// 飞牛侧表现为「本地应用启动失败」。
let gatewayServer = null;
if (GATEWAY_SOCK) {
  try { fs.unlinkSync(GATEWAY_SOCK); } catch { /* 文件不存在 */ }
  gatewayServer = http.createServer(handler);
  attachCommon(gatewayServer);
  // 套接字目录不可写等错误不应拖垮 TCP 服务
  gatewayServer.on('error', (err) => console.error('[lpn] 网关套接字监听失败', err.message));
  gatewayServer.listen(GATEWAY_SOCK, () => {
    try { fs.chmodSync(GATEWAY_SOCK, 0o666); } catch { /* noop */ }
    console.log(`[lpn] 网关套接字  ${GATEWAY_SOCK}`);
  });
}

tcpServer.listen(PORT, HOST, () => {
  console.log(`[lpn] 龙密记 ${store.data.settings.version}`);
  console.log(`[lpn] 服务地址  http://localhost:${PORT}`);
  console.log(`[lpn] 数据目录  ${DATA_DIR}`);
  console.log(`[lpn] 静态资源  ${WEB_DIST}`);
});

const shutdown = () => {
  try { store.save(); } catch { /* noop */ }
  if (GATEWAY_SOCK) { try { fs.unlinkSync(GATEWAY_SOCK); } catch { /* noop */ } }
  try { tcpServer.close(); } catch { /* noop */ }
  if (gatewayServer) { try { gatewayServer.close(); } catch { /* noop */ } }
  setTimeout(() => process.exit(0), 200).unref();
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
