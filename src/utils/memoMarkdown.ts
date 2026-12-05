/**
 * Safe Markdown AST Parser, DOM Builder, Serializer & Print Helpers for OVELIS Memos
 *
 * Security:
 * - Zero raw HTML string injection or unescaped DOM HTML parsing.
 * - DOM hydration builds elements exclusively with document.createElement & document.createTextNode.
 * - Supported features: headings (H1, H2), paragraphs, bold (**text**), italic (*text*),
 *   bullet lists (- item), and numbered lists (1. item).
 */

export type MemoInlineRun = {
  text: string;
  bold: boolean;
  italic: boolean;
};

export type MemoBlock =
  | { type: 'h1'; runs: MemoInlineRun[] }
  | { type: 'h2'; runs: MemoInlineRun[] }
  | { type: 'p'; runs: MemoInlineRun[] }
  | { type: 'ul'; items: MemoInlineRun[][] }
  | { type: 'ol'; items: MemoInlineRun[][] };

export function parseInlineMarkdown(input: string): MemoInlineRun[] {
  if (!input) return [{ text: '', bold: false, italic: false }];

  const runs: MemoInlineRun[] = [];
  let i = 0;
  let plainBuf = '';

  const flushPlain = () => {
    if (plainBuf) {
      runs.push({ text: plainBuf, bold: false, italic: false });
      plainBuf = '';
    }
  };

  while (i < input.length) {
    if (input.startsWith('***', i) || input.startsWith('___', i)) {
      const marker = input.slice(i, i + 3);
      const closeIdx = input.indexOf(marker, i + 3);
      if (closeIdx > i + 3) {
        flushPlain();
        runs.push({ text: input.slice(i + 3, closeIdx), bold: true, italic: true });
        i = closeIdx + 3;
        continue;
      }
    }

    if (input.startsWith('**', i) || input.startsWith('__', i)) {
      const marker = input.slice(i, i + 2);
      const closeIdx = input.indexOf(marker, i + 2);
      if (closeIdx > i + 2) {
        flushPlain();
        // Support nested *italic* inside **bold**
        const inner = input.slice(i + 2, closeIdx);
        const nestedItalicMatch = inner.match(/^\*([^*]+)\*$/);
        if (nestedItalicMatch) {
          runs.push({ text: nestedItalicMatch[1], bold: true, italic: true });
        } else {
          runs.push({ text: inner, bold: true, italic: false });
        }
        i = closeIdx + 2;
        continue;
      }
    }

    if (input[i] === '*' || input[i] === '_') {
      const marker = input[i];
      const nextChar = input[i + 1];
      if (nextChar && nextChar !== ' ' && nextChar !== marker) {
        const closeIdx = input.indexOf(marker, i + 1);
        if (closeIdx > i + 1 && input[closeIdx - 1] !== ' ') {
          flushPlain();
          runs.push({ text: input.slice(i + 1, closeIdx), bold: false, italic: true });
          i = closeIdx + 1;
          continue;
        }
      }
    }

    plainBuf += input[i];
    i += 1;
  }

  flushPlain();
  return runs.length > 0 ? runs : [{ text: '', bold: false, italic: false }];
}

export function parseMemoMarkdown(markdown: string): MemoBlock[] {
  const normalized = (markdown || '').replace(/\r\n?/g, '\n');
  if (!normalized.trim()) {
    return [];
  }

  const lines = normalized.split('\n');
  const blocks: MemoBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // Heading 1 (# Title)
    const h1Match = trimmed.match(/^#\s+(.+)$/);
    if (h1Match) {
      blocks.push({ type: 'h1', runs: parseInlineMarkdown(h1Match[1].trim()) });
      i += 1;
      continue;
    }

    // Heading 2 (## / ### Subheading)
    const h2Match = trimmed.match(/^#{2,6}\s+(.+)$/);
    if (h2Match) {
      blocks.push({ type: 'h2', runs: parseInlineMarkdown(h2Match[1].trim()) });
      i += 1;
      continue;
    }

    // Bullet list (- item or * item)
    if (/^[-*•]\s+/.test(trimmed)) {
      const items: MemoInlineRun[][] = [];
      while (i < lines.length) {
        const cur = lines[i].trim();
        const m = cur.match(/^[-*•]\s+(.*)$/);
        if (!m) break;
        items.push(parseInlineMarkdown(m[1]));
        i += 1;
      }
      blocks.push({ type: 'ul', items });
      continue;
    }

    // Numbered list (1. item)
    if (/^\d+[.)]\s+/.test(trimmed)) {
      const items: MemoInlineRun[][] = [];
      while (i < lines.length) {
        const cur = lines[i].trim();
        const m = cur.match(/^\d+[.)]\s+(.*)$/);
        if (!m) break;
        items.push(parseInlineMarkdown(m[1]));
        i += 1;
      }
      blocks.push({ type: 'ol', items });
      continue;
    }

    // Paragraph (join contiguous non-empty, non-heading, non-list lines with newline/space)
    const paraLines: string[] = [];
    while (i < lines.length) {
      const cur = lines[i];
      const curTrim = cur.trim();
      if (
        !curTrim ||
        /^#{1,6}\s+/.test(curTrim) ||
        /^[-*•]\s+/.test(curTrim) ||
        /^\d+[.)]\s+/.test(curTrim)
      ) {
        break;
      }
      paraLines.push(cur);
      i += 1;
    }

    if (paraLines.length > 0) {
      blocks.push({
        type: 'p',
        runs: parseInlineMarkdown(paraLines.join('\n'))
      });
    }
  }

  return blocks;
}

function appendInlineRunsToElement(doc: Document, parent: HTMLElement, runs: MemoInlineRun[]): void {
  const hasNonEmptyText = runs.some(r => r.text.length > 0);
  if (!hasNonEmptyText) {
    parent.appendChild(doc.createElement('br'));
    return;
  }

  for (const run of runs) {
    if (!run.text) continue;
    const parts = run.text.split('\n');
    parts.forEach((part, idx) => {
      if (idx > 0) {
        parent.appendChild(doc.createElement('br'));
      }
      if (!part) return;
      const textNode = doc.createTextNode(part);
      if (run.bold && run.italic) {
        const strong = doc.createElement('strong');
        const em = doc.createElement('em');
        em.appendChild(textNode);
        strong.appendChild(em);
        parent.appendChild(strong);
      } else if (run.bold) {
        const strong = doc.createElement('strong');
        strong.appendChild(textNode);
        parent.appendChild(strong);
      } else if (run.italic) {
        const em = doc.createElement('em');
        em.appendChild(textNode);
        parent.appendChild(em);
      } else {
        parent.appendChild(textNode);
      }
    });
  }
}

/**
 * Safely renders Markdown AST directly into a contentEditable DOM element
 * via DOM node construction (no raw HTML injection).
 */
export function renderMarkdownToElement(container: HTMLElement, markdown: string): void {
  const doc = container.ownerDocument;
  while (container.firstChild) {
    container.removeChild(container.firstChild);
  }

  const blocks = parseMemoMarkdown(markdown);
  if (blocks.length === 0) {
    const p = doc.createElement('p');
    p.appendChild(doc.createElement('br'));
    container.appendChild(p);
    return;
  }

  for (const block of blocks) {
    if (block.type === 'h1' || block.type === 'h2' || block.type === 'p') {
      const el = doc.createElement(block.type);
      appendInlineRunsToElement(doc, el, block.runs);
      container.appendChild(el);
    } else if (block.type === 'ul' || block.type === 'ol') {
      const listEl = doc.createElement(block.type);
      for (const itemRuns of block.items) {
        const li = doc.createElement('li');
        appendInlineRunsToElement(doc, li, itemRuns);
        listEl.appendChild(li);
      }
      container.appendChild(listEl);
    }
  }
}

function escapeMarkdownText(text: string): string {
  // Keep readable plain text intact without escaping normal prose characters
  return text.replace(/\u00A0/g, ' ');
}

function serializeInlineNodes(node: Node, activeBold = false, activeItalic = false): string {
  if (node.nodeType === 3) {
    const raw = escapeMarkdownText(node.textContent || '');
    if (!raw) return '';
    // Preserve leading/trailing whitespace outside markers so markdown **word** doesn't break
    const leadingMatch = raw.match(/^(\s*)(.*?)(\s*)$/s);
    if (!leadingMatch) return raw;
    const [, lead, core, trail] = leadingMatch;
    if (!core) return raw;
    if (activeBold && activeItalic) return `${lead}***${core}***${trail}`;
    if (activeBold) return `${lead}**${core}**${trail}`;
    if (activeItalic) return `${lead}*${core}*${trail}`;
    return raw;
  }

  if (node.nodeType !== 1) return '';
  const el = node as HTMLElement;
  const tag = el.tagName.toUpperCase();

  if (tag === 'BR') return '\n';

  let nextBold = activeBold;
  let nextItalic = activeItalic;

  if (tag === 'STRONG' || tag === 'B') nextBold = true;
  if (tag === 'EM' || tag === 'I') nextItalic = true;

  const fontWeight = el.style?.fontWeight || '';
  if (fontWeight === 'bold' || Number(fontWeight) >= 600) nextBold = true;
  if (el.style?.fontStyle === 'italic') nextItalic = true;

  let out = '';
  el.childNodes.forEach((child) => {
    out += serializeInlineNodes(child, nextBold, nextItalic);
  });
  return out;
}

function cleanBlockText(raw: string): string {
  return raw
    .replace(/\u200B/g, '')
    .replace(/\n+$/g, '')
    .replace(/^\n+/g, '')
    .trimEnd();
}

/**
 * Serializes a contentEditable container's DOM nodes back into normalized Markdown.
 */
export function serializeElementToMarkdown(container: HTMLElement): string {
  const outputBlocks: string[] = [];
  let orphanInlineBuffer = '';

  const flushOrphanBuffer = () => {
    const cleaned = cleanBlockText(orphanInlineBuffer);
    if (cleaned.trim()) {
      outputBlocks.push(cleaned);
    }
    orphanInlineBuffer = '';
  };

  container.childNodes.forEach((node) => {
    if (node.nodeType === 3) {
      orphanInlineBuffer += serializeInlineNodes(node);
      return;
    }

    if (node.nodeType !== 1) return;
    const el = node as HTMLElement;
    const tag = el.tagName.toUpperCase();

    if (tag === 'STRONG' || tag === 'B' || tag === 'EM' || tag === 'I' || tag === 'SPAN' || tag === 'BR') {
      orphanInlineBuffer += serializeInlineNodes(el);
      return;
    }

    flushOrphanBuffer();

    if (tag === 'H1') {
      const text = cleanBlockText(serializeInlineNodes(el)).trim();
      if (text) outputBlocks.push(`# ${text}`);
      return;
    }

    if (tag === 'H2' || tag === 'H3' || tag === 'H4') {
      const text = cleanBlockText(serializeInlineNodes(el)).trim();
      if (text) outputBlocks.push(`## ${text}`);
      return;
    }

    if (tag === 'UL') {
      const lines: string[] = [];
      el.childNodes.forEach((child) => {
        if (child.nodeType === 1 && (child as HTMLElement).tagName.toUpperCase() === 'LI') {
          const itemText = cleanBlockText(serializeInlineNodes(child)).replace(/\n+/g, ' ').trim();
          lines.push(`- ${itemText}`);
        }
      });
      if (lines.length > 0) outputBlocks.push(lines.join('\n'));
      return;
    }

    if (tag === 'OL') {
      const lines: string[] = [];
      let index = 1;
      el.childNodes.forEach((child) => {
        if (child.nodeType === 1 && (child as HTMLElement).tagName.toUpperCase() === 'LI') {
          const itemText = cleanBlockText(serializeInlineNodes(child)).replace(/\n+/g, ' ').trim();
          lines.push(`${index}. ${itemText}`);
          index += 1;
        }
      });
      if (lines.length > 0) outputBlocks.push(lines.join('\n'));
      return;
    }

    // P, DIV, BLOCKQUOTE, etc.
    const nestedLists = el.querySelectorAll(':scope > ul, :scope > ol');
    if (nestedLists.length > 0) {
      // Recurse cleanly if browser wrapped lists inside a div
      const innerMd = serializeElementToMarkdown(el);
      if (innerMd) outputBlocks.push(innerMd);
      return;
    }

    const text = cleanBlockText(serializeInlineNodes(el));
    if (text.trim()) {
      outputBlocks.push(text);
    }
  });

  flushOrphanBuffer();
  return outputBlocks.join('\n\n').trim();
}

/**
 * Converts Markdown memo text into clean plain text for sidebar excerpts and word counts.
 */
export function extractPlainTextFromMarkdown(markdown: string): string {
  const blocks = parseMemoMarkdown(markdown);
  if (blocks.length === 0) return '';

  return blocks
    .map((block) => {
      if (block.type === 'ul' || block.type === 'ol') {
        return block.items
          .map(runs => runs.map(r => r.text).join(''))
          .filter(Boolean)
          .join(' · ');
      }
      return block.runs.map(r => r.text).join('');
    })
    .filter(Boolean)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function countMemoWords(markdown: string): number {
  const plain = extractPlainTextFromMarkdown(markdown);
  if (!plain) return 0;
  return plain.split(/\s+/).filter(Boolean).length;
}
