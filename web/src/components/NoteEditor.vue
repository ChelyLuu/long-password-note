<script setup lang="ts">
import { computed, ref, nextTick, onMounted, onUnmounted } from 'vue';
import Icon from './Icon.vue';
import DatePicker from './DatePicker.vue';
import Modal from './Modal.vue';
import RichEditor from './RichEditor.vue';
import { t } from '../locales';
import type { NoteType } from '../types';
import { NOTE_TYPE_REGISTRY, NOTE_TEMPLATES, type NoteTool } from '../noteTypes';
import { sanitizeRich } from '../utils/sanitize';
import { openExternal, isTauri } from '../utils/openExternal';

const props = defineProps<{
  type: NoteType;
  body: string;
  reminderAt: string | null;
  reminderDone: boolean;
  readOnly?: boolean;
  meta?: Record<string, any> | null;
}>();
const emit = defineEmits<{
  (e: 'update:body', value: string): void;
  (e: 'update:reminderAt', value: string | null): void;
  (e: 'update:reminderDone', value: boolean): void;
  (e: 'update:meta', value: Record<string, any>): void;
  (e: 'open-link', title: string): void;
  (e: 'extract-dialogue'): void;
  (e: 'export-fdx'): void;
  (e: 'export-txt'): void;
  (e: 'export-epub'): void;
  (e: 'export-minutes'): void;
  (e: 'remind-due'): void;
}>();

const preview = ref(false);
const focus = ref(false);
const ta = ref<HTMLTextAreaElement | null>(null);
const hideDone = ref(false);
const showTpl = ref(false);
const copied = ref(false);
const showOutline = ref(false);
const typewriter = ref(false);
const repeatOpen = ref(false);
const repeatRef = ref<HTMLElement | null>(null);
const charOpen = ref(false);
const charDraft = ref('');
const charCount = computed(() => charDraft.value.split(/[\n,，、]/).map((s) => s.trim()).filter(Boolean).length);
function openCharacters() { charDraft.value = props.meta?.characters || ''; charOpen.value = true; }
function saveCharacters() { setMeta({ characters: charDraft.value.trim() }); charOpen.value = false; }
const showPreview = computed(() => !!props.readOnly || preview.value);

const metaReg = computed(() => NOTE_TYPE_REGISTRY[props.type] || NOTE_TYPE_REGISTRY.sticky);
const placeholder = computed(() => t(metaReg.value.placeholderKey));
const chapterCount = computed(() => (props.body.match(/^#{0,3}\s*第?[^\n]{0,12}章/gm) || []).length);
const tplList = computed(() => NOTE_TEMPLATES[props.type] || []);

// 字数统计（中文按字、英文按词）
const wordCount = computed(() => {
  const text = props.body || '';
  const cjk = (text.match(/[一-鿿぀-ヿ＀-￯]/g) || []).length;
  const latin = (text.replace(/[一-鿿぀-ヿ＀-￯]/g, ' ').match(/[A-Za-z0-9]+/g) || []).length;
  return cjk + latin;
});
// 剧本统计（状态栏实时展示，口径与导出一致）
const scriptStats = computed(() => {
  const body = props.body || '';
  const lines = body.split('\n');
  const scenes = lines.filter((l) => /^【.*】/.test(l)).length;
  const dialogues = lines.filter((l) => /^[^：:]{1,24}[：:]/.test(l) && !/^【/.test(l)).length;
  const characters = (props.meta?.characters || '').split(/[\n,，、]/).map((s) => s.trim()).filter(Boolean).length;
  const words = body.replace(/\s/g, '').length;
  return { scenes, dialogues, characters, words };
});
// 正文角色（与 FDX 导出同口径）：解析「角色名：台词」行首，去重保序
const bodyRoles = computed(() => {
  const seen = new Set<string>();
  const list: string[] = [];
  for (const line of (props.body || '').split('\n')) {
    if (/^【/.test(line)) continue;
    const m = line.match(/^([^：:]{1,24})[：:]/);
    if (!m) continue;
    const name = m[1].trim();
    if (name && !seen.has(name)) { seen.add(name); list.push(name); }
  }
  return list;
});
const registeredRoles = computed(() => (charDraft.value || '').split(/[\n,，、]/).map((s) => s.trim()).filter(Boolean));
const registeredSet = computed(() => new Set(registeredRoles.value));
function addRole(name: string) {
  if (registeredSet.value.has(name)) return;
  charDraft.value = (charDraft.value ? charDraft.value.replace(/\s+$/, '') + '\n' : '') + name;
}
function syncRolesFromBody() {
  const cur = registeredRoles.value.slice();
  const set = new Set(cur);
  const added = bodyRoles.value.filter((r) => !set.has(r));
  if (added.length) charDraft.value = cur.concat(added).join('\n');
}
// 会议纪要统计（状态栏）：参会人（元信息名单）+ 行动项（- [ ] 待办）
const meetingStats = computed(() => {
  const attendees = (props.meta?.attendees || '').split(/[,\n，、]/).map((s) => s.trim()).filter(Boolean).length;
  const actions = (props.body || '').split('\n').filter((l) => /^\s*-\s*\[ \]\s*/.test(l)).length;
  return { attendees, actions };
});
const hasMeetingDue = computed(() => (props.body || '').split('\n').some((l) => /^\s*-\s*\[ \]\s*.*(?:截止|due)[:：]\s*\d{4}-\d{2}-\d{2}/i.test(l)));
// 大纲：解析 #/##/### 标题，记录行号与序号（用于预览锚点）
const outline = computed(() => {
  const res: { level: number; text: string; line: number; order: number }[] = [];
  let order = 0;
  (props.body || '').split('\n').forEach((line, i) => {
    const m = /^(#{1,3})\s+(.*)$/.exec(line);
    if (m) res.push({ level: m[1].length, text: m[2].trim(), line: i, order: order++ });
  });
  return res;
});

const MOODS = ['😀', '🙂', '😐', '😟', '😢', '😡', '😴', '🤔'];
const WEATHERS = ['☀️', '⛅', '☁️', '🌧️', '⛈️', '❄️', '🌫️'];
const CODE_LANGS = ['js', 'ts', 'javascript', 'python', 'java', 'go', 'rust', 'c', 'cpp', 'sql', 'html', 'css', 'json', 'bash', 'sh', 'yaml', 'markdown', 'text'];

const todoStats = computed(() => {
  let done = 0, total = 0;
  for (const l of (props.body || '').split('\n')) {
    const m = /^\s*-\s*\[([ xX])\]\s*/.exec(l);
    if (m) { total++; if (/[xX]/.test(m[1])) done++; }
  }
  return { done, total };
});
const progressPct = computed(() => todoStats.value.total ? Math.round(todoStats.value.done / todoStats.value.total * 100) : 0);

function toLocal(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
const localReminder = computed(() => toLocal(props.reminderAt));
const reminderPicker = computed(() => localReminder.value.replace('T', ' '));
function onReminderPick(value: string) {
  if (!value) { emit('update:reminderAt', null); return; }
  const d = new Date(value.replace(' ', 'T'));
  if (Number.isNaN(d.getTime())) return;
  emit('update:reminderAt', d.toISOString());
  emit('update:reminderDone', false);
}
function quick(hours: number) {
  emit('update:reminderAt', new Date(Date.now() + hours * 3600_000).toISOString());
  emit('update:reminderDone', false);
}

// 重复规则：自定义下拉（统一样式，替换原生 select）
const repeatOptions = computed(() => [
  { v: 'none', label: t('notes.memo.repeat.none') },
  { v: 'daily', label: t('notes.memo.repeat.daily') },
  { v: 'weekly', label: t('notes.memo.repeat.weekly') },
  { v: 'weekday', label: t('notes.memo.repeat.weekday') }
]);
const repeatCurrent = computed(() => (props.meta?.repeat as string) || 'none');
const repeatLabel = computed(() => repeatOptions.value.find((o) => o.v === repeatCurrent.value)?.label || repeatOptions.value[0].label);
function setRepeat(v: string) { setMeta({ repeat: v }); repeatOpen.value = false; }
function onRepeatDocDown(e: MouseEvent) {
  if (!repeatOpen.value) return;
  if (repeatRef.value && !repeatRef.value.contains(e.target as Node)) repeatOpen.value = false;
}
onMounted(() => document.addEventListener('mousedown', onRepeatDocDown, true));
onUnmounted(() => document.removeEventListener('mousedown', onRepeatDocDown, true));

function insert(text: string) {
  const el = ta.value;
  const start = el?.selectionStart ?? props.body.length;
  const end = el?.selectionEnd ?? props.body.length;
  const before = props.body.slice(0, start);
  const after = props.body.slice(end);
  const lead = before && !before.endsWith('\n') ? '\n' : '';
  const next = before + lead + text + after;
  emit('update:body', next);
  nextTick(() => {
    el?.focus();
    const pos = (before + lead + text).length;
    el?.setSelectionRange(pos, pos);
  });
}

function esc(s: string) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
const HASH_LANGS = new Set(['python', 'py', 'bash', 'sh', 'shell', 'yaml', 'yml', 'sql', 'ruby', 'rb', 'toml', 'ini', 'conf']);
function highlightCode(code: string, lang: string): string {
  let out = esc(code);
  if (HASH_LANGS.has(lang)) out = out.replace(/(#[^\n]*)/g, '<span class="tok-com">$1</span>');
  out = out.replace(/(\/\/[^\n]*)/g, '<span class="tok-com">$1</span>');
  out = out.replace(/('[^']*?'|"[^"]*?")/g, '<span class="tok-str">$1</span>');
  out = out.replace(/\b(\d+(?:\.\d+)?)\b/g, '<span class="tok-num">$1</span>');
  return out;
}
function markdownSegment(seg: string): string {
  return seg.split('\n').map((line) => {
    if (/^### /.test(line)) return `<h3>${esc(line.slice(4))}</h3>`;
    if (/^## /.test(line)) return `<h2>${esc(line.slice(3))}</h2>`;
    if (/^# /.test(line)) return `<h1>${esc(line.slice(2))}</h1>`;
    if (/^&gt; /.test(esc(line))) return `<blockquote>${esc(line.slice(5))}</blockquote>`;
    const todo = /^\s*-\s*\[([ xX])\]\s*(.*)$/.exec(line);
    if (todo) {
      if (hideDone.value && /[xX]/.test(todo[1])) return '';
      const txt = esc(todo[2]);
      return `<div class="sl-todo${/[xX]/.test(todo[1]) ? ' done' : ''}">${/[xX]/.test(todo[1]) ? '☑ <s>' + txt + '</s>' : '☐ ' + txt}</div>`;
    }
    if (/^\s*(?:-|\*)\s+/.test(line)) return `<div class="sl-bullet">• ${esc(line.replace(/^\s*(?:-|\*)\s+/, ''))}</div>`;
    let l = esc(line);
    l = l.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
      .replace(/`([^`]+)`/g, '<code class="inline">$1</code>')
      .replace(/\[\[([^\]]+)\]\]/g, '<a class="ne-link" data-link="$1">$1</a>');
    return l || '&nbsp;';
  }).join('<br>');
}
function markdown(source: string): string {
  const segs = source.split(/(```[\s\S]*?```)/g);
  return segs.map((seg) => {
    const fence = /^```(\w*)\n?([\s\S]*?)```$/.exec(seg.trim());
    if (fence) {
      const lang = fence[1] || (props.meta?.lang as string) || 'text';
      const code = fence[2].replace(/\n$/, '');
      return `<div class="code-block"><div class="code-head"><span class="code-lang">${esc(lang)}</span><button type="button" class="code-copy">${t('notes.copy')}</button></div><pre><code>${highlightCode(code, lang)}</code></pre></div>`;
    }
    return markdownSegment(seg);
  }).join('');
}
// 富文本按纯文本计字数（剥离标签），避免把 HTML 长度算进去
const plainLen = computed(() => {
  const b = props.body || '';
  return props.type === 'rich' ? b.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').trim().length : b.length;
});
const rendered = computed(() => {
  if (metaReg.value.render === 'rich') return sanitizeRich(props.body || '');
  const lines = (props.body || '').split('\n');
  if (metaReg.value.render === 'script') {
    let sceneNo = 0;
    return lines.map((line) => {
      if (/^【.*】/.test(line)) { sceneNo++; return `<div class="sl-scene"><span class="scene-no">场 ${sceneNo}</span>${esc(line)}</div>`; }
      if (/^[（(].*[）)]$/.test(line.trim())) return `<div class="sl-action">${esc(line)}</div>`;
      const m = line.match(/^([^：:]{1,24})[：:](.*)$/);
      if (m) return `<div class="sl-dialogue"><b>${esc(m[1])}</b><span>${esc(m[2])}</span></div>`;
      return `<div class="sl-line">${esc(line) || '&nbsp;'}</div>`;
    }).join('');
  }
  if (metaReg.value.render === 'memo') {
    return lines
      .filter((line) => !(hideDone.value && /^\s*-\s*\[x\]\s*/i.test(line)))
      .map((line) => {
        let m = line.match(/^\s*-\s*\[x\]\s*(.*)$/i);
        if (m) return `<div class="sl-todo done">☑ <s>${esc(m[1])}</s></div>`;
        m = line.match(/^\s*-\s*\[ \]\s*(.*)$/);
        if (m) return `<div class="sl-todo">☐ ${esc(m[1])}</div>`;
        return `<div class="sl-line">${esc(line) || '&nbsp;'}</div>`;
      }).join('');
  }
  const md = markdown(props.body || '');
  if (props.type === 'novel') {
    let i = 0;
    return md.replace(/<h([123])>/g, (_, n) => `<h${n} id="h-${i++}">`);
  }
  return md;
});
function runTool(tool: NoteTool) {
  if (tool.insert) { insert(tool.insert); return; }
  if (tool.action === 'chapter') insert(`\n第${chapterCount.value + 1}章  新章节\n\n　　`);
  else if (tool.action === 'indent') insert('　　');
  else if (tool.action === 'focus') focus.value = !focus.value;
  else if (tool.action === 'outline') showOutline.value = !showOutline.value;
  else if (tool.action === 'typewriter') { typewriter.value = !typewriter.value; if (typewriter.value) focus.value = true; nextTick(centerCaret); }
  else if (tool.action === 'date') insert(`# ${new Date().toLocaleDateString('zh-CN')}\n\n　　`);
}
function onBodyInput(e: Event) {
  const v = (e.target as HTMLTextAreaElement).value;
  emit('update:body', v);
  if (typewriter.value && !showPreview.value) nextTick(centerCaret);
}
function centerCaret() {
  const taEl = ta.value; if (!taEl) return;
  const pos = taEl.selectionStart || 0;
  const line = ((props.body || '').slice(0, pos).match(/\n/g) || []).length;
  const lh = parseFloat(getComputedStyle(taEl).lineHeight) || 24;
  taEl.scrollTop = Math.max(0, line * lh - taEl.clientHeight / 2);
}
function jumpTo(o: { line: number; order: number }) {
  if (showPreview.value) {
    nextTick(() => { document.getElementById('h-' + o.order)?.scrollIntoView({ behavior: 'smooth', block: 'center' }); });
  } else {
    const taEl = ta.value; if (!taEl) return;
    const lines = (props.body || '').split('\n');
    let pos = 0;
    for (let i = 0; i < o.line && i < lines.length; i++) pos += lines[i].length + 1;
    taEl.focus();
    taEl.setSelectionRange(pos, pos);
    const lh = parseFloat(getComputedStyle(taEl).lineHeight) || 24;
    taEl.scrollTop = Math.max(0, o.line * lh - taEl.clientHeight / 2);
  }
}
function applyTemplate(body: string) {
  showTpl.value = false;
  const cur = props.body;
  emit('update:body', cur.trim() ? cur + '\n' + body : body);
}
function setMeta(patch: Record<string, any>) {
  emit('update:meta', { ...(props.meta || {}), ...patch });
}
function onPreviewClick(e: MouseEvent) {
  const target = e.target as HTMLElement;
  const copyBtn = target.closest('.code-copy') as HTMLElement | null;
  if (copyBtn) {
    const code = copyBtn.closest('.code-block')?.querySelector('code')?.textContent || '';
    navigator.clipboard?.writeText(code).then(() => {
      copied.value = true;
      setTimeout(() => (copied.value = false), 1400);
    }).catch(() => {});
    return;
  }
  const link = target.closest('.ne-link') as HTMLElement | null;
  if (link?.dataset.link) { emit('open-link', link.dataset.link); return; }
  // 外部链接：桌面端用系统默认浏览器打开（避免应用内 webview 打开）；Web 端保留原生 target=_blank。
  const a = target.closest('a') as HTMLAnchorElement | null;
  const href = a?.getAttribute('href') || '';
  if (a && /^https?:\/\//i.test(href) && isTauri) {
    e.preventDefault();
    openExternal(href);
  }
}
</script>

<template>
  <div class="note-editor" :class="[type, { 'is-focus': focus }]">
    <div class="ne-toolbar">
      <span class="ne-kind"><Icon :name="metaReg.icon" :size="15" /> {{ t(metaReg.editorKey) }}</span>
      <div v-if="!readOnly && !showPreview" class="ne-tools">
        <button v-for="(tool, i) in metaReg.tools" :key="i" class="btn sm" :class="{ active: tool.action === 'focus' && focus }" @click="runTool(tool)">
          <Icon :name="tool.icon" :size="14" /> {{ t(tool.labelKey) }}
        </button>
        <button v-if="type === 'script'" class="btn sm" @click="openCharacters">
          <Icon name="users" :size="14" /> {{ t('notes.script.characters') }}
        </button>
      </div>
      <div v-if="!readOnly && !showPreview && tplList.length" class="ne-tpl">
        <button class="btn sm" :class="{ active: showTpl }" @click="showTpl = !showTpl"><Icon name="sparkles" :size="14" /> {{ t('notes.templates') }}</button>
        <div v-if="showTpl" class="tpl-menu card">
          <button v-for="(tp, i) in tplList" :key="i" @click="applyTemplate(tp.body)">{{ t(tp.labelKey) }}</button>
        </div>
      </div>
      <span class="spacer" />
      <div v-if="!readOnly" class="segmented">
        <button :class="{ active: !showPreview }" @click="preview = false"><Icon name="pencil" /> {{ t('notes.editor') }}</button>
        <button :class="{ active: showPreview }" @click="preview = true"><Icon name="eye" /> {{ t('c.preview') }}</button>
      </div>
    </div>

    <div v-if="type === 'memo' && !readOnly && !showPreview" class="ne-reminder">
      <div class="ne-rem-row">
        <label class="ne-inline-label"><Icon name="bell" :size="14" /> {{ t('notes.reminder.set') }}</label>
        <DatePicker class="ne-rem-picker" :model-value="reminderPicker" with-time :placeholder="t('notes.reminder.set')" @update:model-value="onReminderPick" />
        <button class="chip" @click="quick(1)">{{ t('notes.reminder.quick1') }}</button>
        <button class="chip" @click="quick(24)">{{ t('notes.reminder.quick2') }}</button>
        <button class="chip" @click="quick(72)">{{ t('notes.reminder.quick3') }}</button>
        <button v-if="reminderAt" class="chip" @click="emit('update:reminderAt', null)">{{ t('notes.reminder.clear') }}</button>
      </div>
      <div class="ne-rem-row ne-rem-options">
        <label class="ne-inline-label"><Icon name="refresh" :size="13" /> {{ t('notes.memo.repeat') }}</label>
        <div ref="repeatRef" class="ne-select">
          <button type="button" class="ne-select-trigger" :class="{ open: repeatOpen }" @click="repeatOpen = !repeatOpen">
            <span class="ne-select-label">{{ repeatLabel }}</span>
            <Icon name="chevronDown" :size="14" class="ne-select-caret" />
          </button>
          <Transition name="dropdown">
            <div v-if="repeatOpen" class="ne-select-pop">
              <button v-for="o in repeatOptions" :key="o.v" type="button" class="ne-select-opt" :class="{ active: repeatCurrent === o.v }" @click="setRepeat(o.v)">{{ o.label }}</button>
            </div>
          </Transition>
        </div>
        <label class="ne-inline-label"><Icon name="clock" :size="13" /> {{ t('notes.memo.lead') }}</label>
        <input class="input sm ne-lead-input" type="number" min="0" :value="meta?.leadMin ?? 0" @change="setMeta({ leadMin: Number(($event.target as HTMLInputElement).value) })" />
      </div>
      <label v-if="reminderAt" class="switch-row" style="padding:8px 0">
        <span class="sw-label">{{ t('notes.reminder.done') }}</span>
        <span class="switch"><input type="checkbox" :checked="reminderDone" @change="emit('update:reminderDone', ($event.target as HTMLInputElement).checked)" /><span class="track" /></span>
      </label>
    </div>
    <div v-else-if="type === 'memo' && reminderAt" class="ne-reminder-ro">
      <Icon name="bell" :size="14" /> {{ localReminder.replace('T', ' ') }} · {{ reminderDone ? t('notes.reminder.done') : t('notes.reminder.pending') }}
      <span v-if="meta?.cat" class="ne-cat">{{ meta.cat }}</span>
      <span v-if="meta?.repeat && meta?.repeat !== 'none'" class="ne-cat">{{ t('notes.memo.repeat.' + meta.repeat) }}</span>
    </div>

    <div v-if="type === 'code' && !readOnly && !showPreview" class="ne-meta-row">
      <label class="field-label">{{ t('notes.codeLang') }}</label>
      <select class="input sm" :value="meta?.lang || ''" @change="setMeta({ lang: ($event.target as HTMLSelectElement).value })">
        <option value="">自动</option>
        <option v-for="l in CODE_LANGS" :key="l" :value="l">{{ l }}</option>
      </select>
    </div>

    <div v-if="type === 'diary' && !readOnly && !showPreview" class="ne-meta-row wrap">
      <span class="field-label">{{ t('notes.diary.mood') }}</span>
      <div class="emoji-row">
        <button v-for="m in MOODS" :key="m" type="button" class="emoji" :class="{ active: meta?.mood === m }" @click="setMeta({ mood: meta?.mood === m ? '' : m })">{{ m }}</button>
      </div>
      <span class="field-label">{{ t('notes.diary.weather') }}</span>
      <div class="emoji-row">
        <button v-for="w in WEATHERS" :key="w" type="button" class="emoji" :class="{ active: meta?.weather === w }" @click="setMeta({ weather: meta?.weather === w ? '' : w })">{{ w }}</button>
      </div>
    </div>

    <div v-if="type === 'meeting' && !readOnly && !showPreview" class="ne-meta-row col">
      <label class="field-label">{{ t('notes.meeting.attendees') }}</label>
      <textarea class="textarea sm" rows="2" :value="meta?.attendees || ''" :placeholder="t('notes.meeting.attendeesHint')" @input="setMeta({ attendees: ($event.target as HTMLTextAreaElement).value })" />
    </div>

    <div v-if="type === 'novel' && !readOnly && !showPreview" class="ne-meta-row col">
      <label class="field-label">{{ t('notes.novel.volumes') }}</label>
      <textarea class="textarea sm" rows="2" :value="meta?.volumes || ''" :placeholder="t('notes.novel.volumesHint')" @input="setMeta({ volumes: ($event.target as HTMLTextAreaElement).value })" />
    </div>

    <div v-if="type === 'novel' && showOutline" class="ne-outline">
      <div class="ol-head"><Icon name="list" :size="13" /> {{ t('notes.novel.outline') }}</div>
      <div v-if="!outline.length" class="ol-empty">{{ t('notes.novel.outlineEmpty') }}</div>
      <div v-for="(o, i) in outline" :key="i" class="ol-item" :class="'lv' + o.level" @click="jumpTo(o)">{{ o.text }}</div>
    </div>

    <RichEditor v-if="type === 'rich' && !showPreview" :body="body" :read-only="readOnly" :placeholder="placeholder" @update:body="emit('update:body', $event)" />
    <textarea v-else-if="!showPreview" ref="ta" class="textarea ne-textarea" :value="body" :placeholder="placeholder"
      @input="onBodyInput" />
    <div v-else class="ne-preview card pad" :class="type" v-html="rendered" @click="onPreviewClick" />

    <div class="ne-foot">
      <span>{{ t(metaReg.hintKey) }}</span><span class="spacer" />
      <span v-if="todoStats.total" class="ne-progress">
        <span class="ne-progress-bar"><i :style="{ width: progressPct + '%' }" /></span>
        <span class="ne-progress-txt">{{ t('notes.progress', { n: todoStats.done, m: todoStats.total }) }}</span>
      </span>
      <button v-if="todoStats.total && !readOnly" class="link-btn" @click="hideDone = !hideDone">{{ hideDone ? t('notes.showAll') : t('notes.hideDone') }}</button>
      <template v-if="type === 'novel'">
        <span>{{ t('notes.chapters', { n: chapterCount }) }} · {{ wordCount }} {{ t('notes.novel.words') }}</span>
        <button class="link-btn" @click="$emit('export-txt')">{{ t('notes.novel.exportTxt') }}</button>
        <button class="link-btn" @click="$emit('export-epub')">{{ t('notes.novel.exportEpub') }}</button>
      </template>
      <template v-else-if="type === 'script'">
        <span class="ne-stat-items">
          <span><b>{{ scriptStats.scenes }}</b> {{ t('notes.script.scenes') }}</span>
          <span><b>{{ scriptStats.characters }}</b> {{ t('notes.script.characters') }}</span>
          <span><b>{{ scriptStats.dialogues }}</b> {{ t('notes.script.dialogues') }}</span>
          <span><b>{{ scriptStats.words }}</b> {{ t('notes.script.words') }}</span>
        </span>
        <button class="link-btn" @click="$emit('extract-dialogue')">{{ t('notes.script.extract') }}</button>
        <button class="link-btn" @click="$emit('export-fdx')">{{ t('notes.script.exportFdx') }}</button>
      </template>
      <template v-else-if="type === 'meeting'">
        <span class="ne-stat-items">
          <span><b>{{ meetingStats.attendees }}</b> {{ t('notes.meeting.attendees') }}</span>
          <span><b>{{ meetingStats.actions }}</b> {{ t('notes.meeting.actions') }}</span>
        </span>
        <button class="link-btn" @click="$emit('export-minutes')">{{ t('notes.meeting.exportMinutes') }}</button>
        <button v-if="hasMeetingDue" class="link-btn" @click="$emit('remind-due')">{{ t('notes.meeting.remindDue') }}</button>
      </template>
      <span v-else>{{ t('notes.chars', { n: plainLen }) }}</span>
    </div>

    <Modal :open="charOpen" width="normal" :title="t('notes.script.characters')" @close="charOpen = false">
      <p class="dim" style="margin-bottom:10px">{{ t('notes.script.charactersHint') }}</p>
      <textarea v-model="charDraft" class="textarea" rows="8" :placeholder="t('notes.script.charactersHint')" />
      <div class="dim" style="margin-top:8px;font-size:12px">{{ t('notes.script.characters') }} · {{ charCount }} · {{ t('notes.script.rolesInBody') }} {{ bodyRoles.length }}</div>

      <div v-if="bodyRoles.length" class="role-sync">
        <div class="role-sync-head">
          <span>{{ t('notes.script.rolesInBody') }}</span>
          <button v-if="bodyRoles.some((r) => !registeredSet.has(r))" class="link-btn" @click="syncRolesFromBody">{{ t('notes.script.syncFromBody') }}</button>
        </div>
        <div class="role-sync-list">
          <span v-for="r in bodyRoles" :key="r" class="role-chip" :class="{ registered: registeredSet.has(r) }">
            {{ r }}
            <Icon v-if="registeredSet.has(r)" name="check" :size="12" />
            <button v-else class="role-add" type="button" @click="addRole(r)">{{ t('notes.script.addRole') }}</button>
          </span>
        </div>
      </div>

      <template #footer>
        <button class="btn" @click="charOpen = false">{{ t('c.cancel') }}</button>
        <button class="btn primary" @click="saveCharacters">{{ t('c.confirm') }}</button>
      </template>
    </Modal>
  </div>
</template>
