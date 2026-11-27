import type { SharePermission } from '../types';

type Level = SharePermission | string | undefined;

export function isOwner(level: Level): boolean {
  return level === 'owner';
}

export function canWrite(level: Level): boolean {
  return level === 'owner' || level === 'edit';
}

export function canManageShare(level: Level): boolean {
  return level === 'owner';
}

// 共享账簿中，协作者只能删除自己记的账；他人创建的账目由账簿所有者删除
export function canDeleteRecord(
  item: { creatorId?: string },
  meId?: string,
  level?: Level
): boolean {
  return canWrite(level) && (isOwner(level) || !item.creatorId || item.creatorId === meId);
}
