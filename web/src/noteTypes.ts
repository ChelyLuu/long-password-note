import type { NoteType } from './types';

// 笔记类型注册表：单一数据源，新增类型只需在此登记 + 补 4 语言文案，
// NotesView 的类型筛选 / NoteEditor 的编辑器行为都会自动适配。
export interface NoteTool {
  icon: string;
  labelKey: string;
  insert?: string;
  action?: 'chapter' | 'indent' | 'focus' | 'date' | 'outline' | 'typewriter';
}
export interface NoteTypeMeta {
  icon: string;
  labelKey: string;
  editorKey: string;
  hintKey: string;
  placeholderKey: string;
  render: 'markdown' | 'memo' | 'script' | 'rich';
  tools: NoteTool[];
}

export const NOTE_TYPES: NoteType[] = ['sticky', 'memo', 'script', 'novel', 'code', 'meeting', 'diary', 'rich'];

export const NOTE_TYPE_REGISTRY: Record<NoteType, NoteTypeMeta> = {
  sticky: {
    icon: 'note', labelKey: 'notes.type.sticky', editorKey: 'notes.editor.sticky',
    hintKey: 'notes.typeHint.sticky', placeholderKey: 'notes.bodyPlaceholder.sticky',
    render: 'markdown',
    tools: [
      { icon: 'list', labelKey: 'notes.insert.todo', insert: '- ' },
      { icon: 'type', labelKey: 'notes.insert.bold', insert: '**重点**' }
    ]
  },
  memo: {
    icon: 'clipboard', labelKey: 'notes.type.memo', editorKey: 'notes.editor.memo',
    hintKey: 'notes.typeHint.memo', placeholderKey: 'notes.bodyPlaceholder.memo',
    render: 'memo',
    tools: [
      { icon: 'list', labelKey: 'notes.insert.todo', insert: '- [ ] ' },
      { icon: 'check', labelKey: 'notes.insert.done', insert: '- [x] ' }
    ]
  },
  script: {
    icon: 'film', labelKey: 'notes.type.script', editorKey: 'notes.editor.script',
    hintKey: 'notes.typeHint.script', placeholderKey: 'notes.bodyPlaceholder.script',
    render: 'script',
    tools: [
      { icon: 'film', labelKey: 'notes.insert.scene', insert: '【场景】日 · 地点 · 内' },
      { icon: 'user', labelKey: 'notes.insert.dialogue', insert: '角色名：' },
      { icon: 'pencil', labelKey: 'notes.insert.action', insert: '（动作描写）' }
    ]
  },
  novel: {
    icon: 'bookOpen', labelKey: 'notes.type.novel', editorKey: 'notes.editor.novel',
    hintKey: 'notes.typeHint.novel', placeholderKey: 'notes.bodyPlaceholder.novel',
    render: 'markdown',
    tools: [
      { icon: 'bookOpen', labelKey: 'notes.insert.chapter', action: 'chapter' },
      { icon: 'indent', labelKey: 'notes.insert.indent', action: 'indent' },
      { icon: 'list', labelKey: 'notes.insert.outline', action: 'outline' },
      { icon: 'type', labelKey: 'notes.insert.typewriter', action: 'typewriter' },
      { icon: 'eye', labelKey: 'notes.focus', action: 'focus' }
    ]
  },
  code: {
    icon: 'code', labelKey: 'notes.type.code', editorKey: 'notes.editor.code',
    hintKey: 'notes.typeHint.code', placeholderKey: 'notes.bodyPlaceholder.code',
    render: 'markdown',
    tools: [
      { icon: 'code', labelKey: 'notes.insert.codeblock', insert: '```js\n\n```' },
      { icon: 'comment', labelKey: 'notes.insert.comment', insert: '// ' }
    ]
  },
  meeting: {
    icon: 'users', labelKey: 'notes.type.meeting', editorKey: 'notes.editor.meeting',
    hintKey: 'notes.typeHint.meeting', placeholderKey: 'notes.bodyPlaceholder.meeting',
    render: 'markdown',
    tools: [
      { icon: 'users', labelKey: 'notes.insert.attendees', insert: '## 参会人\n- ' },
      { icon: 'list', labelKey: 'notes.insert.agenda', insert: '## 议题\n- ' },
      { icon: 'check', labelKey: 'notes.insert.decision', insert: '## 决议\n- ' }
    ]
  },
  diary: {
    icon: 'calendar', labelKey: 'notes.type.diary', editorKey: 'notes.editor.diary',
    hintKey: 'notes.typeHint.diary', placeholderKey: 'notes.bodyPlaceholder.diary',
    render: 'markdown',
    tools: [
      { icon: 'calendar', labelKey: 'notes.insert.date', action: 'date' }
    ]
  },
  rich: {
    icon: 'type', labelKey: 'notes.type.rich', editorKey: 'notes.editor.rich',
    hintKey: 'notes.typeHint.rich', placeholderKey: 'notes.bodyPlaceholder.rich',
    render: 'rich',
    tools: []
  }
};

// 各类型可选模板：新建时一键套用，降低重复录入。内容为初始正文，可再编辑。
export interface NoteTemplate { labelKey: string; body: string }
export const NOTE_TEMPLATES: Partial<Record<NoteType, NoteTemplate[]>> = {
  sticky: [
    { labelKey: 'notes.tpl.sticky.todo', body: '- [ ] 待办一\n- [ ] 待办二\n- [ ] 待办三' },
    { labelKey: 'notes.tpl.sticky.idea', body: '💡 灵感：' }
  ],
  memo: [
    { labelKey: 'notes.tpl.memo.shopping', body: '- [ ] 牛奶\n- [ ] 鸡蛋\n- [ ] 水果' },
    { labelKey: 'notes.tpl.memo.checklist', body: '- [ ] \n- [ ] \n- [ ] ' }
  ],
  script: [
    { labelKey: 'notes.tpl.script.scene', body: '【场景】日 · 地点 · 内\n角色名：\n（动作描写）' }
  ],
  novel: [
    { labelKey: 'notes.tpl.novel.chapter', body: '# 第1章  章名\n\n　　故事从这里开始。' }
  ],
  code: [
    { labelKey: 'notes.tpl.code.js', body: '```js\nfunction main() {\n  // 在此编写\n}\n```' },
    { labelKey: 'notes.tpl.code.sql', body: '```sql\nSELECT * FROM table WHERE id = 1;\n```' }
  ],
  meeting: [
    { labelKey: 'notes.tpl.meeting.standup', body: '## 参会人\n- \n\n## 议题\n- \n\n## 决议\n- \n\n## 行动项\n- [ ] ' }
  ],
  diary: [
    { labelKey: 'notes.tpl.diary.today', body: '# 今日\n\n心情：\n天气：\n\n今天发生了什么：' }
  ],
  rich: [
    { labelKey: 'notes.tpl.rich.welcome', body: '<h2>欢迎使用富文本</h2><p>这里支持 <strong>加粗</strong>、<em>斜体</em>、<u>下划线</u>、标题、列表、引用、代码块与图片。</p>' }
  ]
};
