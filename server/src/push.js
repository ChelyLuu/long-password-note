// SSE 实时推送：在现有 node:http 上实现，无需第三方依赖。
// 所有社交 / 共享 / 安全类通知都经此即时下发到接收者已连接的客户端，
// 让「好友申请、分享变更、协作记录」等能实时到达，不再依赖前端 45 秒轮询。
const clients = new Map(); // userId -> Set<http.ServerResponse>

export function addClient(userId, res) {
  if (!clients.has(userId)) clients.set(userId, new Set());
  clients.get(userId).add(res);
}

export function removeClient(userId, res) {
  const set = clients.get(userId);
  if (!set) return;
  set.delete(res);
  if (set.size === 0) clients.delete(userId);
}

// 向单个用户的所有在线连接推送一条 SSE 事件
export function publish(userId, event, data) {
  const set = clients.get(userId);
  if (!set || set.size === 0) return;
  const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of [...set]) {
    try { res.write(frame); }
    catch { removeClient(userId, res); }
  }
}

export function publishMany(userIds, event, data) {
  for (const id of userIds) if (id) publish(id, event, data);
}

// 用户当前是否有活跃的 SSE 连接（用于判断提醒是否已「送达」）
export function isOnline(userId) {
  return clients.has(userId);
}
