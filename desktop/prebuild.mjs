// 在 Tauri beforeBuildCommand 中执行：从当前工作目录向上查找仓库根（含 web/package.json），
// 并在根目录运行 `npm run build` 构建前端。这样无论 Tauri 以 src-tauri 还是 desktop 为 cwd，路径都正确。
import { execSync } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';

let dir = process.cwd();
while (!fs.existsSync(path.join(dir, 'web', 'package.json')) && dir !== path.parse(dir).root) {
  dir = path.dirname(dir);
}
execSync('npm run build', { cwd: dir, stdio: 'inherit' });
