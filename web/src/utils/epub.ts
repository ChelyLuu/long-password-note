// 极简 EPUB 生成（无第三方依赖）：手写 ZIP(STORE) + EPUB3 结构。
function crc32(buf: Uint8Array): number {
  let c = ~0;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}

function strToU8(s: string): Uint8Array {
  return new TextEncoder().encode(s);
}
function u8concat(parts: Uint8Array[]): Uint8Array {
  let len = 0;
  for (const p of parts) len += p.length;
  const out = new Uint8Array(len);
  let off = 0;
  for (const p of parts) { out.set(p, off); off += p.length; }
  return out;
}

interface ZipEntry { name: string; data: Uint8Array }

function buildZip(entries: ZipEntry[]): Uint8Array {
  const enc = new TextEncoder();
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  for (const e of entries) {
    const nameBytes = enc.encode(e.name);
    const crc = crc32(e.data);
    const size = e.data.length;
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true);
    lh.setUint16(4, 20, true);
    lh.setUint16(6, 0, true);
    lh.setUint16(8, 0, true);
    lh.setUint16(10, 0, true);
    lh.setUint16(12, 0, true);
    lh.setUint32(14, crc, true);
    lh.setUint32(18, size, true);
    lh.setUint32(22, size, true);
    lh.setUint16(26, nameBytes.length, true);
    lh.setUint16(28, 0, true);
    locals.push(new Uint8Array(lh.buffer), nameBytes, e.data);

    const ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 0x02014b50, true);
    ch.setUint16(4, 20, true);
    ch.setUint16(6, 20, true);
    ch.setUint16(8, 0, true);
    ch.setUint16(10, 0, true);
    ch.setUint16(12, 0, true);
    ch.setUint16(14, 0, true);
    ch.setUint32(16, crc, true);
    ch.setUint32(20, size, true);
    ch.setUint32(24, size, true);
    ch.setUint16(28, nameBytes.length, true);
    ch.setUint16(30, 0, true);
    ch.setUint16(32, 0, true);
    ch.setUint16(34, 0, true);
    ch.setUint16(36, 0, true);
    ch.setUint32(38, 0, true);
    ch.setUint32(42, offset, true);
    centrals.push(new Uint8Array(ch.buffer), nameBytes);

    offset += 30 + nameBytes.length + size;
  }
  const centralSize = centrals.reduce((s, p) => s + p.length, 0);
  const ed = new DataView(new ArrayBuffer(22));
  ed.setUint32(0, 0x06054b50, true);
  ed.setUint16(4, 0, true);
  ed.setUint16(6, 0, true);
  ed.setUint16(8, entries.length, true);
  ed.setUint16(10, entries.length, true);
  ed.setUint32(12, centralSize, true);
  ed.setUint32(16, offset, true);
  ed.setUint16(20, 0, true);
  return u8concat([...locals, ...centrals, new Uint8Array(ed.buffer)]);
}

function escXml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function mdBlockToHtml(lines: string[]): string {
  const out: string[] = [];
  let list: string[] = [];
  const flushList = () => {
    if (list.length) { out.push('<ul>' + list.map((x) => `<li>${escXml(x)}</li>`).join('') + '</ul>'); list = []; }
  };
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) { flushList(); continue; }
    let m = /^###\s+(.*)$/.exec(line);
    if (m) { flushList(); out.push(`<h3>${escXml(m[1])}</h3>`); continue; }
    m = /^##\s+(.*)$/.exec(line);
    if (m) { flushList(); out.push(`<h2>${escXml(m[1])}</h2>`); continue; }
    m = /^>\s?(.*)$/.exec(line);
    if (m) { flushList(); out.push(`<blockquote>${escXml(m[1])}</blockquote>`); continue; }
    m = /^[-*]\s+(.*)$/.exec(line);
    if (m) { list.push(m[1]); continue; }
    flushList();
    out.push(`<p>${escXml(line).replace(/\n/g, '<br>')}</p>`);
  }
  flushList();
  return out.join('\n');
}

export interface EpubChapter { title: string; lines: string[] }

export function buildEpub(opts: { title: string; author?: string; chapters: EpubChapter[] }): Blob {
  const { title, author = '', chapters } = opts;
  const uid = 'lpn-' + Date.now();
  const mime = strToU8('application/epub+zip');
  const container = strToU8(`<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`);

  const items: string[] = [];
  const navItems: string[] = [];
  const chapterXhtml: ZipEntry[] = [];
  chapters.forEach((ch, i) => {
    const id = `chap-${i}`;
    items.push(`<item id="${id}" href="${id}.xhtml" media-type="application/xhtml+xml"/>`);
    navItems.push(`<li><a href="${id}.xhtml">${escXml(ch.title)}</a></li>`);
    const body = mdBlockToHtml(ch.lines);
    chapterXhtml.push({
      name: `OEBPS/${id}.xhtml`,
      data: strToU8(`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html><html xmlns="http://www.w3.org/1999/xhtml" lang="zh"><head><meta charset="utf-8"/><title>${escXml(ch.title)}</title></head>
<body><h1>${escXml(ch.title)}</h1>
${body}
</body></html>`)
    });
  });

  const modified = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  const opf = strToU8(`<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:${uid}</dc:identifier>
    <dc:title>${escXml(title)}</dc:title>
    <dc:language>zh</dc:language>
    <dc:creator>${escXml(author)}</dc:creator>
    <meta property="dcterms:modified">${modified}</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    ${items.join('\n    ')}
  </manifest>
  <spine>
    ${chapters.map((_, i) => `<itemref idref="chap-${i}"/>`).join('\n    ')}
  </spine>
</package>`);

  const nav = strToU8(`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="zh"><head><meta charset="utf-8"/><title>${escXml(title)}</title></head>
<body><nav epub:type="toc"><h1>${escXml(title)}</h1><ol>${navItems.join('')}</ol></nav></body></html>`);

  const entries: ZipEntry[] = [
    { name: 'mimetype', data: mime },
    { name: 'META-INF/container.xml', data: container },
    { name: 'OEBPS/content.opf', data: opf },
    { name: 'OEBPS/nav.xhtml', data: nav },
    ...chapterXhtml
  ];
  return new Blob([buildZip(entries)], { type: 'application/epub+zip' });
}
