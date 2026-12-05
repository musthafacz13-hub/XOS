/**
 * Dedicated A4 Memo PDF Exporter using jsPDF
 * Produces crisp white-paper A4 documents (210mm x 297mm, 20mm margins)
 * with headings, bold/italic inline styling, bullet lists, numbered lists,
 * natural multi-page flow, and subtle page numbers.
 */
import { jsPDF } from 'jspdf';
import { MemoInlineRun, parseMemoMarkdown } from '../utils/memoMarkdown';
import { formatHumanDate } from '../utils/formatters';

export interface MemoPdfInput {
  title: string;
  content: string;
  targetDate?: string | null;
}

const A4_WIDTH_MM = 210;
const A4_HEIGHT_MM = 297;
const MARGIN_LEFT_MM = 20;
const MARGIN_RIGHT_MM = 20;
const MARGIN_TOP_MM = 22;
const MARGIN_BOTTOM_MM = 22;
const USABLE_WIDTH_MM = A4_WIDTH_MM - MARGIN_LEFT_MM - MARGIN_RIGHT_MM;

const INK_PRIMARY: [number, number, number] = [29, 29, 31];
const INK_SECONDARY: [number, number, number] = [110, 110, 115];
const RULE_SUBTLE: [number, number, number] = [226, 228, 232];

function sanitizePdfText(value: unknown): string {
  const raw = value === null || value === undefined ? '' : String(value);
  return raw
    .replace(/\u20B9/g, 'INR ')
    .replace(/\u2026/g, '...')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/\u2022/g, '-')
    .replace(/[^\x20-\xFF\u2013\u2014\u20AC]/g, '');
}

function getFontStyle(bold: boolean, italic: boolean): 'normal' | 'bold' | 'italic' | 'bolditalic' {
  if (bold && italic) return 'bolditalic';
  if (bold) return 'bold';
  if (italic) return 'italic';
  return 'normal';
}

interface StyledToken {
  text: string;
  bold: boolean;
  italic: boolean;
}

function tokenizeRunsByParagraphLine(runs: MemoInlineRun[]): StyledToken[][] {
  const lines: StyledToken[][] = [[]];

  for (const run of runs) {
    const clean = sanitizePdfText(run.text);
    const segments = clean.split('\n');
    segments.forEach((seg, segIdx) => {
      if (segIdx > 0) {
        lines.push([]);
      }
      if (!seg) return;
      const parts = seg.match(/\S+\s*|\s+/g) || [seg];
      for (const part of parts) {
        lines[lines.length - 1].push({
          text: part,
          bold: run.bold,
          italic: run.italic
        });
      }
    });
  }

  return lines;
}

function layoutStyledLines(
  doc: jsPDF,
  runs: MemoInlineRun[],
  fontSizePt: number,
  maxWidthMm: number
): StyledToken[][] {
  doc.setFontSize(fontSizePt);
  const hardLines = tokenizeRunsByParagraphLine(runs);
  const wrappedLines: StyledToken[][] = [];

  for (const lineTokens of hardLines) {
    if (lineTokens.length === 0) {
      wrappedLines.push([]);
      continue;
    }

    let currentLine: StyledToken[] = [];
    let currentWidth = 0;

    for (const token of lineTokens) {
      doc.setFont('helvetica', getFontStyle(token.bold, token.italic));
      const tokenWidth = doc.getTextWidth(token.text);

      if (currentLine.length > 0 && currentWidth + tokenWidth > maxWidthMm && token.text.trim() !== '') {
        wrappedLines.push(currentLine);
        currentLine = [];
        currentWidth = 0;
      }

      // If single very long token exceeds maxWidth, fall back cleanly with splitTextToSize
      if (tokenWidth > maxWidthMm && currentLine.length === 0) {
        const chunks = doc.splitTextToSize(token.text, maxWidthMm) as string[];
        chunks.forEach((chunk, idx) => {
          if (idx > 0) {
            wrappedLines.push(currentLine);
            currentLine = [];
            currentWidth = 0;
          }
          doc.setFont('helvetica', getFontStyle(token.bold, token.italic));
          currentLine.push({ text: chunk, bold: token.bold, italic: token.italic });
          currentWidth += doc.getTextWidth(chunk);
        });
      } else {
        currentLine.push(token);
        currentWidth += tokenWidth;
      }
    }

    wrappedLines.push(currentLine);
  }

  return wrappedLines;
}

export function buildMemoPdfDocument(memo: MemoPdfInput): jsPDF {
  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4'
  });

  let cursorY = MARGIN_TOP_MM;
  const maxY = A4_HEIGHT_MM - MARGIN_BOTTOM_MM;

  const ensureSpace = (neededMm: number) => {
    if (cursorY + neededMm > maxY) {
      doc.addPage('a4', 'portrait');
      cursorY = MARGIN_TOP_MM;
    }
  };

  // Optional document date header line
  if (memo.targetDate && /^\d{4}-\d{2}-\d{2}$/.test(memo.targetDate)) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9.5);
    doc.setTextColor(...INK_SECONDARY);
    doc.text(sanitizePdfText(formatHumanDate(memo.targetDate)), MARGIN_LEFT_MM, cursorY);
    cursorY += 6.5;
  }

  // Document Title
  const safeTitle = sanitizePdfText((memo.title || '').trim() || 'Untitled Memo');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(20);
  doc.setTextColor(...INK_PRIMARY);
  const titleLines = doc.splitTextToSize(safeTitle, USABLE_WIDTH_MM) as string[];
  for (const tLine of titleLines) {
    ensureSpace(8.5);
    doc.text(tLine, MARGIN_LEFT_MM, cursorY);
    cursorY += 8.2;
  }

  // Subtle rule under memo header
  cursorY += 1.5;
  doc.setDrawColor(...RULE_SUBTLE);
  doc.setLineWidth(0.3);
  doc.line(MARGIN_LEFT_MM, cursorY, A4_WIDTH_MM - MARGIN_RIGHT_MM, cursorY);
  cursorY += 7.5;

  const drawWrappedTokenLines = (
    wrappedLines: StyledToken[][],
    startX: number,
    fontSizePt: number,
    lineHeightMm: number,
    color: [number, number, number] = INK_PRIMARY
  ) => {
    doc.setFontSize(fontSizePt);
    doc.setTextColor(...color);

    for (const line of wrappedLines) {
      ensureSpace(lineHeightMm);
      let x = startX;
      for (const token of line) {
        doc.setFont('helvetica', getFontStyle(token.bold, token.italic));
        doc.text(token.text, x, cursorY);
        x += doc.getTextWidth(token.text);
      }
      cursorY += lineHeightMm;
    }
  };

  const blocks = parseMemoMarkdown(memo.content || '');
  for (const block of blocks) {
    if (block.type === 'h1') {
      const wrapped = layoutStyledLines(doc, block.runs, 15, USABLE_WIDTH_MM);
      const neededHeight = Math.max(14, wrapped.length * 6.8 + 4);
      ensureSpace(neededHeight);
      if (cursorY > MARGIN_TOP_MM + 4) {
        cursorY += 2.5;
      }
      // Make heading runs bold by default
      const boldWrapped = wrapped.map(line =>
        line.map(tok => ({ ...tok, bold: true }))
      );
      drawWrappedTokenLines(boldWrapped, MARGIN_LEFT_MM, 15, 6.8);
      cursorY += 2.2;
      continue;
    }

    if (block.type === 'h2') {
      const wrapped = layoutStyledLines(doc, block.runs, 12.5, USABLE_WIDTH_MM);
      const neededHeight = Math.max(12, wrapped.length * 5.8 + 3);
      ensureSpace(neededHeight);
      if (cursorY > MARGIN_TOP_MM + 4) {
        cursorY += 2;
      }
      const boldWrapped = wrapped.map(line =>
        line.map(tok => ({ ...tok, bold: true }))
      );
      drawWrappedTokenLines(boldWrapped, MARGIN_LEFT_MM, 12.5, 5.8);
      cursorY += 1.6;
      continue;
    }

    if (block.type === 'p') {
      const wrapped = layoutStyledLines(doc, block.runs, 10.5, USABLE_WIDTH_MM);
      drawWrappedTokenLines(wrapped, MARGIN_LEFT_MM, 10.5, 5.4);
      cursorY += 2.8;
      continue;
    }

    if (block.type === 'ul' || block.type === 'ol') {
      const markerWidth = 6.5;
      const contentWidth = USABLE_WIDTH_MM - markerWidth;

      block.items.forEach((itemRuns, itemIdx) => {
        const wrapped = layoutStyledLines(doc, itemRuns, 10.5, contentWidth);
        const safeLines = wrapped.length > 0 ? wrapped : [[]];
        ensureSpace(5.4);

        const marker = block.type === 'ul' ? '-' : `${itemIdx + 1}.`;
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(10.5);
        doc.setTextColor(...INK_PRIMARY);
        doc.text(marker, MARGIN_LEFT_MM + 1.5, cursorY);

        drawWrappedTokenLines(safeLines, MARGIN_LEFT_MM + markerWidth, 10.5, 5.4);
        cursorY += 1.2;
      });
      cursorY += 2.2;
    }
  }

  // Page numbers in footer
  const totalPages = doc.getNumberOfPages();
  for (let p = 1; p <= totalPages; p += 1) {
    doc.setPage(p);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.setTextColor(...INK_SECONDARY);
    doc.text(
      `Page ${p} of ${totalPages}`,
      A4_WIDTH_MM - MARGIN_RIGHT_MM,
      A4_HEIGHT_MM - 10,
      { align: 'right' }
    );
  }

  return doc;
}

export function buildMemoPdfFilename(title: string): string {
  const slug = (title || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return `${slug || 'ovelis-memo'}.pdf`;
}

export function exportMemoToPDF(memo: MemoPdfInput): void {
  const doc = buildMemoPdfDocument(memo);
  doc.save(buildMemoPdfFilename(memo.title));
}
