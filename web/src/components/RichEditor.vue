<script setup lang="ts">
import { ref, watch, onBeforeUnmount } from 'vue';
import { useEditor, EditorContent } from '@tiptap/vue-3';
import StarterKit from '@tiptap/starter-kit';
import Underline from '@tiptap/extension-underline';
import Link from '@tiptap/extension-link';
import Image from '@tiptap/extension-image';
import Table from '@tiptap/extension-table';
import TableRow from '@tiptap/extension-table-row';
import TableHeader from '@tiptap/extension-table-header';
import TableCell from '@tiptap/extension-table-cell';

const props = defineProps<{ body?: string; readOnly?: boolean; placeholder?: string }>();
const emit = defineEmits<{ (e: 'update:body', v: string): void }>();

// Tiptap 的 schema 本身即丢弃脚本等非法节点（编辑/粘贴即净化），getHTML 输出天然安全；
// 渲染侧的二次净化由 NoteEditor 的 rendered 分支负责。
const editor = useEditor({
  content: props.body || '',
  editable: !props.readOnly,
  extensions: [
    StarterKit,
    Underline,
    Link.configure({ openOnClick: false, autolink: true, HTMLAttributes: { rel: 'noopener noreferrer', target: '_blank' } }),
    Image.configure({ inline: true, allowBase64: true }),
    Table.configure({ resizable: false }),
    TableRow,
    TableHeader,
    TableCell
  ],
  editorProps: { attributes: { class: 'rt-content', placeholder: props.placeholder || '' } },
  onUpdate: ({ editor }) => emit('update:body', editor.getHTML())
});

// 父组件 body 变化（切换笔记 / 撤销）时同步进编辑器，避免回环
watch(() => props.body, (v) => {
  const ed = editor.value;
  if (!ed) return;
  if ((v || '') !== ed.getHTML()) ed.commands.setContent(v || '', false);
});
watch(() => props.readOnly, (ro) => editor.value?.setEditable(!ro));

onBeforeUnmount(() => editor.value?.destroy());

const ed = () => editor.value;
function isActive(name: string, attrs?: Record<string, any>) { return !!editor.value?.isActive(name, attrs); }
function bold() { ed()?.chain().focus().toggleBold().run(); }
function italic() { ed()?.chain().focus().toggleItalic().run(); }
function underline() { ed()?.chain().focus().toggleUnderline().run(); }
function strike() { ed()?.chain().focus().toggleStrike().run(); }
function h1() { ed()?.chain().focus().toggleHeading({ level: 1 }).run(); }
function h2() { ed()?.chain().focus().toggleHeading({ level: 2 }).run(); }
function bullet() { ed()?.chain().focus().toggleBulletList().run(); }
function ordered() { ed()?.chain().focus().toggleOrderedList().run(); }
function quote() { ed()?.chain().focus().toggleBlockquote().run(); }
function codeBlock() { ed()?.chain().focus().toggleCodeBlock().run(); }
function hr() { ed()?.chain().focus().setHorizontalRule().run(); }
function undo() { ed()?.chain().focus().undo().run(); }
function redo() { ed()?.chain().focus().redo().run(); }
function setLink() {
  const edr = ed();
  if (!edr) return;
  const prev = (edr.getAttributes('link').href as string | undefined) || '';
  const url = window.prompt('链接地址（http / https）', prev);
  if (url === null) return;
  if (!url.trim()) { edr.chain().focus().extendMarkRange('link').unsetLink().run(); return; }
  if (edr.state.selection.empty) {
    const safe = url.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    edr.chain().focus().insertContent(`<a href="${safe}">${safe}</a>`).run();
  } else {
    edr.chain().focus().extendMarkRange('link').setLink({ href: url }).run();
  }
}
function setImage() {
  const url = window.prompt('图片地址（http / https 或 data:image/...）');
  if (!url) return;
  ed()?.chain().focus().setImage({ src: url }).run();
}

const tableMenu = ref(false);
function insertTable() { ed()?.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(); }
function addRowBefore() { ed()?.chain().focus().addRowBefore().run(); }
function addRowAfter() { ed()?.chain().focus().addRowAfter().run(); }
function deleteRow() { ed()?.chain().focus().deleteRow().run(); }
function addColumnBefore() { ed()?.chain().focus().addColumnBefore().run(); }
function addColumnAfter() { ed()?.chain().focus().addColumnAfter().run(); }
function deleteColumn() { ed()?.chain().focus().deleteColumn().run(); }
function toggleHeaderRow() { ed()?.chain().focus().toggleHeaderRow().run(); }
function deleteTable() { ed()?.chain().focus().deleteTable().run(); }
</script>

<template>
  <div class="rt-editor" :class="{ readonly: readOnly }">
    <div v-if="!readOnly" class="rt-toolbar">
      <button type="button" :class="{ active: isActive('bold') }" @click="bold" title="加粗"><b>B</b></button>
      <button type="button" :class="{ active: isActive('italic') }" @click="italic" title="斜体"><i>I</i></button>
      <button type="button" :class="{ active: isActive('underline') }" @click="underline" title="下划线"><u>U</u></button>
      <button type="button" :class="{ active: isActive('strike') }" @click="strike" title="删除线"><s>S</s></button>
      <span class="rt-sep" />
      <button type="button" :class="{ active: isActive('heading', { level: 1 }) }" @click="h1" title="标题 1">H1</button>
      <button type="button" :class="{ active: isActive('heading', { level: 2 }) }" @click="h2" title="标题 2">H2</button>
      <span class="rt-sep" />
      <button type="button" :class="{ active: isActive('bulletList') }" @click="bullet" title="无序列表">• 列表</button>
      <button type="button" :class="{ active: isActive('orderedList') }" @click="ordered" title="有序列表">1. 列表</button>
      <button type="button" :class="{ active: isActive('blockquote') }" @click="quote" title="引用">❝</button>
      <button type="button" :class="{ active: isActive('codeBlock') }" @click="codeBlock" title="代码块">{ }</button>
      <button type="button" @click="hr" title="分割线">―</button>
      <span class="rt-sep" />
      <button type="button" @click="setLink" title="链接">🔗</button>
      <button type="button" @click="setImage" title="图片">🖼</button>
      <div class="rt-table-wrap">
        <button type="button" @click="tableMenu = !tableMenu" title="表格" :class="{ active: tableMenu || isActive('table') }">▦ 表格</button>
        <template v-if="tableMenu">
          <div class="rt-backdrop" @click="tableMenu = false" />
          <div class="rt-menu">
            <button type="button" @click="insertTable">插入表格（3×3）</button>
            <div class="rt-menu-sep" />
            <button type="button" :disabled="!isActive('table')" @click="addRowBefore">在上方插入行</button>
            <button type="button" :disabled="!isActive('table')" @click="addRowAfter">在下方插入行</button>
            <button type="button" :disabled="!isActive('table')" @click="deleteRow">删除行</button>
            <div class="rt-menu-sep" />
            <button type="button" :disabled="!isActive('table')" @click="addColumnBefore">在左侧插入列</button>
            <button type="button" :disabled="!isActive('table')" @click="addColumnAfter">在右侧插入列</button>
            <button type="button" :disabled="!isActive('table')" @click="deleteColumn">删除列</button>
            <div class="rt-menu-sep" />
            <button type="button" :disabled="!isActive('table')" @click="toggleHeaderRow">切换表头行</button>
            <button type="button" :disabled="!isActive('table')" @click="deleteTable">删除表格</button>
          </div>
        </template>
      </div>
      <span class="rt-sep" />
      <button type="button" @click="undo" title="撤销">↶</button>
      <button type="button" @click="redo" title="重做">↷</button>
    </div>
    <EditorContent :editor="editor" />
  </div>
</template>
