import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Calendar, X } from 'lucide-react';
import { formatHumanDate } from '../../utils/formatters';
import { MemoInlineRun, parseMemoMarkdown } from '../../utils/memoMarkdown';
import { MAX_NOTE_CONTENT_LENGTH, MAX_NOTE_TITLE_LENGTH } from '../../utils/noteValidation';

export interface MemoDraftState {
  title: string;
  targetDate: string | null;
  content: string;
}

interface NoteEditorProps {
  draftKey: string;
  draft: MemoDraftState;
  autoFocusTitle?: boolean;
  focusTitleSignal?: number;
  disabled?: boolean;
  readOnly?: boolean;
  updatedAtLabel?: string | null;
  onChange: (next: MemoDraftState) => void;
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
  focusTitleSignal = 0,
  disabled = false,
  readOnly = false,
  updatedAtLabel = null,
  onChange
}) => {
  const titleRef = useRef<HTMLTextAreaElement | null>(null);
  const bodyRef = useRef<HTMLTextAreaElement | null>(null);
  const [showDatePicker, setShowDatePicker] = useState<boolean>(Boolean(draft.targetDate));

  useEffect(() => {
    setShowDatePicker(Boolean(draft.targetDate));
  }, [draftKey, draft.targetDate]);

  useEffect(() => {
    const el = titleRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [draft.title, draftKey]);

  useEffect(() => {
    if ((autoFocusTitle || focusTitleSignal > 0) && titleRef.current) {
      requestAnimationFrame(() => {
        titleRef.current?.focus();
      });
    }
  }, [draftKey, autoFocusTitle, focusTitleSignal]);

  const isLocked = disabled || readOnly;

  const handleTitleChange = (nextTitle: string) => {
    if (isLocked) return;
    onChange({
      ...draft,
      title: nextTitle
    });
  };

  const handleContentChange = (nextContent: string) => {
    if (isLocked) return;
    onChange({
      ...draft,
      content: nextContent
    });
  };

  const handleDateChange = (nextDate: string) => {
    if (isLocked) return;
    const normalized = /^\d{4}-\d{2}-\d{2}$/.test(nextDate) ? nextDate : null;
    onChange({
      ...draft,
      targetDate: normalized
    });
  };

  const printBlocks = useMemo(() => parseMemoMarkdown(draft.content), [draft.content]);

  return (
    <>
      {/* Clean White Paper Writing Surface (Hidden on Print) */}
      <article
        aria-label="Note paper editor"
        className="print:hidden w-full max-w-3xl mx-auto bg-white border border-black/[0.08] rounded-2xl px-5 py-6 sm:px-10 sm:py-9 text-[#1d1d1f]"
      >
        {/* Subtle Optional Date & Timestamp Metadata */}
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 min-h-[28px]">
          {showDatePicker || draft.targetDate ? (
            <div className="inline-flex items-center gap-2">
              <Calendar className="w-3.5 h-3.5 text-[#86868b] shrink-0" />
              <input
                type="date"
                aria-label="Note date"
                disabled={isLocked}
                value={draft.targetDate || ''}
                onChange={(e) => handleDateChange(e.target.value)}
                className="min-h-[36px] text-base md:text-xs text-[#6e6e73] bg-transparent border-0 focus:outline-none focus:text-[#1d1d1f] tabular-nums cursor-pointer disabled:cursor-not-allowed disabled:opacity-60"
              />
              <button
                type="button"
                disabled={isLocked}
                onClick={() => {
                  handleDateChange('');
                  setShowDatePicker(false);
                }}
                aria-label="Remove note date"
                className="min-h-[32px] min-w-[32px] inline-flex items-center justify-center rounded-lg text-[#86868b] hover:text-[#1d1d1f] hover:bg-black/[0.04] cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          ) : (
            <button
              type="button"
              disabled={isLocked}
              onClick={() => setShowDatePicker(true)}
              className="inline-flex items-center gap-1.5 min-h-[32px] px-2 -ml-2 rounded-lg text-xs text-[#86868b] hover:text-[#1d1d1f] hover:bg-black/[0.04] transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <Calendar className="w-3.5 h-3.5" />
              <span>Add date</span>
            </button>
          )}

          {updatedAtLabel && (
            <span className="text-xs text-[#86868b] tabular-nums">
              {updatedAtLabel}
            </span>
          )}
        </div>

        {/* Title Input at Top */}
        <textarea
          ref={titleRef}
          rows={1}
          maxLength={MAX_NOTE_TITLE_LENGTH}
          disabled={disabled}
          readOnly={readOnly}
          aria-label="Note title"
          placeholder="Note title"
          value={draft.title}
          onChange={(e) => handleTitleChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              bodyRef.current?.focus();
            }
          }}
          className="w-full resize-none overflow-hidden bg-transparent border-0 p-0 text-[22px] sm:text-[26px] font-semibold tracking-[-0.022em] leading-[1.24] text-[#1d1d1f] placeholder:text-[#b4b4ba] focus:outline-none disabled:opacity-60"
        />

        <div className="h-px bg-black/[0.06] my-4" />

        {/* Large Clean Paper Writing Area */}
        <textarea
          ref={bodyRef}
          disabled={disabled}
          readOnly={readOnly}
          maxLength={MAX_NOTE_CONTENT_LENGTH}
          aria-label="Note content"
          placeholder="Start writing..."
          value={draft.content}
          onChange={(e) => handleContentChange(e.target.value)}
          className="w-full min-h-[52dvh] sm:min-h-[56vh] resize-y bg-transparent border-0 p-0 text-base md:text-[15px] leading-[1.72] text-[#1d1d1f] placeholder:text-[#b4b4ba] focus:outline-none disabled:opacity-60"
        />
      </article>

      {/* Clean Printable View (Print Only) */}
      <article className="hidden print:block xos-memo-print-sheet text-[#111111]">
        {draft.targetDate && /^\d{4}-\d{2}-\d{2}$/.test(draft.targetDate) && (
          <p className="text-[11pt] text-[#666666] mb-2 tabular-nums">
            {formatHumanDate(draft.targetDate)}
          </p>
        )}
        <h1 className="text-[22pt] font-semibold leading-[1.2] tracking-[-0.02em] text-[#111111] mb-3 break-words">
          {draft.title.trim()}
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
    </>
  );
};
