import React from 'react';
import { CurrencyCode } from '../../types';
import { getNoteStatusLabel, getNoteTypeLabel, Note } from '../../types/notes';
import { formatHumanDate } from '../../utils/formatters';
import {
  formatNoteBudget,
  formatNotePlannedPeriod,
  formatNoteTimestamp
} from '../../utils/noteValidation';

interface NoteCardProps {
  note: Note;
  currency?: CurrencyCode;
  isSelected: boolean;
  onSelect: (note: Note) => void;
}

export const NoteCard: React.FC<NoteCardProps> = React.memo(({
  note,
  currency = 'INR',
  isSelected,
  onSelect
}) => {
  const budgetText = formatNoteBudget(note.estimatedAmount, currency);
  const updatedText = formatNoteTimestamp(note.updatedAt);
  const plannedPeriodText = formatNotePlannedPeriod(note);
  const labelText = note.category || getNoteTypeLabel(note.noteType);
  const statusColorClass =
    note.status === 'completed'
      ? 'text-[#1f7a4c] font-semibold'
      : note.status === 'archived'
        ? 'text-[#86868b] font-medium'
        : 'text-[#0071e3] font-semibold';

  return (
    <button
      type="button"
      onClick={() => onSelect(note)}
      aria-pressed={isSelected}
      className={`w-full text-left p-4 rounded-2xl border transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0071e3] ${
        isSelected
          ? 'bg-[#e8f2ff]/45 border-[#0071e3]/35'
          : 'bg-white border-black/[0.08] hover:border-black/[0.16] hover:bg-[#fbfbfd]'
      }`}
    >
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="text-sm font-semibold text-[#1d1d1f] tracking-[-0.01em] truncate">
          {note.title}
        </h3>
        <span className="text-xs font-medium text-[#6e6e73] whitespace-nowrap shrink-0 tabular-nums">
          {updatedText}
        </span>
      </div>

      {note.content.trim() ? (
        <p className="mt-1.5 text-xs text-[#6e6e73] leading-relaxed line-clamp-2 whitespace-pre-line">
          {note.content}
        </p>
      ) : (
        <p className="mt-1.5 text-xs text-[#86868b] italic">
          No extra checklist or description
        </p>
      )}

      <div className="mt-3 pt-2.5 border-t border-black/[0.06] flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[#6e6e73]">
        <span className={statusColorClass}>{getNoteStatusLabel(note.status)}</span>
        <span aria-hidden="true">·</span>
        <span className="font-medium text-[#1d1d1f]">{labelText}</span>
        <span aria-hidden="true">·</span>
        <span className="tabular-nums">
          Budget:{' '}
          <span
            className={
              note.estimatedAmount !== null
                ? 'font-semibold text-[#1d1d1f]'
                : 'text-[#6e6e73]'
            }
          >
            {budgetText}
          </span>
        </span>
        <span aria-hidden="true">·</span>
        <span className="tabular-nums">
          {note.targetDate ? `Target: ${formatHumanDate(note.targetDate)}` : `Plan: ${plannedPeriodText}`}
        </span>
        {note.linkedExpenseId && (
          <>
            <span aria-hidden="true">·</span>
            <span className="font-medium text-[#0071e3]">Added to Expenses</span>
          </>
        )}
      </div>
    </button>
  );
});
