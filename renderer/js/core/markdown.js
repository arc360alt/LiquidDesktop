// A small, safe Markdown renderer (for text written by other people, like an addon's store description).
// It only ever builds elements itself — no innerHTML, so HTML in the text shows as text. Links don't navigate:
// clicking one calls onLink(url) (web addresses only). Images aren't loaded (that would tell someone's server who's
// looking): they show as links.
//   # headings, paragraphs, **bold**, *italic*, ~~strike~~, `code`, ``` code blocks ```, - / 1. lists,
//   > quotes, --- rules, [text](https://…), bare https://… addresses
import { h } from './util.js';

const INLINE = /(`+)([^`][\s\S]*?)\1|\*\*(\S[\s\S]*?)\*\*|__(\S[\s\S]*?)__|\*(\S[\s\S]*?)\*|\b_(\S[\s\S]*?)_\b|~~(\S[\s\S]*?)~~|(!?)\[([^\]\n]*)\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"\n]*")?\s*\)|(https?:\/\/[^\s<>()]*[^\s<>().,;:!?'"*_~])/g;

const webUrl = (u) => { try { const x = new URL(u); return ['https:', 'http:'].includes(x.protocol) ? x.href : null; } catch { return null; } };

function link(text, url, onLink, image) {
  const href = webUrl(url);
  if (!href) return text;   // not a web address (javascript:, file:…): just its text
  return h('a.md-link', { title: href, tabindex: '0', role: 'link', onclick: (e) => { e.preventDefault(); onLink?.(href); }, onkeydown: (e) => { if (e.key === 'Enter') onLink?.(href); } },
    image ? `🖼 ${text || 'image'}` : text || href);
}

function inline(text, onLink, depth = 0) {
  if (depth > 4) return [text];
  const out = [];
  let last = 0;
  for (const m of text.matchAll(INLINE)) {
    if (m.index > last) out.push(text.slice(last, m.index));
    last = m.index + m[0].length;
    const sub = (s) => inline(s, onLink, depth + 1);
    if (m[1]) out.push(h('code', m[2]));
    else if (m[3] != null || m[4] != null) out.push(h('strong', sub(m[3] ?? m[4])));
    else if (m[5] != null || m[6] != null) out.push(h('em', sub(m[5] ?? m[6])));
    else if (m[7] != null) out.push(h('s', sub(m[7])));
    else if (m[10] != null) out.push(link(m[9], m[10], onLink, m[8] === '!'));
    else if (m[11]) out.push(link(m[11], m[11], onLink));
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/** Markdown text → an element. */
export function markdown(src, { onLink, depth = 0 } = {}) {
  const root = h('div.md');
  const lines = String(src || '').replace(/\r\n?/g, '\n').slice(0, 50000).split('\n');
  let para = [], list = null;
  const flush = () => {
    if (para.length) root.append(h('p', inline(para.join(' '), onLink)));
    para = [];
  };
  const endList = () => { list = null; };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    let m;
    if ((m = line.match(/^\s*(```|~~~)\s*([\w-]*)\s*$/))) {          // code block
      flush(); endList();
      const fence = m[1], code = [];
      while (++i < lines.length && !lines[i].trim().startsWith(fence)) code.push(lines[i]);
      root.append(h('pre', h('code', code.join('\n'))));
    } else if (!line.trim()) { flush(); endList(); }
    else if ((m = line.match(/^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/))) { flush(); endList(); root.append(h('h' + Math.min(6, m[1].length + 1), inline(m[2], onLink))); }
    else if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) { flush(); endList(); root.append(h('hr')); }
    else if ((m = line.match(/^\s{0,3}>\s?(.*)$/))) {
      flush(); endList();
      const q = [m[1]];
      while (i + 1 < lines.length && (m = lines[i + 1].match(/^\s{0,3}>\s?(.*)$/))) { q.push(m[1]); i++; }
      // (quotes in quotes: a few levels, then the rest as text)
      root.append(h('blockquote', depth < 4 ? [...markdown(q.join('\n'), { onLink, depth: depth + 1 }).childNodes] : h('p', q.join(' '))));
    } else if ((m = line.match(/^\s*([-*+]|\d{1,9}[.)])\s+(.*)$/))) {
      flush();
      const ordered = /\d/.test(m[1]);
      if (!list || list.ordered !== ordered) { list = { ordered, el: h(ordered ? 'ol' : 'ul') }; root.append(list.el); }
      list.el.append(h('li', inline(m[2], onLink)));
    } else if (list && /^\s{2,}\S/.test(line)) {                        // a list item's next line
      list.el.lastChild.append(' ', ...inline(line.trim(), onLink));
    } else { endList(); para.push(line.trim()); }
  }
  flush();
  return root;
}
