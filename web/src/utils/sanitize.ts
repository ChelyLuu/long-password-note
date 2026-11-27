import DOMPurify from 'dompurify';

// 富文本仅允许安全的排版标签与属性；默认即禁止 <script>、on* 事件、javascript: 协议等。
// 链接/图片的 URI 进一步限制为 http(s)/mailto/data:image，杜绝外链追踪与 XSS。
export const RICH_SANITIZE = {
  ALLOWED_TAGS: ['p', 'br', 'strong', 'b', 'em', 'i', 'u', 's', 'strike', 'h1', 'h2', 'h3',
    'ul', 'ol', 'li', 'blockquote', 'pre', 'code', 'a', 'img', 'hr', 'span',
    'table', 'thead', 'tbody', 'tr', 'td', 'th'],
  ALLOWED_ATTR: ['href', 'target', 'rel', 'src', 'alt', 'class', 'colspan', 'rowspan', 'scope'],
  ALLOWED_URI_REGEXP: /^(?:https?:|mailto:|data:image\/(?:png|jpe?g|gif|webp|svg\+xml);)/i
};

export function sanitizeRich(html: string): string {
  return DOMPurify.sanitize(html || '', RICH_SANITIZE as any) as unknown as string;
}
