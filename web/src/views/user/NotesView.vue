<script setup lang="ts">
import { ref, reactive, computed, watch, onMounted } from 'vue';
import Icon from '../../components/Icon.vue';
import Modal from '../../components/Modal.vue';
import EmptyState from '../../components/EmptyState.vue';
import TagInput from '../../components/TagInput.vue';
import NoteEditor from '../../components/NoteEditor.vue';
import ShareDialog from '../../components/ShareDialog.vue';
import { api } from '../../api';
import { ACCENTS, confirm, toast, consumeQuickCreate, pendingCreate } from '../../state';
import { t } from '../../locales';
import { formatDate, relativeTime } from '../../utils/format';
import type { NoteItem, NoteType } from '../../types';
import { NOTE_TYPES, NOTE_TYPE_REGISTRY } from '../../noteTypes';
import { buildEpub, type EpubChapter } from '../../utils/epub';
import TurndownService from 'turndown';
import { sanitizeRich } from '../../utils/sanitize';
import { encryptText, decryptText } from '../../utils/crypto';
import { osNotifySupported, osNotifyGranted, osRequestNotify, syncNativeReminders, scheduleNativeReminder } from '../../push';

const typeIcon = (t: NoteType) => NOTE_TYPE_REGISTRY[t].icon;
// 卡片/搜索用的纯文本：富文本剥离 HTML 标签，其余类型去 Markdown 符号
function plainBody(n: NoteItem): string {
  let s = n.body || '';
  if (n.noteType === 'rich') s = s.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ');
  else s = s.replace(/[#*`>\[\]]/g, '');
  return s.replace(/\s+/g, ' ').trim().slice(0, 260) || '—';
}
const turndown = new TurndownService({ headingStyle: 'atx', codeBlockStyle: 'fenced' });
function htmlToMarkdown(html: string): string { return turndown.turndown(sanitizeRich(html)); }
const items = ref<NoteItem[]>([]);
const loading = ref(true);
const query = ref('');
const tag = ref('');
const typeFilter = ref<NoteType | ''>('');
const onlyPinned = ref(false);
const onlyShared = ref(false);
const onlyReminders = ref(false);
const onlyArchived = ref(false);
const moodFilter = ref('');
const weatherFilter = ref('');
const modal = ref(false);
const editing = ref<NoteItem | null>(null);
const readOnly = ref(false);
const saving = ref(false);
const shareModal = ref(false);
const shareTarget = ref<NoteItem | null>(null);
const colors = ACCENTS.map((a) => a.value);
// 通知能力按运行环境判定：鸿蒙走宿主 notificationManager，桌面端由系统托盘通知，
// 浏览器才依赖 Notification.permission —— 直接判断 window.Notification 在 ArkWeb 里是假阳性。
const notifySupported = osNotifySupported();
const notifyGranted = ref(osNotifyGranted());

const emptyForm = () => ({
  title: '', body: '', color: '#6366f1', pinned: false, tags: [] as string[],
  noteType: 'sticky' as NoteType, reminderAt: null as string | null, reminderDone: false, meta: {} as Record<string, any>
});
const form = reactive(emptyForm());
const allTags = computed(() => [...new Set(items.value.flatMap((n) => n.tags || []))]);
const diaryMoods = computed(() => {
  const map = new Map<string, number>();
  for (const n of items.value) { if (n.noteType === 'diary' && n.meta?.mood) map.set(n.meta.mood, (map.get(n.meta.mood) || 0) + 1); }
  return [...map.entries()].map(([emoji, count]) => ({ emoji, count })).sort((a, b) => b.count - a.count);
});
const diaryWeathers = computed(() => {
  const map = new Map<string, number>();
  for (const n of items.value) { if (n.noteType === 'diary' && n.meta?.weather) map.set(n.meta.weather, (map.get(n.meta.weather) || 0) + 1); }
  return [...map.entries()].map(([emoji, count]) => ({ emoji, count })).sort((a, b) => b.count - a.count);
});
const reminderPending = computed(() => items.value.filter((n) => n.noteType === 'memo' && n.reminderAt && !n.reminderDone).length);
// 仅展示「已存在笔记」实际用到的类型与快捷筛选，避免未使用的类型占位
const presentTypes = computed(() => {
  const used = new Set(items.value.map((n) => n.noteType));
  return NOTE_TYPES.filter((ty) => used.has(ty));
});
const hasPinned = computed(() => items.value.some((n) => n.pinned));
const hasShared = computed(() => items.value.some((n) => n.shared));
const hasArchived = computed(() => items.value.some((n) => n.meta?.archived));
const filtered = computed(() => {
  const q = query.value.trim().toLowerCase();
  return items.value.filter((n) => (!q || (n.title + ' ' + plainBody(n) + ' ' + (n.tags || []).join(' ')).toLowerCase().includes(q))
    && (!tag.value || (n.tags || []).includes(tag.value))
    && (!typeFilter.value || n.noteType === typeFilter.value)
    && (!onlyPinned.value || n.pinned)
    && (!onlyShared.value || n.shared)
    && (!onlyReminders.value || (n.noteType === 'memo' && n.reminderAt && !n.reminderDone))
    && (!moodFilter.value || (n.noteType === 'diary' && n.meta?.mood === moodFilter.value))
    && (!weatherFilter.value || (n.noteType === 'diary' && n.meta?.weather === weatherFilter.value))
    && (onlyArchived.value ? !!n.meta?.archived : !n.meta?.archived));
});
const isFiltered = computed(() => !!(query.value || tag.value || typeFilter.value || onlyPinned.value || onlyShared.value || onlyReminders.value || onlyArchived.value || moodFilter.value || weatherFilter.value));
function clearFilters() {
  query.value = ''; tag.value = ''; typeFilter.value = '';
  onlyPinned.value = false; onlyShared.value = false; onlyReminders.value = false; onlyArchived.value = false;
  moodFilter.value = ''; weatherFilter.value = '';
}
const reminderLabel = (n: NoteItem) => {
  if (!n.reminderAt) return '';
  const due = new Date(n.reminderAt).getTime() < Date.now();
  return `${due && !n.reminderDone ? t('notes.reminder.overdue') : t('notes.reminder.pending')} · ${formatDate(n.reminderAt, true)}`;
};

// 日记写作记录：近 120 天热力图 + 心情统计
const diaryStats = computed(() => {
  const map = new Map<string, number>();
  const moods: Record<string, number> = {};
  for (const n of items.value) {
    if (n.noteType !== 'diary') continue;
    const d = (n.createdAt || n.updatedAt || '').slice(0, 10);
    if (d) map.set(d, (map.get(d) || 0) + 1);
    const mo = n.meta?.mood; if (mo) moods[mo] = (moods[mo] || 0) + 1;
  }
  const cells: { date: string; count: number }[] = [];
  const today = new Date();
  for (let i = 119; i >= 0; i--) {
    const dt = new Date(today); dt.setDate(today.getDate() - i);
    const key = dt.toISOString().slice(0, 10);
    cells.push({ date: key, count: map.get(key) || 0 });
  }
  const max = Math.max(1, ...cells.map((c) => c.count));
  const moodArr = Object.entries(moods).map(([emoji, count]) => ({ emoji, count })).sort((a, b) => b.count - a.count);
  return { cells, max, moods: moodArr, total: items.value.filter((n) => n.noteType === 'diary').length };
});
// 日历式热力图：近 18 周，按周一至周日排列
const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日'];
const diaryCalendar = computed(() => {
  const map = new Map<string, number>();
  for (const n of items.value) {
    if (n.noteType !== 'diary') continue;
    const d = (n.createdAt || n.updatedAt || '').slice(0, 10);
    if (d) map.set(d, (map.get(d) || 0) + 1);
  }
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const todayKey = today.toISOString().slice(0, 10);
  const start = new Date(today); start.setDate(today.getDate() - (18 * 7 - 1));
  start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
  const end = new Date(today); end.setDate(end.getDate() + (6 - ((end.getDay() + 6) % 7)));
  const days: { date: string; count: number }[] = [];
  for (const d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
    const key = d.toISOString().slice(0, 10);
    days.push({ date: key, count: map.get(key) || 0 });
  }
  const columns = Math.ceil(days.length / 7);
  const months: { col: number; label: string }[] = [];
  let lastCol = -99;
  for (let c = 0; c < columns; c++) {
    const first = days[c * 7]; if (!first) continue;
    if (c - lastCol < 3) continue;
    const mo = new Date(first.date + 'T00:00:00').getMonth() + 1;
    months.push({ col: c, label: `${mo}月` });
    lastCol = c;
  }
  const max = Math.max(1, ...days.map((d) => d.count));
  return { days, columns, months, max, todayKey };
});
function calColor(count: number) {
  if (!count) return 'var(--surface-3)';
  return `rgb(var(--accent-rgb) / ${0.2 + 0.8 * Math.min(1, count / diaryCalendar.value.max)})`;
}

// 心情趋势：近 30 天每日平均心情分（5 级）
const MOOD_SCORE: Record<string, number> = { '😀': 5, '🙂': 4, '😐': 3, '😟': 2, '😢': 1, '😡': 1, '😴': 2, '🤔': 3 };
const TREND_W = 300, TREND_H = 76, TREND_P = 8;
const moodTrend = computed(() => {
  const byDay = new Map<string, { sum: number; count: number }>();
  for (const n of items.value) {
    if (n.noteType !== 'diary') continue;
    const sc = n.meta?.mood ? MOOD_SCORE[n.meta.mood] : undefined;
    if (sc == null) continue;
    const d = (n.createdAt || n.updatedAt || '').slice(0, 10);
    if (!d) continue;
    const cur = byDay.get(d) || { sum: 0, count: 0 };
    cur.sum += sc; cur.count++; byDay.set(d, cur);
  }
  const pts: { date: string; score: number | null }[] = [];
  const today = new Date(); today.setHours(0, 0, 0, 0);
  for (let i = 29; i >= 0; i--) {
    const dt = new Date(today); dt.setDate(today.getDate() - i);
    const key = dt.toISOString().slice(0, 10);
    const a = byDay.get(key);
    pts.push({ date: key, score: a ? a.sum / a.count : null });
  }
  return pts;
});
const trendDots = computed(() => {
  const pts = moodTrend.value; const n = pts.length;
  const arr: { x: number; y: number; score: number; date: string }[] = [];
  pts.forEach((p, i) => {
    if (p.score == null) return;
    const x = n > 1 ? (i / (n - 1)) * TREND_W : 0;
    const y = TREND_H - TREND_P - ((p.score - 1) / 4) * (TREND_H - 2 * TREND_P);
    arr.push({ x, y, score: p.score, date: p.date });
  });
  return arr;
});
const trendPath = computed(() => {
  const pts = moodTrend.value; const n = pts.length;
  let d = ''; let started = false; const segs: string[] = [];
  pts.forEach((p, i) => {
    if (p.score == null) { if (started) segs.push(d); started = false; d = ''; return; }
    const x = n > 1 ? (i / (n - 1)) * TREND_W : 0;
    const y = TREND_H - TREND_P - ((p.score - 1) / 4) * (TREND_H - 2 * TREND_P);
    if (!started) { d = `M${x.toFixed(1)},${y.toFixed(1)}`; started = true; }
    else d += `L${x.toFixed(1)},${y.toFixed(1)}`;
  });
  if (started) segs.push(d);
  return segs.join(' ');
});
const trendGrid = computed(() => [1, 2, 3, 4, 5].map((g) => TREND_H - TREND_P - ((g - 1) / 4) * (TREND_H - 2 * TREND_P)));
function openLink(title: string) {
  const n = items.value.find((x) => x.title === title);
  if (n) openPreview(n);
  else toast(t('notes.linkMissing'), 'error');
}
const showExport = ref(false);
function noteMarkdown(n: NoteItem) {
  const meta = n.meta || {};
  const head = [`# ${n.title}`, '', `> ${t('notes.type')}：${t('notes.type.' + n.noteType)}` + (n.tags?.length ? ` · ${t('c.tags')}：${n.tags.join(', ')}` : '')];
  if (n.noteType === 'diary') {
    if (meta.mood) head.push(`> ${t('notes.diary.mood')}：${meta.mood}`);
    if (meta.weather) head.push(`> ${t('notes.diary.weather')}：${meta.weather}`);
  }
  return [...head, '', (n.noteType === 'rich' ? htmlToMarkdown(n.body) : n.body), '', '---', `${t('notes.exportDone')}：${new Date().toLocaleString()}`].join('\n');
}
async function exportNote(n: NoteItem | null, kind: 'md' | 'txt' | 'pdf') {
  showExport.value = false;
  if (!n) return;
  let title = n.title, body = n.body;
  if (n.meta?.encrypted) {
    const pw = unlockedPw.value[n.id];
    if (!pw) { toast(t('notes.diary.encWrong'), 'error'); return; }
    try { const p = JSON.parse(await decryptText(pw, n.body)); title = p.title; body = p.body; }
    catch { toast(t('notes.diary.encWrong'), 'error'); return; }
  }
  const note = { ...n, title, body };
  if (kind === 'pdf') {
    const w = window.open('', '_blank');
    if (!w) return;
    w.document.write(`<pre style="font-family:system-ui;white-space:pre-wrap;padding:24px;line-height:1.6">${noteMarkdown(note).replace(/</g, '&lt;')}</pre>`);
    w.document.close(); w.focus(); setTimeout(() => w.print(), 300);
    return;
  }
  const txt = note.noteType === 'rich' ? htmlToMarkdown(note.body) : `${title}\n\n${body}`;
  const blob = new Blob([kind === 'md' ? noteMarkdown(note) : txt], { type: 'text/plain;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${title || 'note'}.${kind}`;
  a.click();
  URL.revokeObjectURL(a.href);
  toast(t('notes.exportDone'), 'info');
}

// 剧本对白提取
const showDialogue = ref(false);
const dialogueByRole = computed(() => {
  const map = new Map<string, string[]>();
  for (const l of (form.body || '').split('\n')) {
    const m = l.match(/^([^：:]{1,24})[：:](.*)$/);
    if (m && !/^【/.test(l)) {
      const role = m[1].trim();
      if (!map.has(role)) map.set(role, []);
      map.get(role)!.push(m[2].trim());
    }
  }
  return [...map.entries()].map(([role, lines]) => ({ role, lines }));
});
function escXml(s: string) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
function exportFdx(n: NoteItem | null) {
  if (!n) return;
  const paras: string[] = [];
  for (const raw of (n.body || '').split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    if (/^【.*】/.test(line)) paras.push(`<Paragraph Type="Scene Heading">${escXml(line)}</Paragraph>`);
    else if (/^[（(].*[）)]$/.test(line)) paras.push(`<Paragraph Type="Action">${escXml(line)}</Paragraph>`);
    else {
      const m = line.match(/^([^：:]{1,24})[：:](.*)$/);
      if (m) {
        paras.push(`<Paragraph Type="Character">${escXml(m[1].trim().toUpperCase())}</Paragraph>`);
        paras.push(`<Paragraph Type="Dialogue">${escXml(m[2].trim())}</Paragraph>`);
      } else paras.push(`<Paragraph Type="Action">${escXml(line)}</Paragraph>`);
    }
  }
  const xml = `<?xml version="1.0" encoding="UTF-8" standalone="no"?>\n<FinalDraft DocumentType="Script" Template="No" Version="1">\n<Content>\n${paras.join('\n')}\n</Content>\n</FinalDraft>`;
  const blob = new Blob([xml], { type: 'application/xml' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${n.title || 'script'}.fdx`;
  a.click();
  URL.revokeObjectURL(a.href);
  toast(t('notes.exportDone'), 'info');
}

// 小说：字数统计 / 每日进度 / 章节拆分 / EPUB 导出
function countWords(text: string): number {
  const cjk = (text.match(/[一-鿿぀-ヿ＀-￯]/g) || []).length;
  const latin = (text.replace(/[一-鿿぀-ヿ＀-￯]/g, ' ').match(/[A-Za-z0-9]+/g) || []).length;
  return cjk + latin;
}
function parseLog(s?: string): Record<string, number> {
  try { return s ? JSON.parse(s) : {}; } catch { return {}; }
}
function splitNovelChapters(md: string): EpubChapter[] {
  const lines = md.replace(/\r\n/g, '\n').split('\n');
  const chaps: EpubChapter[] = [];
  let cur: EpubChapter | null = null;
  for (const line of lines) {
    const m = /^#\s+(.*)$/.exec(line);
    if (m) { cur = { title: m[1].trim() || '未命名', lines: [] }; chaps.push(cur); }
    else { if (!cur) { cur = { title: '正文', lines: [] }; chaps.push(cur); } cur.lines.push(line); }
  }
  return chaps.length ? chaps : [{ title: '正文', lines: [] }];
}
function exportEpub(n: NoteItem | null) {
  if (!n) return;
  const blob = buildEpub({ title: n.title || '小说', author: '', chapters: splitNovelChapters(n.body) });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${(n.title || 'novel').replace(/[\\/:*?"<>|]/g, '')}.epub`;
  a.click();
  URL.revokeObjectURL(a.href);
  toast(t('notes.exportDone'), 'info');
}

// 会议纪要：行动项解析（负责人/截止）/ 联动提醒 / 纪要导出
interface ActionItem { content: string; owner: string; due: string }
function parseActionItems(text: string): ActionItem[] {
  const items: ActionItem[] = [];
  const re = /^\s*-\s*\[ \]\s*(.*)$/;
  for (const line of (text || '').split('\n')) {
    const m = re.exec(line);
    if (!m) continue;
    let content = m[1].trim();
    let owner = '';
    let due = '';
    const ow = content.match(/@([^\s@]+)/);
    if (ow) { owner = ow[1]; content = content.replace(ow[0], '').trim(); }
    const du = content.match(/(?:截止|due)[:：]\s*(\d{4}-\d{2}-\d{2})/i);
    if (du) { due = du[1]; content = content.replace(du[0], '').trim(); }
    items.push({ content, owner, due });
  }
  return items;
}
async function remindMeetingDue(n: NoteItem | null) {
  if (!n) return;
  const items = parseActionItems(n.body);
  const due = items.map((a) => a.due).filter(Boolean).sort()[0];
  if (!due) return;
  const iso = new Date(due + 'T18:00:00').toISOString();
  try {
    await api(`/api/notes/${n.id}`, { method: 'PUT', body: { ...n, reminderAt: iso, reminderDone: false } });
    n.reminderAt = iso;
    scheduleNativeReminder(n);
    toast(t('notes.reminder.set'), 'info');
  } catch (e: any) { toast(e.message, 'error'); }
}
async function exportMinutes(n: NoteItem | null) {
  if (!n) return;
  let body = n.body;
  if (n.meta?.encrypted) {
    const pw = unlockedPw.value[n.id];
    if (!pw) { toast(t('notes.diary.encWrong'), 'error'); return; }
    try { body = JSON.parse(await decryptText(pw, n.body)).body; } catch { toast(t('notes.diary.encWrong'), 'error'); return; }
  }
  const attendees = (n.meta?.attendees || '').split(/[,\n，、]/).map((s) => s.trim()).filter(Boolean);
  const items = parseActionItems(body);
  const lines: string[] = [];
  lines.push(`# ${t('notes.type.meeting')}：${n.title}`, '');
  if (attendees.length) { lines.push(`## ${t('notes.meeting.attendees')}`, ...attendees.map((a) => `- ${a}`), ''); }
  if (items.length) {
    lines.push(`## ${t('notes.meeting.actions')}`, '| ' + t('c.content') + ' | ' + t('notes.meeting.owner') + ' | ' + t('notes.meeting.due') + ' |', '| --- | --- | --- |',
      ...items.map((i) => `| ${i.content} | ${i.owner || '-'} | ${i.due || '-'} |`), '');
  }
  lines.push('## ' + t('notes.body'), '', n.body, '', '---', `${t('notes.exportDone')}：${new Date().toLocaleString()}`);
  const blob = new Blob([lines.join('\n')], { type: 'text/plain;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${(n.title || 'meeting').replace(/[\\/:*?"<>|]/g, '')}-纪要.md`;
  a.click();
  URL.revokeObjectURL(a.href);
  toast(t('notes.exportDone'), 'info');
}

// 日记：单篇客户端加密 + 按月归档
const byMonth = ref(false);
const unlockedPw = ref<Record<string, string>>({});
const encPassword = ref('');
const pwModal = ref(false);
const pwTarget = ref<NoteItem | null>(null);
const pwValue = ref('');
const pwError = ref('');

function onCardClick(n: NoteItem) {
  if (n.meta?.encrypted && !unlockedPw.value[n.id]) { openEncrypted(n); return; }
  openPreview(n);
}
function openEncrypted(n: NoteItem) {
  pwTarget.value = n; pwValue.value = ''; pwError.value = ''; pwModal.value = true;
}
async function submitPw() {
  const n = pwTarget.value;
  if (!n) return;
  try {
    const p = JSON.parse(await decryptText(pwValue.value, n.body));
    unlockedPw.value = { ...unlockedPw.value, [n.id]: pwValue.value };
    pwModal.value = false;
    openPreview(n);
    form.title = p.title; form.body = p.body; encPassword.value = pwValue.value;
  } catch { pwError.value = t('notes.diary.encWrong'); }
}
async function decryptCurrent() {
  if (!editing.value || !form.meta?.encrypted) return;
  form.meta = { ...form.meta, encrypted: false };
  encPassword.value = '';
  await save();
  toast(t('notes.diary.encRemoved'), 'info');
}

const monthGroups = computed(() => {
  const map = new Map<string, NoteItem[]>();
  for (const n of filtered.value) {
    if (n.noteType !== 'diary') continue;
    const key = (n.createdAt || n.updatedAt || '').slice(0, 7);
    if (!key) continue;
    if (!map.has(key)) map.set(key, []);
    map.get(key)!.push(n);
  }
  return [...map.entries()].map(([month, notes]) => ({ month, notes })).sort((a, b) => b.month.localeCompare(a.month));
});
async function archiveMonth(month: string) {
  const targets = monthGroups.value.find((g) => g.month === month)?.notes.filter((n) => !n.meta?.archived) || [];
  if (!targets.length) return;
  try {
    for (const n of targets) {
      await api(`/api/notes/${n.id}`, { method: 'PUT', body: { ...n, meta: { ...(n.meta || {}), archived: true } } });
    }
    toast(t('notes.archiveDone'), 'info');
    await load();
  } catch (e: any) { toast(e.message, 'error'); }
}

async function load() {
  loading.value = true;
  try { items.value = await api<NoteItem[]>('/api/notes'); syncNativeReminders(items.value); }
  catch (e: any) { toast(e.message, 'error'); }
  loading.value = false;
}
function openCreate() {
  editing.value = null; readOnly.value = false;
  Object.assign(form, emptyForm(), { noteType: typeFilter.value || 'sticky' });
  modal.value = true;
}
function openEdit(n: NoteItem) {
  editing.value = n;
  readOnly.value = n.permission === 'read';
  Object.assign(form, { ...n, tags: [...(n.tags || [])], meta: { ...(n.meta || {}) } });
  modal.value = true;
}
function openPreview(n: NoteItem) {
  editing.value = n;
  readOnly.value = true;
  Object.assign(form, { ...n, tags: [...(n.tags || [])], meta: { ...(n.meta || {}) } });
  modal.value = true;
}
// 预览自己的笔记时可直接切到编辑态；他人只读分享保持只读
function editFromPreview() {
  if (editing.value?.permission === 'read') return;
  readOnly.value = false;
}
function openShare(n: NoteItem) { shareTarget.value = n; shareModal.value = true; }
function setType(type: NoteType) {
  if (readOnly.value) return;
  form.noteType = type;
  if (type !== 'memo') { form.reminderAt = null; form.reminderDone = false; }
}
watch(() => form.noteType, (v) => { if (v !== 'memo') { form.reminderAt = null; form.reminderDone = false; } });
// 当某筛选对应的笔记已不存在时，重置该筛选，避免停留在空的筛选状态
watch(presentTypes, (list) => {
  if (typeFilter.value && !list.includes(typeFilter.value as NoteType)) typeFilter.value = '';
});
watch(hasPinned, (v) => { if (!v) onlyPinned.value = false; });
watch(hasShared, (v) => { if (!v) onlyShared.value = false; });
watch(reminderPending, (v) => { if (!v) onlyReminders.value = false; });
watch(hasArchived, (v) => { if (!v) onlyArchived.value = false; });

async function requestNotify() {
  if (!notifySupported) { toast(t('notes.reminder.unsupported'), 'error'); return; }
  try {
    const ok = await osRequestNotify();
    notifyGranted.value = ok;
    if (ok) toast(t('notes.reminder.enabled'), 'info');
    else toast(t('notes.reminder.denied'), 'error');
    // 鸿蒙的系统授权框是异步的：稍后再读一次真实开关状态，避免按钮一直停留在「未启用」
    setTimeout(() => { notifyGranted.value = osNotifyGranted(); }, 1500);
  } catch (e: any) {
    // 内嵌 WebView（Tauri/飞牛 iframe）等环境可能直接抛错，给出明确反馈而非静默
    notifyGranted.value = false;
    toast(t('notes.reminder.unsupported') + (e?.message ? `：${e.message}` : ''), 'error');
  }
}
async function save() {
  if (readOnly.value) return;
  if (!form.title.trim()) { toast(t('c.required'), 'error'); return; }
  saving.value = true;
  try {
    if (form.noteType === 'novel') {
      const wl = parseLog(form.meta.wordLog);
      wl[new Date().toISOString().slice(0, 10)] = countWords(form.body);
      const keys = Object.keys(wl).sort();
      while (keys.length > 8) { delete wl[keys.shift() as string]; }
      form.meta.wordLog = JSON.stringify(wl);
    }
    let title = form.title, body = form.body;
    if (form.meta?.encrypted && encPassword.value) {
      const ct = await encryptText(encPassword.value, JSON.stringify({ title: form.title, body: form.body }));
      title = '🔒 ' + t('notes.diary.locked');
      body = ct;
    }
    const payload = { ...form, title, body, tags: [...form.tags], meta: { ...form.meta } };
    if (editing.value) await api(`/api/notes/${editing.value.id}`, { method: 'PUT', body: payload });
    else await api('/api/notes', { method: 'POST', body: payload });
    if (form.noteType === 'memo' && form.reminderAt && notifySupported && !notifyGranted.value) requestNotify();
    modal.value = false; toast(editing.value ? t('c.updated') : t('c.created')); await load();
  } catch (e: any) { toast(e.message, 'error'); }
  saving.value = false;
}
async function remove(n: NoteItem) {
  if (n.shared) { toast(t('notes.noDeleteShared'), 'error'); return; }
  if (!await confirm(t('c.delete') + ' · ' + n.title, t('notes.deleteConfirm'), true, t('c.delete'))) return;
  try { await api(`/api/notes/${n.id}`, { method: 'DELETE' }); toast(t('c.deleted')); await load(); }
  catch (e: any) { toast(e.message, 'error'); }
}
async function togglePin(n: NoteItem) {
  if (n.permission === 'read') { toast(t('notes.readOnlyHint'), 'error'); return; }
  try { await api(`/api/notes/${n.id}`, { method: 'PUT', body: { ...n, pinned: !n.pinned } }); await load(); }
  catch (e: any) { toast(e.message, 'error'); }
}
async function toggleReminder(n: NoteItem) {
  if (n.permission === 'read') { toast(t('notes.readOnlyHint'), 'error'); return; }
  try { await api(`/api/notes/${n.id}`, { method: 'PUT', body: { ...n, reminderDone: !n.reminderDone } }); await load(); }
  catch (e: any) { toast(e.message, 'error'); }
}
async function toggleArchive(n: NoteItem) {
  if (n.permission === 'read') { toast(t('notes.readOnlyHint'), 'error'); return; }
  try {
    await api(`/api/notes/${n.id}`, { method: 'PUT', body: { ...n, meta: { ...(n.meta || {}), archived: !n.meta?.archived } } });
    await load();
  } catch (e: any) { toast(e.message, 'error'); }
}

/** 消费顶部栏登记的「快速新建笔记」意图（挂载时补做，已在本页时即时响应） */
function flushQuickCreate() { if (consumeQuickCreate('notes')) openCreate(); }
// 同页内的快速新建：路由不变、组件不会重建，靠监听待执行意图即时消费
watch(pendingCreate, (v) => { if (v === 'notes') flushQuickCreate(); });
onMounted(() => {
  load().then(() => {
    const id = localStorage.getItem('lpn.note');
    if (id) {
      localStorage.removeItem('lpn.note');
      const n = items.value.find((x) => x.id === id);
      if (n) openPreview(n);
    }
    flushQuickCreate();
  });
});
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div><h1>{{ t('notes.title') }}</h1><p>{{ t('notes.subtitle') }}</p></div>
      <div class="page-actions">
        <button v-if="notifySupported && !notifyGranted" class="btn" @click="requestNotify"><Icon name="bell" /> {{ t('notes.reminder.enable') }}</button>
        <button class="btn primary" @click="openCreate"><Icon name="plus" /> {{ t('notes.add') }}</button>
      </div>
    </div>

    <div class="notes-toolbar">
      <div class="notes-search-row">
        <div class="input-icon"><Icon name="search" /><input v-model="query" class="input" :placeholder="t('c.search')" /></div>
        <button class="btn sm" :title="t('c.refresh')" @click="load"><Icon name="refresh" /></button>
      </div>
      <div class="notes-filters-row">
        <button class="chip" :class="{ active: !isFiltered }" @click="clearFilters">{{ t('notes.all') }}</button>
        <button v-for="ty in presentTypes" :key="ty" class="chip" :class="{ active: typeFilter === ty }" @click="typeFilter = typeFilter === ty ? '' : ty">
          <Icon :name="typeIcon(ty)" :size="13" /> {{ t('notes.type.' + ty) }}
        </button>
        <button v-if="hasPinned" class="chip" :class="{ active: onlyPinned }" @click="onlyPinned = !onlyPinned"><Icon name="pin" :size="13" /> {{ t('notes.pinned') }}</button>
        <button v-if="hasShared" class="chip" :class="{ active: onlyShared }" @click="onlyShared = !onlyShared"><Icon name="share" :size="13" /> {{ t('share.incoming') }}</button>
        <button v-if="reminderPending" class="chip" :class="{ active: onlyReminders }" @click="onlyReminders = !onlyReminders">
          <Icon name="bell" :size="13" /> {{ t('notes.reminder.pending') }}<span v-if="reminderPending" class="chip-count">{{ reminderPending }}</span>
        </button>
        <button v-if="hasArchived" class="chip" :class="{ active: onlyArchived }" @click="onlyArchived = !onlyArchived"><Icon name="archiveRestore" :size="13" /> {{ t('notes.memo.showArchived') }}</button>
        <button v-if="diaryStats.total" class="chip" :class="{ active: byMonth }" @click="byMonth = !byMonth"><Icon name="calendar" :size="13" /> {{ t('notes.byMonth') }}</button>
        <button v-for="m in diaryMoods" :key="'m' + m.emoji" class="chip" :class="{ active: moodFilter === m.emoji }" @click="moodFilter = moodFilter === m.emoji ? '' : m.emoji">{{ m.emoji }}<span class="chip-count">{{ m.count }}</span></button>
        <button v-for="w in diaryWeathers" :key="'w' + w.emoji" class="chip" :class="{ active: weatherFilter === w.emoji }" @click="weatherFilter = weatherFilter === w.emoji ? '' : w.emoji">{{ w.emoji }}<span class="chip-count">{{ w.count }}</span></button>
        <button v-for="tg in allTags" :key="tg" class="chip" :class="{ active: tag === tg }" @click="tag = tg"># {{ tg }}</button>
      </div>
    </div>

    <div v-if="diaryStats.total" class="diary-stats card">
      <div class="ds-head"><Icon name="calendar" :size="14" /> {{ t('notes.diary.heatmap') }} · {{ diaryStats.total }}</div>
      <div class="cal-heat">
        <div class="cal-weekdays"><span v-for="(w, i) in WEEKDAYS" :key="i">{{ w }}</span></div>
        <div class="cal-main">
          <div class="cal-months" :style="{ gridTemplateColumns: `repeat(${diaryCalendar.columns}, 1fr)` }">
            <span v-for="m in diaryCalendar.months" :key="m.col" class="cal-month" :style="{ gridColumn: m.col + 1 }">{{ m.label }}</span>
          </div>
          <div class="cal-grid" :style="{ gridTemplateColumns: `repeat(${diaryCalendar.columns}, 1fr)` }">
            <span v-for="(c, i) in diaryCalendar.days" :key="i" class="hm-cell" :class="{ future: c.date > diaryCalendar.todayKey }" :style="{ background: calColor(c.count) }" :title="c.date + ' · ' + c.count" />
          </div>
        </div>
      </div>
      <div v-if="diaryStats.moods.length" class="ds-moods">
        <span v-for="(m, i) in diaryStats.moods" :key="i" class="mood-stat"><span class="emoji">{{ m.emoji }}</span> {{ m.count }}</span>
      </div>
      <div v-if="trendDots.length" class="mood-trend">
        <div class="ds-head"><Icon name="activity" :size="14" /> {{ t('notes.diary.trend') }}</div>
        <svg class="trend-svg" viewBox="0 0 300 76" preserveAspectRatio="none">
          <line v-for="(gy, i) in trendGrid" :key="i" x1="0" :x2="300" :y1="gy" :y2="gy" class="trend-grid" />
          <path :d="trendPath" class="trend-line" />
          <circle v-for="(p, i) in trendDots" :key="i" :cx="p.x" :cy="p.y" r="2.4" class="trend-dot"><title>{{ p.date }} · {{ p.score.toFixed(1) }}</title></circle>
        </svg>
      </div>
    </div>

    <div v-if="loading" class="note-grid"><div v-for="i in 6" :key="i" class="card" style="height:178px;padding:16px"><div class="skeleton" style="width:60%;height:16px" /><div class="skeleton mt-16" style="width:100%;height:64px" /></div></div>
    <EmptyState v-else-if="!filtered.length" icon="note" :title="isFiltered ? t('c.empty') : t('notes.empty')" :hint="isFiltered ? t('c.emptyHint') : t('notes.emptyHint')">
      <button class="btn primary" @click="openCreate"><Icon name="plus" /> {{ t('notes.add') }}</button>
    </EmptyState>

    <div v-else>
      <template v-if="byMonth">
        <div v-for="g in monthGroups" :key="g.month" class="month-group">
          <div class="mg-head"><Icon name="calendar" :size="14" /> {{ g.month }} <span class="mg-count">{{ g.notes.length }}</span>
            <button class="btn sm" @click="archiveMonth(g.month)"><Icon name="archiveRestore" :size="13" /> {{ t('notes.archiveMonth') }}</button>
          </div>
          <div class="note-grid">
            <div v-for="n in g.notes" :key="n.id" class="note-card" :class="{ archived: n.meta?.archived }" :style="{ '--note-color': n.color }" @click="onCardClick(n)">
              <Icon v-if="n.pinned" name="pin" class="pin" />
              <div class="nc-badges">
                <span class="tag accent"><Icon :name="typeIcon(n.noteType)" :size="11" /> {{ t('notes.type.' + n.noteType) }}</span>
                <span v-if="n.shared" class="tag" :class="n.permission === 'edit' ? 'accent' : ''">
                  {{ n.permission === 'edit' ? t('notes.canEdit') : t('notes.readOnly') }}
                </span>
                <span v-if="n.meta?.encrypted" class="tag"><Icon name="lock" :size="11" /> {{ t('notes.diary.encrypted') }}</span>
              </div>
              <h4 class="truncate">{{ n.title }}</h4>
              <div class="nc-body">{{ n.meta?.encrypted ? t('notes.diary.encrypted') : plainBody(n) }}</div>
              <div v-if="n.noteType === 'diary' && (n.meta?.mood || n.meta?.weather)" class="nc-meta">
                <span v-if="n.meta?.mood" class="tag">{{ n.meta.mood }}</span>
                <span v-if="n.meta?.weather" class="tag">{{ n.meta.weather }}</span>
              </div>
              <div v-if="n.noteType === 'memo' && n.reminderAt" class="nc-reminder" :class="{ overdue: !n.reminderDone && new Date(n.reminderAt).getTime() < Date.now() }">
                <Icon name="bell" :size="12" /> {{ reminderLabel(n) }} <b v-if="n.reminderDone">{{ t('notes.reminder.done') }}</b>
              </div>
              <div v-if="n.shared" class="nc-owner">{{ t('notes.from', { name: n.ownerName }) }}</div>
              <div class="nc-foot">
                <span v-for="tg in (n.tags || []).slice(0, 2)" :key="tg" class="tag"># {{ tg }}</span>
                <span class="spacer" />{{ relativeTime(n.updatedAt) }}
                <button v-if="n.noteType === 'memo' && n.reminderAt && n.permission !== 'read'" class="icon-btn sm" :title="n.reminderDone ? t('notes.reminder.reopen') : t('notes.reminder.markDone')" @click.stop="toggleReminder(n)"><Icon name="check" :size="14" /></button>
                <button v-if="n.permission !== 'read'" class="icon-btn sm" :title="n.meta?.archived ? t('notes.memo.unarchive') : t('notes.memo.archive')" @click.stop="toggleArchive(n)"><Icon name="archiveRestore" :size="14" /></button>
                <button v-if="n.permission !== 'read'" class="icon-btn sm" :title="n.pinned ? t('notes.unpin') : t('notes.pin')" @click.stop="togglePin(n)"><Icon name="pin" :size="14" /></button>
                <button v-if="!n.shared" class="icon-btn sm" :title="t('notes.share')" @click.stop="openShare(n)"><Icon name="share" :size="14" /></button>
                <button v-if="!n.shared && n.permission !== 'read'" class="icon-btn sm" :title="t('notes.edit')" @click.stop="openEdit(n)"><Icon name="pencil" :size="14" /></button>
                <button v-if="!n.shared" class="icon-btn sm" style="color:var(--red)" :title="t('c.delete')" @click.stop="remove(n)"><Icon name="trash" :size="14" /></button>
              </div>
            </div>
          </div>
        </div>
      </template>
      <template v-else>
        <div class="note-grid">
          <div v-for="n in filtered" :key="n.id" class="note-card" :class="{ archived: n.meta?.archived }" :style="{ '--note-color': n.color }" @click="onCardClick(n)">
            <Icon v-if="n.pinned" name="pin" class="pin" />
            <div class="nc-badges">
              <span class="tag accent"><Icon :name="typeIcon(n.noteType)" :size="11" /> {{ t('notes.type.' + n.noteType) }}</span>
              <span v-if="n.shared" class="tag" :class="n.permission === 'edit' ? 'accent' : ''">
                {{ n.permission === 'edit' ? t('notes.canEdit') : t('notes.readOnly') }}
              </span>
              <span v-if="n.meta?.encrypted" class="tag"><Icon name="lock" :size="11" /> {{ t('notes.diary.encrypted') }}</span>
            </div>
            <h4 class="truncate">{{ n.title }}</h4>
            <div class="nc-body">{{ n.meta?.encrypted ? t('notes.diary.encrypted') : (n.body.replace(/[#*`>\[\]]/g, '').slice(0, 260) || '—') }}</div>
            <div v-if="n.noteType === 'diary' && (n.meta?.mood || n.meta?.weather)" class="nc-meta">
              <span v-if="n.meta?.mood" class="tag">{{ n.meta.mood }}</span>
              <span v-if="n.meta?.weather" class="tag">{{ n.meta.weather }}</span>
            </div>
            <div v-if="n.noteType === 'memo' && n.reminderAt" class="nc-reminder" :class="{ overdue: !n.reminderDone && new Date(n.reminderAt).getTime() < Date.now() }">
              <Icon name="bell" :size="12" /> {{ reminderLabel(n) }} <b v-if="n.reminderDone">{{ t('notes.reminder.done') }}</b>
            </div>
            <div v-if="n.shared" class="nc-owner">{{ t('notes.from', { name: n.ownerName }) }}</div>
            <div class="nc-foot">
              <span v-for="tg in (n.tags || []).slice(0, 2)" :key="tg" class="tag"># {{ tg }}</span>
              <span class="spacer" />{{ relativeTime(n.updatedAt) }}
              <button v-if="n.noteType === 'memo' && n.reminderAt && n.permission !== 'read'" class="icon-btn sm" :title="n.reminderDone ? t('notes.reminder.reopen') : t('notes.reminder.markDone')" @click.stop="toggleReminder(n)"><Icon name="check" :size="14" /></button>
              <button v-if="n.permission !== 'read'" class="icon-btn sm" :title="n.meta?.archived ? t('notes.memo.unarchive') : t('notes.memo.archive')" @click.stop="toggleArchive(n)"><Icon name="archiveRestore" :size="14" /></button>
              <button v-if="n.permission !== 'read'" class="icon-btn sm" :title="n.pinned ? t('notes.unpin') : t('notes.pin')" @click.stop="togglePin(n)"><Icon name="pin" :size="14" /></button>
              <button v-if="!n.shared" class="icon-btn sm" :title="t('notes.share')" @click.stop="openShare(n)"><Icon name="share" :size="14" /></button>
              <button v-if="!n.shared && n.permission !== 'read'" class="icon-btn sm" :title="t('notes.edit')" @click.stop="openEdit(n)"><Icon name="pencil" :size="14" /></button>
              <button v-if="!n.shared" class="icon-btn sm" style="color:var(--red)" :title="t('c.delete')" @click.stop="remove(n)"><Icon name="trash" :size="14" /></button>
            </div>
          </div>
        </div>
      </template>
    </div>

    <Modal :open="modal" width="wide" :hide-footer="readOnly" :title="editing ? (readOnly ? t('c.preview') : t('c.edit')) + ' · ' + editing.title : t('notes.add')" @close="modal = false">
      <div class="field mb-16">
        <input v-model="form.title" :disabled="readOnly" class="input" style="font-size:17px;font-weight:680;border:0;background:transparent;padding-left:0" :placeholder="t('notes.titlePlaceholder')" />
      </div>
      <div class="row wrap mb-16 note-meta-bar" style="gap:12px">
        <div class="row wrap note-type-block" style="gap:6px">
          <span class="fs-12 dim note-type-label">{{ t('notes.type') }}</span>
          <div class="row wrap note-type-row" style="gap:6px">
            <button v-for="ty in NOTE_TYPES" :key="ty" class="chip" :class="{ active: form.noteType === ty }" :disabled="readOnly" @click="setType(ty)">
              <Icon :name="typeIcon(ty)" :size="13" /> {{ t('notes.type.' + ty) }}
            </button>
          </div>
        </div>
        <div class="spacer" />
        <div class="row wrap note-color-row" style="gap:6px"><span class="fs-12 dim">{{ t('c.color') }}</span>
          <button v-for="c in colors" :key="c" class="color-dot" :class="{ active: form.color === c }" :style="{ background: c }" :disabled="readOnly" @click="form.color = c" />
        </div>
      </div>
      <div v-if="editing?.shared" class="share-tip"><Icon name="info" :size="16" /> {{ t(editing?.permission === 'read' ? 'notes.readOnlyHint' : 'notes.canEdit') }} · {{ t('notes.from', { name: editing?.ownerName }) }}</div>
      <NoteEditor v-model:body="form.body" v-model:reminder-at="form.reminderAt" v-model:reminder-done="form.reminderDone"
        v-model:meta="form.meta" :type="form.noteType" :read-only="readOnly" @open-link="openLink"
        @extract-dialogue="showDialogue = true" @export-fdx="exportFdx(editing)"
        @export-txt="exportNote(editing, 'txt')" @export-epub="exportEpub(editing)"
        @export-minutes="exportMinutes(editing)" @remind-due="remindMeetingDue(editing)" />
      <div v-if="form.noteType === 'diary' && form.meta?.encrypted" class="type-panel card">
        <div class="tp-head"><Icon name="lock" :size="14" /> {{ t('notes.diary.encrypted') }}</div>
        <div class="tp-actions">
          <span class="tag accent"><Icon name="lock" :size="11" /> {{ t('notes.diary.encrypted') }}</span>
          <button v-if="!readOnly" class="btn sm" @click="decryptCurrent"><Icon name="key" :size="13" /> {{ t('notes.diary.decrypt') }}</button>
        </div>
      </div>
      <div class="form-grid mt-16">
        <div class="field full">
          <label class="field-label">{{ t('c.tags') }}</label>
          <TagInput v-if="!readOnly" v-model="form.tags" :placeholder="t('notes.tagsHint')" :suggestions="allTags" />
          <div v-else class="row wrap" style="gap:6px"><span v-for="tg in form.tags" :key="tg" class="tag"># {{ tg }}</span></div>
        </div>
        <div v-if="!readOnly" class="field full">
          <div class="ne-switches">
            <label class="switch-row"><span class="sw-label">{{ t('notes.memo.archive') }}</span><span class="switch"><input v-model="form.meta.archived" type="checkbox" /><span class="track" /></span></label>
            <label class="switch-row"><span class="sw-label">{{ t('notes.pin') }}</span><span class="switch"><input v-model="form.pinned" type="checkbox" /><span class="track" /></span></label>
          </div>
        </div>
      </div>
      <template #footer>
        <div v-if="editing" class="ne-export">
          <button class="btn" @click="showExport = !showExport"><Icon name="fileDown" :size="14" /> {{ t('notes.export') }}</button>
          <div v-if="showExport" class="tpl-menu card export-menu">
            <button @click="exportNote(editing, 'md')">{{ t('notes.exportMd') }}</button>
            <button @click="exportNote(editing, 'txt')">{{ t('notes.exportTxt') }}</button>
            <button @click="exportNote(editing, 'pdf')">{{ t('notes.exportPdf') }}</button>
          </div>
        </div>
        <button v-if="editing && !editing.shared" class="btn" @click="openShare(editing)"><Icon name="share" /> {{ t('notes.share') }}</button>
        <div class="nf-actions">
          <button class="btn" @click="modal = false">{{ readOnly ? t('c.close') : t('c.cancel') }}</button>
          <button v-if="readOnly" class="btn primary" @click="editFromPreview"><Icon name="pencil" :size="14" /> {{ t('c.edit') }}</button>
          <button v-else class="btn primary" :disabled="saving" @click="save"><Icon name="save" /> {{ t('c.save') }}</button>
        </div>
      </template>
    </Modal>

    <Modal :open="showDialogue" width="normal" :title="t('notes.script.extractTitle')" @close="showDialogue = false">
      <div v-if="!dialogueByRole.length" class="dim">{{ t('c.empty') }}</div>
      <div v-for="(g, i) in dialogueByRole" :key="i" class="dlg-group">
        <div class="dlg-role">{{ g.role }} <span class="dim">({{ g.lines.length }})</span></div>
        <div v-for="(ln, j) in g.lines" :key="j" class="dlg-line">— {{ ln }}</div>
      </div>
    </Modal>

    <Modal :open="pwModal" width="normal" :title="t('notes.diary.enterPw')" @close="pwModal = false">
      <div class="field"><label class="field-label">{{ t('c.password') }}</label><input type="password" v-model="pwValue" class="input" @keyup.enter="submitPw" /></div>
      <div v-if="pwError" class="form-error">{{ pwError }}</div>
      <template #footer>
        <button class="btn" @click="pwModal = false">{{ t('c.cancel') }}</button>
        <button class="btn primary" @click="submitPw"><Icon name="lock" /> {{ t('notes.diary.enterPw') }}</button>
      </template>
    </Modal>

    <ShareDialog v-if="shareTarget" :open="shareModal" resource-type="note" :resource-id="shareTarget.id"
      :resource-name="shareTarget.title" :can-manage="!shareTarget.shared" :owner-name="shareTarget.ownerName"
      :permission="shareTarget.permission"
      @close="shareModal = false" @changed="load" />
  </div>
</template>
