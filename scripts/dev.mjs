import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const isWin = process.platform === 'win32';
const npm = isWin ? 'npm.cmd' : 'npm';

const children = [];
function run(label, cmd, args, color, opts = {}) {
  const c = spawn(cmd, args, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], shell: isWin, ...opts });
  const prefix = `\x1b[${color}m[${label}]\x1b[0m `;
  for (const stream of [c.stdout, c.stderr]) {
    stream.setEncoding('utf8');
    stream.on('data', (chunk) => {
      for (const line of chunk.split(/\r?\n/)) if (line.trim()) process.stdout.write(prefix + line + '\n');
    });
  }
  c.on('exit', (code) => {
    if (code && code !== 0) console.error(`${label} 已退出，代码 ${code}`);
  });
  children.push(c);
  return c;
}

// 直接以 node 可执行文件启动（不经过 shell），避免路径含空格时被 cmd 截断
run('api ', process.execPath, ['server/src/index.js'], '36', { shell: false });
run('web ', npm, ['run', 'dev', '-w', 'web'], '35');

const shutdown = () => {
  for (const c of children) { try { c.kill(); } catch { /* noop */ } }
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
