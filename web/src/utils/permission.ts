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

// 共享账簿中，协作者只能操作自己记的账；他人创建的账目由账簿所有者操作。
// 编辑与删除遵循完全相同的规则，避免出现「能改不能删」的权限割裂。
export function canWriteRecord(
  item: { creatorId?: string },
  meId?: string,
  level?: Level
): boolean {
  return canWrite(level) && (isOwner(level) || !item.creatorId || item.creatorId === meId);
}
export const canDeleteRecord = canWriteRecord;
export const canEditRecord = canWriteRecord;
