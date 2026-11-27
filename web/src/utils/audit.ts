import { t } from '../locales';

/** 审计数据里 action 是代码，界面统一展示为具体操作；未知代码按资源给出可读兜底 */
export function actionLabel(action: string): string {
  const exactKey = `au.act.${action}`;
  const exact = t(exactKey);
  if (exact !== exactKey) return exact;
  const [prefix, verb] = String(action || '').split('.');
  const objKey = `au.obj.${prefix}`;
  const obj = t(objKey);
  const objText = obj === objKey ? t('au.obj.system') : obj;
  if (verb === 'error' || verb === 'failed') return t('au.actFailed', { obj: objText });
  return t('au.actOther', { obj: objText });
}

/** 审计详情里的 "METHOD /api/... {json}" 属于接口调用记录，界面改用资源名，避免展示代码 */
export function auditDetailText(item: { detail?: string | null; resource?: string | null }): string {
  const raw = String(item.detail || '').trim();
  if (!raw) return String(item.resource || '');
  if (/\b(?:GET|POST|PUT|PATCH|DELETE)\s+\//.test(raw)) return String(item.resource || '');
  return raw;
}
