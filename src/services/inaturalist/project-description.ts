/** @fileoverview Decode member HTML in one pass without building or walking a DOM. */
import { Tokenizer } from 'htmlparser2';

const blocks = new Set([
  'p',
  'div',
  'li',
  'blockquote',
  'section',
  'tr',
  'pre',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
]);

/** Preserve text and anchor destinations as inert text for subsequent blockquoting. */
export function projectDescription(html: string): string {
  const chunks: string[] = [];
  let tag = '';
  let hidden = '';
  let attribute = '';
  let href = '';
  let link = '';
  let boundary = false;
  function append(text: string) {
    if (hidden || !text) return;
    if (boundary && chunks.length && !text.startsWith('\n') && !chunks.at(-1)?.endsWith('\n'))
      chunks.push('\n');
    boundary = false;
    chunks.push(text);
  }
  function closeLink() {
    if (link) append(` (${link})`);
    link = '';
  }
  function open() {
    if (tag === 'script' || tag === 'style') hidden = tag;
    if (hidden) return;
    if (tag === 'br' || tag === 'hr') append('\n');
    if (blocks.has(tag)) boundary = true;
    if (tag === 'a') {
      closeLink();
      link = href;
    }
  }
  const tokenizer = new Tokenizer(
    { decodeEntities: true },
    {
      onopentagname(start, end) {
        tag = html.slice(start, end).toLowerCase();
        href = '';
      },
      onattribname(start, end) {
        attribute = html.slice(start, end).toLowerCase();
      },
      onattribdata(start, end) {
        if (attribute === 'href') href += html.slice(start, end);
      },
      onattribentity(codepoint) {
        if (attribute === 'href') href += String.fromCodePoint(codepoint);
      },
      onopentagend: open,
      onselfclosingtag() {
        open();
        if (tag === 'a') closeLink();
      },
      onclosetag(start, end) {
        const name = html.slice(start, end).toLowerCase();
        if (name === hidden) hidden = '';
        if (name === 'a') closeLink();
        if (blocks.has(name)) boundary = true;
      },
      ontext(start, end) {
        append(html.slice(start, end));
      },
      ontextentity(codepoint) {
        append(String.fromCodePoint(codepoint));
      },
      onend: closeLink,
      oncomment() {},
      onprocessinginstruction() {},
      ondeclaration() {},
      oncdata() {},
      onattribend() {},
    },
  );
  tokenizer.write(html);
  tokenizer.end();
  return chunks.join('');
}
