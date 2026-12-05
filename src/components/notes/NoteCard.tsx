import React from 'react';
import { Note } from '../../types/notes';
import { formatHumanDate } from '../../utils/formatters';
import { formatNoteTimestamp } from '../../utils/noteValidation';
import { extractPlainTextFromMarkdown } from '../../utils/memoMarkdown';

interface NoteCardProps {
  note: Note;
  isSelected: boolean;
  onSelect: (note: Note) => void;
}

export const NoteCard: React.FC<NoteCardProps> = React.memo(({
  note,
  isSelected,
  onSelect
}) => {
  const updatedText = formatNoteTimestamp(note.updatedAt);
  const plainPreview = extractPlainTextFromMarkdown(note.content);

  return (
    <button
      type="button"
      onClick={() => onSelect(note)}
      aria-pressed={isSelected}
      className={`w-full text-left px-3.5 py-3 rounded-xl border transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0071e3] ${
        isSelected
          ? 'bg-[#e8f2ff]/60 border-[#0071e3]/35'
          : 'bg-white border-black/[0.08] hover:border-black/[0.15] hover:bg-[#fbfbfd]'
      }`}
    >
      <div className="flex items-baseline justify-between gap-2.5">
        <h3 className="text-[14px] font-semibold text-[#1d1d1f] tracking-[-0.01em] truncate">
          {note.title || 'Untitled Memo'}
        </h3>
        <span className="text-[11px] font-medium text-[#86868b] whitespace-nowrap shrink-0 tabular-nums">
          {updatedText}
        </span>
      </div>

      {plainPreview ? (
        <p className="mt-1 text-xs text-[#6e6e73] leading-relaxed line-clamp-2 break-words">
          {plainPreview}
        </p>
      ) : (
        <p className="mt-1 text-xs text-[#86868b] italic">
          Empty document
        </p>
      )}

      {(note.targetDate || note.status === 'archived') && (
        <div className="mt-2 flex flex-wrap items-center gap-x-2 text-[11px] text-[#86868b] tabular-nums">
          {note.targetDate && (
            <span>{formatHumanDate(note.targetDate)}</span>
          )}
          {note.targetDate && note.status === 'archived' && (
            <span aria-hidden="true">·</span>
          )}
          {note.status === 'archived' && (
            <span>Archived</span>
          )}
        </div>
      )}
    </button>
  );
});
