import type { NotificationItem } from '../types';
import { formatDate } from './format';

export function notificationIcon(n: NotificationItem): string {
  if (n.type === 'book.deleting') return 'trash';
  if (n.type === 'book.deleteCanceled') return 'check';
  if (n.type === 'note.reminder') return 'clock';
  if (n.type.startsWith('friend.')) return 'users';
  if (n.type.startsWith('share.')) return 'share';
  if (n.type === 'record.deleted') return 'trash';
  if (n.resourceType === 'note') return 'note';
  return 'wallet';
}

export function notificationTone(n: NotificationItem): string {
  if (n.type === 'book.deleting') return 'warning';
  if (n.type === 'book.deleteCanceled') return 'accent';
  if (n.type === 'note.reminder') return 'accent';
  if (/revoked|deleted|declined|removed|withdrawn|resourceDeleted/.test(n.type)) return 'warning';
  if (n.type.startsWith('friend.')) return 'accent';
  return 'info';
}

// 服务端只存结构化事件，展示文案按当前语言渲染
export function notificationText(
  n: NotificationItem,
  t: (key: string, vars?: Record<string, any>) => string
): string {
  const perm = (v?: string) => (v === 'edit' ? t('share.edit') : t('share.read'));
  const p = n.payload || {};
  return t(`nt.type.${n.type}`, {
    actor: n.actorName || t('nt.someone'),
    resource: n.resourceName || t('nt.deletedResource'),
    title: n.resourceName || '',
    preview: p.preview ? ` · ${p.preview}` : '',
    count: Number(p.count) || n.count || 1,
    permission: perm(p.to || p.permission),
    from: p.from ? perm(p.from) : t('share.read'),
    to: p.to ? perm(p.to) : t('share.read'),
    downgraded: Number(p.downgraded) || 0,
    deleteAt: p.deleteAt ? formatDate(p.deleteAt, true) : ''
  });
}
