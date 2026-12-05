import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Bold,
  Calendar,
  Heading1,
  Heading2,
  Italic,
  List,
  ListOrdered,
  Pilcrow,
  Redo2,
  Undo2,
  X
} from 'lucide-react';
import { formatHumanDate } from '../../utils/formatters';
import {
  MemoInlineRun,
  countMemoWords,
  parseMemoMarkdown,
  renderMarkdownToElement,
  serializeElementToMarkdown
} from '../../utils/memoMarkdown';
import { MAX_NOTE_TITLE_LENGTH } from '../../utils/noteValidation';

export interface MemoDraftState {
  title: string;
  targetDate: string | null;
  content: string;
}

interface NoteEditorProps {
  draftKey: string;
  draft: MemoDraftState;
  autoFocusTitle?: boolean;
  disabled?: boolean;
  onChange: (next: MemoDraftState) => void;
}

type BlockFormat = 'p' | 'h1' | 'h2' | 'ul' | 'ol';

interface SelectionFormatState {
  block: BlockFormat;
  bold: boolean;
  italic: boolean;
}

const DEFAULT_SELECTION_FORMAT: SelectionFormatState = {
  block: 'p',
  bold: false,
  italic: false
};

function findEnclosingTag(node: Node | null, root: HTMLElement, tags: string[]): HTMLElement | null {
  let curr: Node | null = node;
  while (curr && curr !== root) {
    if (curr.nodeType === 1) {
      const el = curr as HTMLElement;
      if (tags.includes(el.tagName.toUpperCase())) {
        return el;
      }
    }
    curr = curr.parentNode;
  }
  return null;
}

function placeCaretAtEnd(el: HTMLElement): void {
  const selection = window.getSelection();
  if (!selection) return;
  const range = el.ownerDocument.createRange();
  range.selectNodeContents(el);
  range.collapse(false);
  selection.removeAllRanges();
  selection.addRange(range);
}

function renderInlineRunsJsx(runs: MemoInlineRun[], keyPrefix: string): React.ReactNode {
  return runs.map((run, idx) => {
    const parts = run.text.split('\n');
    const inner = parts.map((part, pIdx) => (
      <React.Fragment key={`${keyPrefix}-${idx}-${pIdx}`}>
        {pIdx > 0 && <br />}
        {part}
      </React.Fragment>
    ));

    if (run.bold && run.italic) {
      return (
        <strong key={`${keyPrefix}-${idx}`}>
          <em>{inner}</em>
        </strong>
      );
    }
    if (run.bold) {
      return <strong key={`${keyPrefix}-${idx}`}>{inner}</strong>;
    }
    if (run.italic) {
      return <em key={`${keyPrefix}-${idx}`}>{inner}</em>;
    }
    return <React.Fragment key={`${keyPrefix}-${idx}`}>{inner}</React.Fragment>;
  });
}

export const NoteEditor: React.FC<NoteEditorProps> = ({
  draftKey,
  draft,
  autoFocusTitle = false,
  disabled = false,
  onChange
}) => {
  const titleRef = useRef<HTMLTextAreaElement | null>(null);
  const editorRef = useRef<HTMLDivElement | null>(null);
  const latestDraftRef = useRef<MemoDraftState>(draft);
  latestDraftRef.current = draft;

  const historyRef = useRef<MemoDraftState[]>([draft]);
  const historyIdxRef = useRef<number>(0);
  const lastHistoryPushMsRef = useRef<number>(0);
  const hydratedKeyRef = useRef<string>('');
  const isApplyingHistoryRef = useRef<boolean>(false);

  const [historyTick, setHistoryTick] = useState(0);
  const [selectionState, setSelectionState] = useState<SelectionFormatState>(DEFAULT_SELECTION_FORMAT);
  const [showDatePicker, setShowDatePicker] = useState<boolean>(Boolean(draft.targetDate));
  const [isBodyEmpty, setIsBodyEmpty] = useState<boolean>(() => !draft.content.trim());

  // Keep date input visible when current note has a date, or allow toggling open
  useEffect(() => {
    setShowDatePicker(Boolean(draft.targetDate));
  }, [draftKey, draft.targetDate]);

  // Auto-resize document title textarea whenever text changes
  useEffect(() => {
    const el = titleRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [draft.title, draftKey]);

  // Hydrate contentEditable & reset undo/redo history ONLY when switching notes
  useEffect(() => {
    if (hydratedKeyRef.current === draftKey) return;
    hydratedKeyRef.current = draftKey;

    historyRef.current = [{ ...draft }];
    historyIdxRef.current = 0;
    lastHistoryPushMsRef.current = Date.now();
    setHistoryTick(t => t + 1);
    setSelectionState(DEFAULT_SELECTION_FORMAT);
    setIsBodyEmpty(!draft.content.trim());

    if (editorRef.current) {
      renderMarkdownToElement(editorRef.current, draft.content);
    }

    if (autoFocusTitle && titleRef.current) {
      requestAnimationFrame(() => {
        titleRef.current?.focus();
      });
    }
  }, [draftKey, draft, autoFocusTitle]);

  const pushHistory = useCallback((snapshot: MemoDraftState, forceDiscrete = false) => {
    const prev = historyRef.current[historyIdxRef.current];
    if (
      prev &&
      prev.title === snapshot.title &&
      prev.targetDate === snapshot.targetDate &&
      prev.content === snapshot.content
    ) {
      return;
    }

    const now = Date.now();
    const trimmed = historyRef.current.slice(0, historyIdxRef.current + 1);

    if (!forceDiscrete && trimmed.length > 1 && now - lastHistoryPushMsRef.current < 450) {
      trimmed[trimmed.length - 1] = { ...snapshot };
    } else {
      trimmed.push({ ...snapshot });
      if (trimmed.length > 80) {
        trimmed.shift();
      }
      lastHistoryPushMsRef.current = now;
    }

    historyRef.current = trimmed;
    historyIdxRef.current = trimmed.length - 1;
    setHistoryTick(t => t + 1);
  }, []);

  const refreshSelectionState = useCallback(() => {
    const editor = editorRef.current;
    if (!editor) return;
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return;
    const anchor = sel.anchorNode;
    if (!anchor || !editor.contains(anchor)) return;

    let block: BlockFormat = 'p';
    if (findEnclosingTag(anchor, editor, ['UL'])) {
      block = 'ul';
    } else if (findEnclosingTag(anchor, editor, ['OL'])) {
      block = 'ol';
    } else if (findEnclosingTag(anchor, editor, ['H1'])) {
      block = 'h1';
    } else if (findEnclosingTag(anchor, editor, ['H2', 'H3'])) {
      block = 'h2';
    }

    let bold = Boolean(findEnclosingTag(anchor, editor, ['STRONG', 'B']));
    let italic = Boolean(findEnclosingTag(anchor, editor, ['EM', 'I']));

    try {
      if (typeof document.queryCommandState === 'function') {
        bold = bold || document.queryCommandState('bold');
        italic = italic || document.queryCommandState('italic');
      }
    } catch {
      // Ignore queryCommandState exceptions in non-browser runners
    }

    setSelectionState({ block, bold, italic });
  }, []);

  useEffect(() => {
    const handler = () => refreshSelectionState();
    document.addEventListener('selectionchange', handler);
    return () => document.removeEventListener('selectionchange', handler);
  }, [refreshSelectionState]);

  const emitBodyChange = useCallback(
    (forceDiscrete = false) => {
      const editor = editorRef.current;
      if (!editor) return;
      const nextMd = serializeElementToMarkdown(editor);
      setIsBodyEmpty(!nextMd.trim());

      const nextDraft: MemoDraftState = {
        ...latestDraftRef.current,
        content: nextMd
      };
      latestDraftRef.current = nextDraft;
      pushHistory(nextDraft, forceDiscrete);
      onChange(nextDraft);
      refreshSelectionState();
    },
    [onChange, pushHistory, refreshSelectionState]
  );

  // Live Markdown shortcut helper on Space (# , ## , - , * , 1. )
  const tryApplyMarkdownShortcut = useCallback((): boolean => {
    const editor = editorRef.current;
    const sel = window.getSelection();
    if (!editor || !sel || sel.rangeCount === 0 || !sel.isCollapsed) return false;

    const anchor = sel.anchorNode;
    if (!anchor || !editor.contains(anchor)) return false;

    const blockEl = findEnclosingTag(anchor, editor, ['P', 'DIV']);
    if (!blockEl || blockEl.parentNode !== editor) return false;

    const text = (blockEl.textContent || '').replace(/\u00A0/g, ' ');
    let targetType: 'h1' | 'h2' | 'ul' | 'ol' | null = null;
    let remainder = '';

    if (/^#\s/.test(text)) {
      targetType = 'h1';
      remainder = text.replace(/^#\s/, '');
    } else if (/^##\s/.test(text)) {
      targetType = 'h2';
      remainder = text.replace(/^##\s/, '');
    } else if (/^[-*]\s/.test(text)) {
      targetType = 'ul';
      remainder = text.replace(/^[-*]\s/, '');
    } else if (/^1\.\s/.test(text)) {
      targetType = 'ol';
      remainder = text.replace(/^1\.\s/, '');
    }

    if (!targetType) return false;

    const doc = editor.ownerDocument;
    if (targetType === 'h1' || targetType === 'h2') {
      const heading = doc.createElement(targetType);
      if (remainder) {
        heading.appendChild(doc.createTextNode(remainder));
      } else {
        heading.appendChild(doc.createElement('br'));
      }
      editor.replaceChild(heading, blockEl);
      placeCaretAtEnd(heading);
      return true;
    }

    const listEl = doc.createElement(targetType);
    const li = doc.createElement('li');
    if (remainder) {
      li.appendChild(doc.createTextNode(remainder));
    } else {
      li.appendChild(doc.createElement('br'));
    }
    listEl.appendChild(li);
    editor.replaceChild(listEl, blockEl);
    placeCaretAtEnd(li);
    return true;
  }, []);

  const handleEditorInput = useCallback(() => {
    if (isApplyingHistoryRef.current) return;
    tryApplyMarkdownShortcut();
    emitBodyChange(false);
  }, [emitBodyChange, tryApplyMarkdownShortcut]);

  const applyUndo = useCallback(() => {
    if (disabled || historyIdxRef.current <= 0) return;
    historyIdxRef.current -= 1;
    const snap = historyRef.current[historyIdxRef.current];
    if (!snap) return;

    isApplyingHistoryRef.current = true;
    try {
      latestDraftRef.current = { ...snap };
      setIsBodyEmpty(!snap.content.trim());
      setShowDatePicker(Boolean(snap.targetDate));
      if (editorRef.current) {
        renderMarkdownToElement(editorRef.current, snap.content);
        placeCaretAtEnd(editorRef.current);
      }
      setHistoryTick(t => t + 1);
      onChange({ ...snap });
      refreshSelectionState();
    } finally {
      isApplyingHistoryRef.current = false;
    }
  }, [disabled, onChange, refreshSelectionState]);

  const applyRedo = useCallback(() => {
    if (disabled || historyIdxRef.current >= historyRef.current.length - 1) return;
    historyIdxRef.current += 1;
    const snap = historyRef.current[historyIdxRef.current];
    if (!snap) return;

    isApplyingHistoryRef.current = true;
    try {
      latestDraftRef.current = { ...snap };
      setIsBodyEmpty(!snap.content.trim());
      setShowDatePicker(Boolean(snap.targetDate));
      if (editorRef.current) {
        renderMarkdownToElement(editorRef.current, snap.content);
        placeCaretAtEnd(editorRef.current);
      }
      setHistoryTick(t => t + 1);
      onChange({ ...snap });
      refreshSelectionState();
    } finally {
      isApplyingHistoryRef.current = false;
    }
  }, [disabled, onChange, refreshSelectionState]);

  const ensureEditorFocus = useCallback(() => {
    const editor = editorRef.current;
    if (!editor) return;
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || !editor.contains(sel.anchorNode)) {
      editor.focus();
      placeCaretAtEnd(editor);
    }
  }, []);

  const applyInlineFormat = useCallback(
    (command: 'bold' | 'italic') => {
      if (disabled) return;
      ensureEditorFocus();
      try {
        document.execCommand(command, false);
      } catch {
        // Fallback no-op if execCommand unavailable
      }
      emitBodyChange(true);
    },
    [disabled, emitBodyChange, ensureEditorFocus]
  );

  const applyBlockStyle = useCallback(
    (target: 'p' | 'h1' | 'h2') => {
      if (disabled || !editorRef.current) return;
      ensureEditorFocus();
      const editor = editorRef.current;
      const sel = window.getSelection();
      const anchor = sel?.anchorNode || null;

      // If currently inside a list, toggle list off before formatting heading/paragraph
      const activeList = findEnclosingTag(anchor, editor, ['UL', 'OL']);
      if (activeList) {
        try {
          document.execCommand(activeList.tagName === 'UL' ? 'insertUnorderedList' : 'insertOrderedList', false);
        } catch {
          // Ignore
        }
      }

      let executed = false;
      try {
        executed = document.execCommand('formatBlock', false, target);
      } catch {
        executed = false;
      }

      // Deterministic DOM replacement fallback if browser ignored formatBlock
      if (!executed && sel && sel.rangeCount > 0) {
        const currentBlock = findEnclosingTag(sel.anchorNode, editor, ['P', 'DIV', 'H1', 'H2', 'H3']);
        if (currentBlock && currentBlock.parentNode === editor) {
          const nextEl = editor.ownerDocument.createElement(target);
          while (currentBlock.firstChild) {
            nextEl.appendChild(currentBlock.firstChild);
          }
          if (!nextEl.firstChild) {
            nextEl.appendChild(editor.ownerDocument.createElement('br'));
          }
          editor.replaceChild(nextEl, currentBlock);
          placeCaretAtEnd(nextEl);
        }
      }

      emitBodyChange(true);
    },
    [disabled, emitBodyChange, ensureEditorFocus]
  );

  const applyListFormat = useCallback(
    (kind: 'ul' | 'ol') => {
      if (disabled || !editorRef.current) return;
      ensureEditorFocus();
      try {
        document.execCommand(kind === 'ul' ? 'insertUnorderedList' : 'insertOrderedList', false);
      } catch {
        // Fallback create list item cleanly
        const editor = editorRef.current;
        const doc = editor.ownerDocument;
        const listEl = doc.createElement(kind);
        const li = doc.createElement('li');
        li.appendChild(doc.createElement('br'));
        listEl.appendChild(li);
        editor.appendChild(listEl);
        placeCaretAtEnd(li);
      }
      emitBodyChange(true);
    },
    [disabled, emitBodyChange, ensureEditorFocus]
  );

  const handleEditorKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (disabled) return;
      const mod = e.metaKey || e.ctrlKey;
      if (!mod) return;

      const key = e.key.toLowerCase();
      if (key === 'b') {
        e.preventDefault();
        applyInlineFormat('bold');
      } else if (key === 'i') {
        e.preventDefault();
        applyInlineFormat('italic');
      } else if (key === 'z' && !e.shiftKey) {
        e.preventDefault();
        applyUndo();
      } else if ((key === 'z' && e.shiftKey) || key === 'y') {
        e.preventDefault();
        applyRedo();
      }
    },
    [applyInlineFormat, applyRedo, applyUndo, disabled]
  );

  const handleEditorPaste = useCallback(
    (e: React.ClipboardEvent<HTMLDivElement>) => {
      if (disabled) return;
      e.preventDefault();
      const plain = e.clipboardData.getData('text/plain');
      if (!plain) return;

      const sel = window.getSelection();
      if (!sel || sel.rangeCount === 0) return;

      const range = sel.getRangeAt(0);
      range.deleteContents();
      const doc = e.currentTarget.ownerDocument;
      const lines = plain.replace(/\r\n?/g, '\n').split('\n');
      const frag = doc.createDocumentFragment();
      let lastNode: Node | null = null;

      lines.forEach((line, idx) => {
        if (idx > 0) {
          const br = doc.createElement('br');
          frag.appendChild(br);
          lastNode = br;
        }
        if (line) {
          const tn = doc.createTextNode(line);
          frag.appendChild(tn);
          lastNode = tn;
        }
      });

      range.insertNode(frag);
      if (lastNode) {
        const nextRange = doc.createRange();
        nextRange.setStartAfter(lastNode);
        nextRange.collapse(true);
        sel.removeAllRanges();
        sel.addRange(nextRange);
      }
      emitBodyChange(true);
    },
    [disabled, emitBodyChange]
  );

  const handleTitleChange = (nextTitle: string) => {
    const nextDraft: MemoDraftState = {
      ...latestDraftRef.current,
      title: nextTitle
    };
    latestDraftRef.current = nextDraft;
    pushHistory(nextDraft, false);
    onChange(nextDraft);
  };

  const handleDateChange = (nextDate: string) => {
    const normalized = /^\d{4}-\d{2}-\d{2}$/.test(nextDate) ? nextDate : null;
    const nextDraft: MemoDraftState = {
      ...latestDraftRef.current,
      targetDate: normalized
    };
    latestDraftRef.current = nextDraft;
    pushHistory(nextDraft, true);
    onChange(nextDraft);
  };

  const canUndo = useMemo(() => {
    void historyTick;
    return !disabled && historyIdxRef.current > 0;
  }, [disabled, historyTick]);

  const canRedo = useMemo(() => {
    void historyTick;
    return !disabled && historyIdxRef.current < historyRef.current.length - 1;
  }, [disabled, historyTick]);

  const wordCount = useMemo(() => countMemoWords(draft.content), [draft.content]);
  const printBlocks = useMemo(() => parseMemoMarkdown(draft.content), [draft.content]);

  const toolbarBtnClass = (active: boolean) =>
    `min-h-[44px] sm:min-h-[34px] px-2.5 inline-flex items-center justify-center gap-1 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0071e3] disabled:opacity-35 disabled:cursor-not-allowed ${
      active
        ? 'bg-[#e8f2ff] text-[#0071e3] ring-1 ring-[#0071e3]/25'
        : 'text-[#1d1d1f] hover:bg-black/[0.05]'
    }`;

  return (
    <div className="space-y-3">
      {/* Minimal Formatting Toolbar (Hidden on Print) */}
      <div
        role="toolbar"
        aria-label="Document formatting toolbar"
        className="print:hidden flex flex-wrap items-center justify-between gap-2 px-3 py-2 bg-white border border-black/[0.08] rounded-xl"
      >
        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            disabled={disabled}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => applyBlockStyle('p')}
            aria-pressed={selectionState.block === 'p'}
            title="Normal paragraph"
            className={toolbarBtnClass(selectionState.block === 'p')}
          >
            <Pilcrow className="w-3.5 h-3.5" />
            <span>Text</span>
          </button>

          <button
            type="button"
            disabled={disabled}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => applyBlockStyle('h1')}
            aria-pressed={selectionState.block === 'h1'}
            title="Heading 1"
            className={toolbarBtnClass(selectionState.block === 'h1')}
          >
            <Heading1 className="w-3.5 h-3.5" />
            <span>H1</span>
          </button>

          <button
            type="button"
            disabled={disabled}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => applyBlockStyle('h2')}
            aria-pressed={selectionState.block === 'h2'}
            title="Heading 2"
            className={toolbarBtnClass(selectionState.block === 'h2')}
          >
            <Heading2 className="w-3.5 h-3.5" />
            <span>H2</span>
          </button>

          <span className="h-5 w-px bg-black/[0.08] mx-1" aria-hidden="true" />

          <button
            type="button"
            disabled={disabled}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => applyInlineFormat('bold')}
            aria-pressed={selectionState.bold}
            aria-label="Bold"
            title="Bold (Ctrl/Cmd + B)"
            className={toolbarBtnClass(selectionState.bold)}
          >
            <Bold className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            disabled={disabled}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => applyInlineFormat('italic')}
            aria-pressed={selectionState.italic}
            aria-label="Italic"
            title="Italic (Ctrl/Cmd + I)"
            className={toolbarBtnClass(selectionState.italic)}
          >
            <Italic className="w-3.5 h-3.5" />
          </button>

          <span className="h-5 w-px bg-black/[0.08] mx-1" aria-hidden="true" />

          <button
            type="button"
            disabled={disabled}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => applyListFormat('ul')}
            aria-pressed={selectionState.block === 'ul'}
            aria-label="Bullet list"
            title="Bullet list"
            className={toolbarBtnClass(selectionState.block === 'ul')}
          >
            <List className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            disabled={disabled}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => applyListFormat('ol')}
            aria-pressed={selectionState.block === 'ol'}
            aria-label="Numbered list"
            title="Numbered list"
            className={toolbarBtnClass(selectionState.block === 'ol')}
          >
            <ListOrdered className="w-3.5 h-3.5" />
          </button>

          <span className="h-5 w-px bg-black/[0.08] mx-1" aria-hidden="true" />

          <button
            type="button"
            disabled={!canUndo}
            onMouseDown={(e) => e.preventDefault()}
            onClick={applyUndo}
            aria-label="Undo"
            title="Undo (Ctrl/Cmd + Z)"
            className={toolbarBtnClass(false)}
          >
            <Undo2 className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            disabled={!canRedo}
            onMouseDown={(e) => e.preventDefault()}
            onClick={applyRedo}
            aria-label="Redo"
            title="Redo (Ctrl/Cmd + Shift + Z)"
            className={toolbarBtnClass(false)}
          >
            <Redo2 className="w-3.5 h-3.5" />
          </button>
        </div>

        <span className="text-[11px] text-[#86868b] tabular-nums whitespace-nowrap px-1">
          {wordCount} {wordCount === 1 ? 'word' : 'words'}
        </span>
      </div>

      {/* Centered A4 Desk Canvas & White Paper Sheet */}
      <div className="print:hidden bg-[#f2f2f5] border border-black/[0.06] rounded-2xl p-2.5 sm:p-6 lg:p-8">
        <article
          aria-label="A4 Document Sheet"
          className="xos-a4-paper w-full max-w-[210mm] min-h-[62dvh] lg:min-h-[297mm] mx-auto bg-white border border-black/[0.08] shadow-[0_2px_20px_rgba(0,0,0,0.06)] px-5 py-6 sm:px-[16mm] sm:py-[15mm] lg:px-[22mm] lg:py-[20mm] text-[#1d1d1f]"
        >
          {/* Optional Document Date */}
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2 min-h-[32px]">
            {showDatePicker || draft.targetDate ? (
              <div className="inline-flex items-center gap-2">
                <Calendar className="w-3.5 h-3.5 text-[#86868b] shrink-0" />
                <input
                  type="date"
                  aria-label="Document date"
                  disabled={disabled}
                  value={draft.targetDate || ''}
                  onChange={(e) => handleDateChange(e.target.value)}
                  className="min-h-[36px] text-base md:text-sm text-[#6e6e73] bg-transparent border-0 focus:outline-none focus:text-[#1d1d1f] tabular-nums cursor-pointer"
                />
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => {
                    handleDateChange('');
                    setShowDatePicker(false);
                  }}
                  aria-label="Remove document date"
                  className="min-h-[32px] min-w-[32px] inline-flex items-center justify-center rounded-lg text-[#86868b] hover:text-[#1d1d1f] hover:bg-black/[0.04] cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            ) : (
              <button
                type="button"
                disabled={disabled}
                onClick={() => setShowDatePicker(true)}
                className="inline-flex items-center gap-1.5 min-h-[32px] px-2 -ml-2 rounded-lg text-xs text-[#86868b] hover:text-[#1d1d1f] hover:bg-black/[0.04] transition-colors cursor-pointer"
              >
                <Calendar className="w-3.5 h-3.5" />
                <span>Add date</span>
              </button>
            )}
          </div>

          {/* Document Title */}
          <textarea
            ref={titleRef}
            rows={1}
            maxLength={MAX_NOTE_TITLE_LENGTH}
            disabled={disabled}
            aria-label="Document title"
            placeholder="Document title"
            value={draft.title}
            onChange={(e) => handleTitleChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                editorRef.current?.focus();
              }
            }}
            className="w-full resize-none overflow-hidden bg-transparent border-0 p-0 text-[22px] sm:text-[28px] font-semibold tracking-[-0.025em] leading-[1.22] text-[#1d1d1f] placeholder:text-[#b4b4ba] focus:outline-none"
          />

          <div className="h-px bg-black/[0.08] my-4" />

          {/* Main Rich Writing Area */}
          <div
            ref={editorRef}
            role="textbox"
            aria-multiline="true"
            aria-label="Document body"
            contentEditable={!disabled}
            suppressContentEditableWarning
            data-empty={isBodyEmpty ? 'true' : 'false'}
            data-placeholder="Start writing your memo..."
            onInput={handleEditorInput}
            onKeyDown={handleEditorKeyDown}
            onPaste={handleEditorPaste}
            className="xos-memo-editor min-h-[42dvh] lg:min-h-[210mm] outline-none text-[#1d1d1f] break-words"
          />
        </article>
      </div>

      {/* Dedicated Clean Multi-Page Printable A4 View (Print Only) */}
      <article className="hidden print:block xos-memo-print-sheet text-[#111111]">
        {draft.targetDate && /^\d{4}-\d{2}-\d{2}$/.test(draft.targetDate) && (
          <p className="text-[11pt] text-[#666666] mb-2 tabular-nums">
            {formatHumanDate(draft.targetDate)}
          </p>
        )}
        <h1 className="text-[22pt] font-semibold leading-[1.2] tracking-[-0.02em] text-[#111111] mb-3 break-words">
          {draft.title.trim() || 'Untitled Memo'}
        </h1>
        <div className="h-px bg-[#d4d4d8] mb-5" />
        <div className="xos-memo-print-body">
          {printBlocks.map((block, bIdx) => {
            if (block.type === 'h1') {
              return (
                <h1 key={`print-h1-${bIdx}`}>
                  {renderInlineRunsJsx(block.runs, `ph1-${bIdx}`)}
                </h1>
              );
            }
            if (block.type === 'h2') {
              return (
                <h2 key={`print-h2-${bIdx}`}>
                  {renderInlineRunsJsx(block.runs, `ph2-${bIdx}`)}
                </h2>
              );
            }
            if (block.type === 'ul') {
              return (
                <ul key={`print-ul-${bIdx}`}>
                  {block.items.map((itemRuns, itemIdx) => (
                    <li key={`pul-${bIdx}-${itemIdx}`}>
                      {renderInlineRunsJsx(itemRuns, `pul-${bIdx}-${itemIdx}`)}
                    </li>
                  ))}
                </ul>
              );
            }
            if (block.type === 'ol') {
              return (
                <ol key={`print-ol-${bIdx}`}>
                  {block.items.map((itemRuns, itemIdx) => (
                    <li key={`pol-${bIdx}-${itemIdx}`}>
                      {renderInlineRunsJsx(itemRuns, `pol-${bIdx}-${itemIdx}`)}
                    </li>
                  ))}
                </ol>
              );
            }
            return (
              <p key={`print-p-${bIdx}`}>
                {renderInlineRunsJsx(block.runs, `pp-${bIdx}`)}
              </p>
            );
          })}
        </div>
      </article>
    </div>
  );
};
