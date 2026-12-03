import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { AlertCircle, Loader2 } from 'lucide-react';
import {
  NOTE_CATEGORY_OPTIONS,
  NOTE_STATUS_OPTIONS,
  NOTE_TYPE_OPTIONS,
  Note,
  NoteFormInput,
  NoteStatus,
  NoteType
} from '../../types/notes';
import { CurrencyCode } from '../../types';
import { CURRENCIES, getIstTodayString } from '../../utils/formatters';
import { MONTH_NAMES_FULL, validateNoteInput } from '../../utils/noteValidation';
import { sanitizeDatabaseErrorMessage } from '../../utils/authValidation';
import {
  LABEL_CLASS,
  Modal,
  PRIMARY_BUTTON_CLASS,
  SECONDARY_BUTTON_CLASS
} from '../ui';

interface NoteEditorProps {
  isOpen: boolean;
  editingNote: Note | null;
  currency?: CurrencyCode;
  onSave: (input: NoteFormInput, existingNote: Note | null) => Promise<void>;
  onClose: () => void;
}

const NOTE_INPUT_CLASS =
  'w-full min-h-[44px] px-3.5 py-2 text-base md:text-sm text-[#1d1d1f] bg-white border border-black/[0.12] rounded-xl placeholder:text-[#86868b] transition-colors focus:outline-none focus:border-[#0071e3] focus:ring-2 focus:ring-[#0071e3]/15 disabled:bg-[#f5f5f7] disabled:text-[#86868b]';

export const NoteEditor: React.FC<NoteEditorProps> = ({
  isOpen,
  editingNote,
  currency = 'INR',
  onSave,
  onClose
}) => {
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [noteType, setNoteType] = useState<NoteType>('personal_plan');
  const [category, setCategory] = useState('');
  const [status, setStatus] = useState<NoteStatus>('pending');
  const [estimatedAmountInput, setEstimatedAmountInput] = useState('');
  const [targetDateInput, setTargetDateInput] = useState('');
  const [plannedMonthInput, setPlannedMonthInput] = useState('');
  const [plannedYearInput, setPlannedYearInput] = useState('');
  const [additionalDetailsInput, setAdditionalDetailsInput] = useState('');

  const [formError, setFormError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const baseFormId = useId();
  const [modalSeq, setModalSeq] = useState(0);
  const noteFormId = `${baseFormId}-note-editor-${modalSeq}`;
  const noteHeadingId = `${baseFormId}-note-title-${modalSeq}`;

  const isSubmittingRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const yearOptions = useMemo(() => {
    const currentYear = Number(getIstTodayString().slice(0, 4));
    const years: number[] = [];
    for (let y = currentYear - 3; y <= currentYear + 6; y += 1) {
      years.push(y);
    }
    if (editingNote?.plannedYear && !years.includes(editingNote.plannedYear)) {
      years.push(editingNote.plannedYear);
      years.sort((a, b) => a - b);
    }
    return years;
  }, [editingNote]);

  const categoryChoices = useMemo(() => {
    const base = [...NOTE_CATEGORY_OPTIONS] as string[];
    if (editingNote?.category && !base.includes(editingNote.category)) {
      base.push(editingNote.category);
    }
    return base;
  }, [editingNote]);

  // Hydrate fields whenever modal opens or target note changes
  useEffect(() => {
    if (!isOpen) return;
    setModalSeq(seq => seq + 1);
    setFormError(null);
    setIsSubmitting(false);
    isSubmittingRef.current = false;

    if (editingNote) {
      setTitle(editingNote.title);
      setContent(editingNote.content);
      setNoteType(editingNote.noteType);
      setCategory(editingNote.category || '');
      setStatus(editingNote.status);
      setEstimatedAmountInput(
        editingNote.estimatedAmount !== null && editingNote.estimatedAmount !== undefined
          ? String(editingNote.estimatedAmount)
          : ''
      );
      setTargetDateInput(editingNote.targetDate || '');
      setPlannedMonthInput(editingNote.plannedMonth ? String(editingNote.plannedMonth) : '');
      setPlannedYearInput(editingNote.plannedYear ? String(editingNote.plannedYear) : '');
      setAdditionalDetailsInput(editingNote.additionalDetails || '');
    } else {
      const today = getIstTodayString();
      setTitle('');
      setContent('');
      setNoteType('personal_plan');
      setCategory('Monthly Budget');
      setStatus('pending');
      setEstimatedAmountInput('');
      setTargetDateInput('');
      setPlannedMonthInput(String(Number(today.slice(5, 7))));
      setPlannedYearInput(today.slice(0, 4));
      setAdditionalDetailsInput('');
    }
  }, [isOpen, editingNote]);

  const handleTargetDateChange = (nextDate: string) => {
    setTargetDateInput(nextDate);
    if (/^\d{4}-\d{2}-\d{2}$/.test(nextDate)) {
      setPlannedYearInput(nextDate.slice(0, 4));
      setPlannedMonthInput(String(Number(nextDate.slice(5, 7))));
    }
    if (formError) setFormError(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmittingRef.current || isSubmitting) return;

    const payload: NoteFormInput = {
      title,
      content,
      noteType,
      category: category.trim() || null,
      status,
      estimatedAmountInput,
      targetDateInput,
      plannedMonthInput,
      plannedYearInput,
      additionalDetailsInput
    };

    const validation = validateNoteInput(payload);
    if (!validation.ok) {
      setFormError(validation.error);
      return;
    }

    isSubmittingRef.current = true;
    setFormError(null);
    setIsSubmitting(true);

    try {
      await onSave(payload, editingNote);
      if (mountedRef.current) {
        onClose();
      }
    } catch (err) {
      if (import.meta.env?.DEV) {
        console.error('Failed to save note:', err);
      }
      if (mountedRef.current) {
        setFormError(sanitizeDatabaseErrorMessage(err, 'Could not save note. Please try again.'));
      }
    } finally {
      isSubmittingRef.current = false;
      if (mountedRef.current) {
        setIsSubmitting(false);
      }
    }
  };

  const currencySymbol = CURRENCIES[currency]?.symbol || '₹';

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={editingNote ? 'Edit Planner Note' : 'New Planner Note'}
      subtitle="Plan future bills, budgets, purchases, and reminders without altering your ledgers until converted."
      maxWidth="xl"
      disableClose={isSubmitting}
      labelledById={noteHeadingId}
      footer={
        <>
          <button
            type="button"
            disabled={isSubmitting}
            onClick={onClose}
            className={SECONDARY_BUTTON_CLASS}
          >
            Cancel
          </button>
          <button
            type="submit"
            form={noteFormId}
            disabled={isSubmitting}
            className={PRIMARY_BUTTON_CLASS}
          >
            {isSubmitting ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>Saving...</span>
              </>
            ) : (
              <span>{editingNote ? 'Save Changes' : 'Save Note'}</span>
            )}
          </button>
        </>
      }
    >
      <form id={noteFormId} onSubmit={handleSubmit} className="space-y-4" noValidate>
        {formError && (
          <div
            role="alert"
            className="p-3 bg-[#fef2f2] border border-[#c92a2a]/20 text-[#991b1b] text-xs rounded-xl flex items-start gap-2"
          >
            <AlertCircle className="w-4 h-4 text-[#c92a2a] shrink-0 mt-0.5" />
            <span className="leading-relaxed">{formError}</span>
          </div>
        )}

        {/* Title (Required) */}
        <div>
          <label htmlFor="note-title" className={LABEL_CLASS}>
            Title <span className="text-[#c92a2a]">*</span>
          </label>
          <input
            id="note-title"
            type="text"
            required
            maxLength={200}
            disabled={isSubmitting}
            placeholder="e.g. Electricity Bill, Rent, Things to Buy Next Month"
            value={title}
            onChange={(e) => {
              setTitle(e.target.value);
              if (formError) setFormError(null);
            }}
            className={NOTE_INPUT_CLASS}
          />
        </div>

        {/* Category & Status */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label htmlFor="note-category" className={LABEL_CLASS}>
              Category <span className="text-[#86868b] font-normal">(optional)</span>
            </label>
            <select
              id="note-category"
              disabled={isSubmitting}
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              className={`${NOTE_INPUT_CLASS} cursor-pointer`}
            >
              <option value="">Uncategorized</option>
              {categoryChoices.map((cat) => (
                <option key={cat} value={cat}>
                  {cat}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="note-status" className={LABEL_CLASS}>
              Status
            </label>
            <select
              id="note-status"
              disabled={isSubmitting}
              value={status}
              onChange={(e) => setStatus(e.target.value as NoteStatus)}
              className={`${NOTE_INPUT_CLASS} cursor-pointer`}
            >
              {NOTE_STATUS_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Estimated Budget & Note Type */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <div className="flex items-center justify-between gap-2 mb-1.5">
              <label htmlFor="note-budget" className="block text-xs font-medium text-[#6e6e73]">
                Estimated amount ({currencySymbol}){' '}
                <span className="text-[#86868b] font-normal">(optional)</span>
              </label>
              {estimatedAmountInput.trim() !== '' && (
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={() => {
                    setEstimatedAmountInput('');
                    if (formError) setFormError(null);
                  }}
                  className="text-xs font-medium text-[#0071e3] hover:text-[#0077ed] hover:underline cursor-pointer disabled:opacity-50"
                >
                  Clear
                </button>
              )}
            </div>
            <div className="relative">
              <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-sm text-[#6e6e73] pointer-events-none select-none">
                {currencySymbol}
              </span>
              <input
                id="note-budget"
                type="text"
                inputMode="decimal"
                disabled={isSubmitting}
                placeholder="Not decided"
                value={estimatedAmountInput}
                onChange={(e) => {
                  setEstimatedAmountInput(e.target.value);
                  if (formError) setFormError(null);
                }}
                className={`${NOTE_INPUT_CLASS} pl-9 tabular-nums`}
              />
            </div>
          </div>

          <div>
            <label htmlFor="note-type" className={LABEL_CLASS}>
              Format tag <span className="text-[#86868b] font-normal">(optional)</span>
            </label>
            <select
              id="note-type"
              disabled={isSubmitting}
              value={noteType}
              onChange={(e) => setNoteType(e.target.value as NoteType)}
              className={`${NOTE_INPUT_CLASS} cursor-pointer`}
            >
              {NOTE_TYPE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Target Date & Planned Month / Year */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div>
            <div className="flex items-center justify-between gap-2 mb-1.5">
              <label htmlFor="note-target-date" className="block text-xs font-medium text-[#6e6e73]">
                Target date <span className="text-[#86868b] font-normal">(optional)</span>
              </label>
              {targetDateInput.trim() !== '' && (
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={() => {
                    setTargetDateInput('');
                    if (formError) setFormError(null);
                  }}
                  className="text-xs font-medium text-[#0071e3] hover:text-[#0077ed] hover:underline cursor-pointer disabled:opacity-50"
                >
                  Clear
                </button>
              )}
            </div>
            <input
              id="note-target-date"
              type="date"
              disabled={isSubmitting}
              value={targetDateInput}
              onChange={(e) => handleTargetDateChange(e.target.value)}
              className={`${NOTE_INPUT_CLASS} tabular-nums`}
            />
          </div>

          <div>
            <label htmlFor="note-planned-month" className={LABEL_CLASS}>
              Planned month
            </label>
            <select
              id="note-planned-month"
              disabled={isSubmitting}
              value={plannedMonthInput}
              onChange={(e) => setPlannedMonthInput(e.target.value)}
              className={`${NOTE_INPUT_CLASS} cursor-pointer`}
            >
              <option value="">Any month</option>
              {MONTH_NAMES_FULL.map((mName, idx) => (
                <option key={mName} value={String(idx + 1)}>
                  {mName}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="note-planned-year" className={LABEL_CLASS}>
              Planned year
            </label>
            <select
              id="note-planned-year"
              disabled={isSubmitting}
              value={plannedYearInput}
              onChange={(e) => setPlannedYearInput(e.target.value)}
              className={`${NOTE_INPUT_CLASS} cursor-pointer tabular-nums`}
            >
              <option value="">Any year</option>
              {yearOptions.map((y) => (
                <option key={y} value={String(y)}>
                  {y}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Content (Optional) */}
        <div>
          <label htmlFor="note-content" className={LABEL_CLASS}>
            Notes / checklist <span className="text-[#86868b] font-normal">(optional)</span>
          </label>
          <textarea
            id="note-content"
            rows={4}
            maxLength={20000}
            disabled={isSubmitting}
            placeholder={'Optional checklist, breakdown, or context...'}
            value={content}
            onChange={(e) => {
              setContent(e.target.value);
              if (formError) setFormError(null);
            }}
            className="w-full px-3.5 py-2.5 text-base md:text-sm text-[#1d1d1f] bg-white border border-black/[0.12] rounded-xl placeholder:text-[#86868b] focus:outline-none focus:border-[#0071e3] focus:ring-2 focus:ring-[#0071e3]/15 transition-colors resize-y min-h-[104px] disabled:bg-[#f5f5f7] disabled:text-[#86868b]"
          />
        </div>

        {/* Additional Details (Optional) */}
        <div>
          <div className="flex items-center justify-between gap-2 mb-1.5">
            <label htmlFor="note-details" className="block text-xs font-medium text-[#6e6e73]">
              Additional details <span className="text-[#86868b] font-normal">(optional)</span>
            </label>
            {additionalDetailsInput.trim() !== '' && (
              <button
                type="button"
                disabled={isSubmitting}
                onClick={() => setAdditionalDetailsInput('')}
                className="text-xs font-medium text-[#0071e3] hover:text-[#0077ed] hover:underline cursor-pointer disabled:opacity-50"
              >
                Clear
              </button>
            )}
          </div>
          <textarea
            id="note-details"
            rows={2}
            maxLength={5000}
            disabled={isSubmitting}
            placeholder="Optional links, vendor info, or reminders..."
            value={additionalDetailsInput}
            onChange={(e) => {
              setAdditionalDetailsInput(e.target.value);
              if (formError) setFormError(null);
            }}
            className="w-full px-3.5 py-2 text-base md:text-sm text-[#1d1d1f] bg-white border border-black/[0.12] rounded-xl placeholder:text-[#86868b] focus:outline-none focus:border-[#0071e3] focus:ring-2 focus:ring-[#0071e3]/15 transition-colors resize-y disabled:bg-[#f5f5f7] disabled:text-[#86868b]"
          />
        </div>
      </form>
    </Modal>
  );
};
