/**
 * A small markdown renderer for our own docs (skills, memory, guides, Linear
 * descriptions): headings, fences, lists, tables, quotes, inline code/bold/links.
 * Everything is escaped first, so the output is safe to bind with [innerHTML]
 * through the trusted-html pipe. Pure functions; no DOM except markDom().
 */
import { esc } from './util';

/**
 * Where a document's relative URLs point. Without one (the default), images aren't
 * shown and relative links are inert. Explore passes one so `![](img.png)` loads
 * the file and `[x](other.md)` opens it. Return null to leave a URL inert.
 */
export interface MdUrls {
  image(src: string): string | null;
  link(href: string): string | null;
  /**
   * Where an Obsidian-style [[wikilink]] goes (target without #heading), or null for one
   * that points at no note (shown as a broken link). Without it they stay plain text.
   */
  wiki?(target: string, heading: string | null): string | null;
}

export function inlineMd(s: string, urls?: MdUrls): string {
  // Links may be written [text](url) or, as Linear does, [text](<url>). Relative links
  // (to another file in the same repo) keep their text and show the path on hover.
  // Bare http(s) URLs and <https://...> autolinks become links too.
  // Bracketed text stops at the next "[" and is bounded ({…,1000}): otherwise a run of unclosed "["
  // or "![" scans to the end from each one, and text from others (PR comments) could take seconds.
  const re = /!\[([^[\]]{0,1000})\]\(<?([^)\s>]+)>?(?:\s+"[^"]*")?\)|`([^`]+)`|\*\*([^*]+)\*\*|\[([^[\]]{1,1000})\]\(<?(https?:[^)\s>]+)>?\)|(!?)\[\[([^[\]]{1,1000})\]\]|\[([^[\]]{1,1000})\]\(([^)\s:]+)\)|<(https?:\/\/[^\s>]{1,2000})>|\bhttps?:\/\/[^\s<>"'`]+/g;
  let out = '', last = 0, m: RegExpExecArray | null;
  while ((m = re.exec(s))) {
    if (m[2] != null && !urls) { re.lastIndex = m.index + 1; continue; } // no image support: read on as text
    out += esc(s.slice(last, m.index));
    if (m[2] != null) {
      const src = /^https?:/.test(m[2]) ? m[2] : urls!.image(m[2]);
      out += src ? '<img src="' + esc(src) + '" alt="' + esc(m[1]) + '" loading="lazy">' : esc(m[0]);
    }
    else if (m[3] != null) out += '<code>' + esc(m[3]) + '</code>';
    else if (m[4] != null) out += '<b>' + inlineMd(m[4], urls) + '</b>'; // **[link](url)**, **`code`** render inside
    else if (m[5] != null) out += '<a href="' + esc(m[6]) + '" target="_blank" rel="noopener">' + esc(m[5]) + '</a>';
    else if (m[9] != null) {
      const href = urls?.link(m[10]);
      out += href ? '<a href="' + esc(href) + '" data-rel="' + esc(m[10]) + '">' + esc(m[9]) + '</a>'
        : '<span class="rl" title="' + esc(m[10]) + '">' + esc(m[9]) + '</span>';
    }
    else if (m[8] != null) out += wikiLink(m[8], m[7] === '!', urls);
    else {
      // A bare URL ends before trailing sentence punctuation: "see http://x/y." links http://x/y.
      const url = m[11] ?? trimUrl(m[0]);
      if (m[11] == null) re.lastIndex = m.index + url.length;
      out += '<a href="' + esc(url) + '" target="_blank" rel="noopener">' + esc(url) + '</a>';
    }
    last = re.lastIndex;
  }
  return out + esc(s.slice(last));
}

/**
 * Drop sentence punctuation after a bare URL, and a closing ) or ] only when it has no
 * opening partner in the URL: "(see https://x.io/a)" ends at /a, but
 * https://en.wikipedia.org/wiki/Function_(mathematics) and http://[::1] stay whole.
 */
function trimUrl(url: string): string {
  const count = (c: string) => url.split(c).length - 1;
  for (;;) {
    const c = url.slice(-1);
    if (/[.,;:!?'"*]/.test(c) || (c === ')' && count(')') > count('(')) || (c === ']' && count(']') > count('['))) url = url.slice(0, -1);
    else return url;
  }
}

/** [[target#heading|alias]] (or ![[file.png]], an embed) as a link, an image, a broken link or plain text. */
function wikiLink(inner: string, embed: boolean, urls?: MdUrls): string {
  const bar = inner.indexOf('|');
  const ref = (bar >= 0 ? inner.slice(0, bar) : inner).trim();
  const alias = bar >= 0 ? inner.slice(bar + 1).trim() : '';
  const hash = ref.indexOf('#');
  const target = (hash >= 0 ? ref.slice(0, hash) : ref).trim();
  const heading = hash >= 0 ? ref.slice(hash + 1).trim() : null;
  const text = alias || (target ? target.split('/').pop()! + (heading ? ' › ' + heading : '') : heading || '');
  if (embed && /\.(png|jpe?g|gif|webp|svg)$/i.test(target) && urls) {
    const src = urls.image(target);
    if (src) return '<img src="' + esc(src) + '" alt="' + esc(alias || target) + '" loading="lazy">';
  }
  if (!urls?.wiki) return '<span class="wl">' + esc(inner) + '</span>';
  const href = urls.wiki(target, heading);
  return href ? '<a class="wl-a" href="' + esc(href) + '" data-wiki="' + esc(target) + '">' + esc(text) + '</a>'
    : '<span class="wl-missing" title="No note called ' + esc(target) + ' yet">' + esc(text) + '</span>';
}

export function mdSlug(s: string): string {
  return String(s).toLowerCase().replace(/[`*_[\]()]/g, '').replace(/[^a-z0-9\s-]/g, '').trim().replace(/\s+/g, '-');
}

export function renderMd(md: string | null | undefined, urls?: MdUrls): string {
  const lines = String(md || '').replace(/\r/g, '').replace(/^---\n[\s\S]*?\n---\n?/, '').split('\n');
  let html = '', i = 0;
  const isBlockStart = (l: string) => /^(#{1,6}\s|```|~~~|\s*[-*+]\s|\s*\d+[.)]\s|>|\|)/.test(l);
  while (i < lines.length) {
    const l = lines[i];
    if (!l.trim()) { i++; continue; }
    const h = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(l);
    if (h) {
      const lvl = Math.min(6, h[1].length + 1);
      html += `<h${lvl} data-sec="${esc(mdSlug(h[2]))}">${inlineMd(h[2], urls)}</h${lvl}>`;
      i++; continue;
    }
    if (/^\s*(```|~~~)/.test(l)) {
      const fence: string[] = [];
      let j = i + 1;
      while (j < lines.length && !/^\s*(```|~~~)/.test(lines[j])) fence.push(lines[j++]);
      html += '<pre><code>' + esc(fence.join('\n')) + '</code></pre>';
      i = j + 1; continue;
    }
    if (/^\|/.test(l)) {
      const rows: string[] = [];
      while (i < lines.length && /^\|/.test(lines[i])) rows.push(lines[i++]);
      html += '<table>' + rows.filter((r) => !/^\|[\s:|-]+\|?\s*$/.test(r)).map((r, ri) => {
        const cells = r.replace(/^\||\|\s*$/g, '').split('|');
        const tag = ri ? 'td' : 'th';
        return '<tr>' + cells.map((c) => `<${tag}>${inlineMd(c.trim(), urls)}</${tag}>`).join('') + '</tr>';
      }).join('') + '</table>';
      continue;
    }
    if (/^\s*([-*+]|\d+[.)])\s/.test(l)) {
      const ordered = /^\s*\d/.test(l);
      const items: string[] = [];
      while (i < lines.length && (/^\s*([-*+]|\d+[.)])\s/.test(lines[i]) || (/^\s{2,}\S/.test(lines[i]) && items.length))) {
        const item = /^\s*([-*+]|\d+[.)])\s+(.*)$/.exec(lines[i]);
        if (item) items.push(item[2]); else items[items.length - 1] += ' ' + lines[i].trim();
        i++;
      }
      const t = ordered ? 'ol' : 'ul';
      html += `<${t}>` + items.map((x) => '<li>' + inlineMd(x, urls) + '</li>').join('') + `</${t}>`;
      continue;
    }
    if (/^>/.test(l)) {
      const q: string[] = [];
      while (i < lines.length && /^>/.test(lines[i])) q.push(lines[i++].replace(/^>\s?/, ''));
      html += '<blockquote>' + inlineMd(q.join(' '), urls) + '</blockquote>';
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && lines[i].trim() && !isBlockStart(lines[i])) para.push(lines[i++]);
    if (!para.length) para.push(lines[i++]);
    html += '<p>' + inlineMd(para.join(' '), urls) + '</p>';
  }
  return html;
}

/** An inline-code span that's a markdown file's path: ~/x.md, C:/x.md, docs/x.md, HANDOFF.md. No spaces, nothing that isn't a path. */
const MD_PATH = /^(?:~[\\/]|[A-Za-z]:[\\/]|\.{0,2}[\\/])?[^\s"'`|*?<>:]+\.(?:md|markdown)$/i;
const UNESC: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'" };

/**
 * Mark inline `code` naming a markdown file in rendered HTML (from renderMd) as something to open:
 * class md-path and the path in data-md-path. Fenced blocks are left alone. The run page opens
 * them in its viewer; the text is already escaped, so it's safe in the attribute as it is.
 */
export function linkMdPaths(html: string): string {
  return html.replace(/(?<!<pre>)<code>([^<]+)<\/code>/g, (whole, text: string) => {
    const plain = text.replace(/&(?:amp|lt|gt|quot|#39);/g, (e) => UNESC[e]);
    return MD_PATH.test(plain)
      ? '<code class="md-path" role="button" tabindex="0" title="Open ' + text + '" data-md-path="' + text + '">' + text + '</code>'
      : whole;
  });
}

function termRe(terms: string[], flags: string): RegExp {
  return new RegExp('\\b(' + terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')[a-z0-9]*', flags);
}

/** Escape text and wrap query-term matches (word starts) in <mark>. */
export function markTerms(text: string | null | undefined, terms?: string[] | null): string {
  const t = String(text || '');
  if (!terms || !terms.length) return esc(t);
  const re = termRe(terms, 'gi');
  let out = '', last = 0, m: RegExpExecArray | null;
  while ((m = re.exec(t))) {
    out += esc(t.slice(last, m.index)) + '<mark>' + esc(m[0]) + '</mark>';
    last = re.lastIndex;
    if (m[0] === '') re.lastIndex++;
  }
  return out + esc(t.slice(last));
}

/** Highlight terms inside already-rendered DOM (text nodes only). */
export function markDom(root: HTMLElement, terms?: string[] | null): void {
  if (!terms || !terms.length) return;
  const re = termRe(terms, 'i');
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  let n: Node | null;
  while ((n = walker.nextNode())) {
    const tn = n as Text;
    if (re.test(tn.nodeValue || '') && !(tn.parentElement && tn.parentElement.closest('mark'))) nodes.push(tn);
  }
  nodes.slice(0, 400).forEach((node) => {
    const span = document.createElement('span');
    span.innerHTML = markTerms(node.nodeValue, terms);
    node.parentNode?.replaceChild(span, node);
  });
}
