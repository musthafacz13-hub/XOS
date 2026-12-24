import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, Archive, CheckCircle2, Loader2, Trash2 } from 'lucide-react';
import { CurrencyCode, Expense, PaymentMethod } from '../../types';
import { mapPlannerCategoryToExpenseCategory, Note } from '../../types/notes';
import { notesService } from '../../services/notesService';
import { repository } from '../../services/repository';
import { sanitizeDatabaseErrorMessage } from '../../utils/authValidation';
import {
  calculateAccountBalances,
  getActiveSavingsGoalsFromSnapshot,
  getSpendableAccountBalance,
  resolveExpenseAccount,
  validateExpenseLiquidSufficiency
} from '../../utils/calculations';
import { formatCurrency, formatHumanDate, getTodayString, isValidCalendarDateString } from '../../utils/formatters';
import {
  LABEL_CLASS,
  Modal,
  PRIMARY_BUTTON_CLASS,
  SECONDARY_BUTTON_CLASS
} from '../ui';

function isMissingConvertNoteRpcError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err || '');
  const code = (err as { code?: string })?.code || '';
  return (
    code === 'PGRST202' ||
    code === '42883' ||
    /PGRST202|42883|could not find the function|schema cache|Supabase connection is required/i.test(msg)
  );
}

const PAYMENT_METHODS: readonly PaymentMethod[] = [
  'Bank Transfer',
  'Digital Wallet',
  'Cash',
  'Credit Card',
  'Debit Card'
] as const;

const MODAL_INPUT_CLASS =
  'w-full min-h-[44px] px-3.5 py-2 text-base md:text-sm text-[#1d1d1f] bg-white border border-black/[0.12] rounded-xl placeholder:text-[#86868b] transition-colors focus:outline-none focus:border-[#0071e3] focus:ring-2 focus:ring-[#0071e3]/15 disabled:bg-[#f5f5f7] disabled:text-[#86868b]';

interface NoteToExpenseModalProps {
  isOpen: boolean;
  note: Note | null;
  currency: CurrencyCode;
  expenseCategories: string[];
  existingExpenses: Expense[];
  onNoteUpdated: (updatedNote: Note) => void;
  onNoteDeleted: (deletedNoteId: string) => void;
  onNotify: (type: 'success' | 'error', message: string) => void;
  onClose: () => void;
}

export const NoteToExpenseModal: React.FC<NoteToExpenseModalProps> = ({
  isOpen,
  note,
  currency,
  expenseCategories,
  existingExpenses,
  onNoteUpdated,
  onNoteDeleted,
  onNotify,
  onClose
}) => {
  const [step, setStep] = useState<'review' | 'post_action'>('review');
  const [title, setTitle] = useState('');
  const [amountInput, setAmountInput] = useState('');
  const [category, setCategory] = useState('Other');
  const [date, setDate] = useState(getTodayString());
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('Bank Transfer');
  const [notesText, setNotesText] = useState('');

  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [confirmDeleteStep, setConfirmDeleteStep] = useState(false);

  const [createdExpense, setCreatedExpense] = useState<Expense | null>(null);
  const [convertedNote, setConvertedNote] = useState<Note | null>(null);

  const isSubmittingRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const categoryOptions = useMemo(() => {
    const base =
      expenseCategories.length > 0
        ? expenseCategories
        : [
            'Food & Dining',
            'Housing',
            'Utilities',
            'Transport',
            'Entertainment',
            'Shopping',
            'Health & Fitness',
            'Education',
            'Subscriptions',
            'Other'
          ];
    return Array.from(new Set([...base, category].filter(Boolean)));
  }, [expenseCategories, category]);

  const alreadyConvertedExpense = useMemo(() => {
    if (!note) return null;
    if (note.linkedExpenseId) {
      return (
        existingExpenses.find(e => e.id === note.linkedExpenseId || e.sourceNoteId === note.id) || {
          id: note.linkedExpenseId,
          title: note.title,
          amount: note.estimatedAmount || 0,
          category: mapPlannerCategoryToExpenseCategory(note.category, expenseCategories),
          date: note.targetDate || getTodayString(),
          paymentMethod: 'Bank Transfer' as PaymentMethod,
          createdAt: note.convertedAt || note.updatedAt
        }
      );
    }
    return existingExpenses.find(e => e.sourceNoteId === note.id) || null;
  }, [note, existingExpenses, expenseCategories]);

  useEffect(() => {
    if (!isOpen || !note) return;
    setStep('review');
    setErrorMsg(null);
    setIsSubmitting(false);
    setConfirmDeleteStep(false);
    setCreatedExpense(null);
    setConvertedNote(note);
    isSubmittingRef.current = false;

    setTitle(note.title);
    setAmountInput(
      note.estimatedAmount !== null && note.estimatedAmount > 0
        ? String(note.estimatedAmount)
        : ''
    );
    setCategory(mapPlannerCategoryToExpenseCategory(note.category, expenseCategories));
    setDate(note.targetDate && isValidCalendarDateString(note.targetDate) ? note.targetDate : getTodayString());
    setPaymentMethod('Bank Transfer');
    setNotesText(
      [note.content, note.additionalDetails]
        .filter((part): part is string => Boolean(part && part.trim()))
        .join('\n')
        .slice(0, 400)
    );
  }, [isOpen, note, expenseCategories]);

  if (!note) return null;

  const handleSaveExpense = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmittingRef.current || isSubmitting) return;

    if (alreadyConvertedExpense) {
      setErrorMsg('This note has already been added to Expenses.');
      return;
    }

    const cleanTitle = title.trim();
    if (!cleanTitle) {
      setErrorMsg('Expense title is required.');
      return;
    }

    const numericAmount = Number(amountInput.replace(/,/g, '').replace(/^₹\s*/i, '').trim());
    if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
      setErrorMsg('Please enter an expense amount greater than zero.');
      return;
    }

    if (!isValidCalendarDateString(date)) {
      setErrorMsg('Please select a valid expense date.');
      return;
    }

    const roundedAmount = Number(numericAmount.toFixed(2));
    if (repository.getHydrationState().hasHydrated) {
      const liquidCheck = validateExpenseLiquidSufficiency(
        repository.getLiquidLedgerSnapshot(),
        {
          paymentMethod,
          amount: roundedAmount
        }
      );
      if (!liquidCheck.ok) {
        setErrorMsg(liquidCheck.error);
        return;
      }
    }

    isSubmittingRef.current = true;
    setIsSubmitting(true);
    setErrorMsg(null);

    try {
      let savedExpense: Expense | null = null;
      let updatedNote: Note | null = null;

      try {
        const atomicResult = await notesService.convertNoteToExpenseAtomic(
          note.id,
          {
            title: cleanTitle.slice(0, 160),
            amount: roundedAmount,
            category: category.trim() || 'Other',
            date,
            payment_method: paymentMethod,
            notes: notesText.trim() || undefined
          },
          'completed'
        );

        savedExpense = repository.applyConfirmedExpenseRow(atomicResult.expense);
        updatedNote = atomicResult.note;
      } catch (atomicErr) {
        if (!isMissingConvertNoteRpcError(atomicErr)) {
          throw atomicErr;
        }
        // Fallback ONLY if atomic convert_note_to_expense RPC is missing on remote database or backend is local
        savedExpense = await repository.addExpense({
          title: cleanTitle.slice(0, 160),
          amount: roundedAmount,
          category: category.trim() || 'Other',
          date,
          paymentMethod,
          notes: notesText.trim() || undefined,
          sourceNoteId: note.id
        });

        try {
          updatedNote = await notesService.markNoteConvertedToExpense(
            note.id,
            savedExpense.id,
            'completed',
            note.updatedAt
          );
        } catch {
          try {
            updatedNote = await notesService.markNoteConvertedToExpense(
              note.id,
              savedExpense.id,
              'completed'
            );
          } catch (linkErr) {
            if (import.meta.env?.DEV) {
              console.warn('Expense saved, failed to mark note linked:', linkErr);
            }
          }
        }
      }

      if (!mountedRef.current || !savedExpense) return;

      if (updatedNote) {
        setConvertedNote(updatedNote);
        onNoteUpdated(updatedNote);
      } else {
        const localFallback: Note = {
          ...note,
          status: 'completed',
          linkedExpenseId: savedExpense.id,
          convertedAt: new Date().toISOString()
        };
        setConvertedNote(localFallback);
        onNoteUpdated(localFallback);
      }

      setCreatedExpense(savedExpense);
      setStep('post_action');
    } catch (err) {
      if (import.meta.env?.DEV) {
        console.error('Failed to convert note to expense:', err);
      }
      if (mountedRef.current) {
        const message = sanitizeDatabaseErrorMessage(
          err,
          'Could not add this planned item to Expenses. Please try again.'
        );
        if (/duplicate|unique/i.test(message)) {
          setErrorMsg('This note has already been converted to an expense.');
        } else {
          setErrorMsg(message);
        }
      }
    } finally {
      isSubmittingRef.current = false;
      if (mountedRef.current) {
        setIsSubmitting(false);
      }
    }
  };

  const handleKeepCompleted = () => {
    onNotify('success', 'Expense added and note kept as Completed.');
    onClose();
  };

  const handleArchiveNote = async () => {
    if (isSubmittingRef.current || isSubmitting) return;
    const target = convertedNote || note;
    isSubmittingRef.current = true;
    setIsSubmitting(true);
    setErrorMsg(null);

    try {
      const archived = await notesService.updateNoteStatus(target.id, 'archived');
      if (!mountedRef.current) return;
      onNoteUpdated(archived);
      onNotify('success', 'Expense added and note archived.');
      onClose();
    } catch (err) {
      if (import.meta.env?.DEV) {
        console.error('Failed to archive note after conversion:', err);
      }
      if (mountedRef.current) {
        setErrorMsg(sanitizeDatabaseErrorMessage(err, 'Could not archive note. Please try again.'));
      }
    } finally {
      isSubmittingRef.current = false;
      if (mountedRef.current) {
        setIsSubmitting(false);
      }
    }
  };

  const handleDeleteNote = async () => {
    if (isSubmittingRef.current || isSubmitting) return;
    const target = convertedNote || note;
    isSubmittingRef.current = true;
    setIsSubmitting(true);
    setErrorMsg(null);

    try {
      await notesService.deleteNote(target.id);
      if (!mountedRef.current) return;
      onNoteDeleted(target.id);
      onNotify('success', 'Expense saved and planner note deleted.');
      onClose();
    } catch (err) {
      if (import.meta.env?.DEV) {
        console.error('Failed to delete note after conversion:', err);
      }
      if (mountedRef.current) {
        setErrorMsg(sanitizeDatabaseErrorMessage(err, 'Could not delete note. Please try again.'));
      }
    } finally {
      isSubmittingRef.current = false;
      if (mountedRef.current) {
        setIsSubmitting(false);
      }
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={step === 'post_action' ? handleKeepCompleted : onClose}
      title={step === 'review' ? 'Add Planned Note to Expenses' : 'Added to Expenses'}
      subtitle={
        step === 'review'
          ? 'Review and edit the details before recording this in your Expense ledger.'
          : 'Your expense is saved. Choose what to do with the original note.'
      }
      maxWidth="lg"
      disableClose={isSubmitting}
      labelledById="note-to-expense-title"
      footer={
        step === 'review' ? (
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
              form="note-to-expense-form"
              disabled={isSubmitting || Boolean(alreadyConvertedExpense)}
              className={PRIMARY_BUTTON_CLASS}
            >
              {isSubmitting ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Saving Expense...</span>
                </>
              ) : (
                <span>Confirm &amp; Add Expense</span>
              )}
            </button>
          </>
        ) : undefined
      }
    >
      {errorMsg && (
        <div
          role="alert"
          className="mb-4 p-3 bg-[#fef2f2] border border-[#c92a2a]/20 text-[#991b1b] text-xs rounded-xl flex items-start gap-2"
        >
          <AlertCircle className="w-4 h-4 text-[#c92a2a] shrink-0 mt-0.5" />
          <span className="leading-relaxed">{errorMsg}</span>
        </div>
      )}

      {step === 'review' ? (
        alreadyConvertedExpense ? (
          <div className="p-4 rounded-2xl bg-[#f5f5f7] border border-black/[0.06] space-y-2 text-xs text-[#1d1d1f]">
            <p className="font-semibold">Already Converted</p>
            <p className="text-[#6e6e73]">
              This planned note was already added to your Expenses ledger
              {alreadyConvertedExpense.date ? ` on ${formatHumanDate(alreadyConvertedExpense.date)}` : ''}.
              Duplicate conversions are blocked automatically.
            </p>
          </div>
        ) : (
          <form id="note-to-expense-form" onSubmit={handleSaveExpense} className="space-y-4" noValidate>
            <div>
              <label htmlFor="convert-expense-title" className={LABEL_CLASS}>
                Title <span className="text-[#c92a2a]">*</span>
              </label>
              <input
                id="convert-expense-title"
                type="text"
                required
                maxLength={160}
                disabled={isSubmitting}
                value={title}
                onChange={(e) => {
                  setTitle(e.target.value);
                  if (errorMsg) setErrorMsg(null);
                }}
                className={MODAL_INPUT_CLASS}
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor="convert-expense-amount" className={LABEL_CLASS}>
                  Amount <span className="text-[#c92a2a]">*</span>
                </label>
                <input
                  id="convert-expense-amount"
                  type="text"
                  inputMode="decimal"
                  required
                  disabled={isSubmitting}
                  placeholder="Enter final amount"
                  value={amountInput}
                  onChange={(e) => {
                    setAmountInput(e.target.value);
                    if (errorMsg) setErrorMsg(null);
                  }}
                  className={`${MODAL_INPUT_CLASS} tabular-nums`}
                />
              </div>

              <div>
                <label htmlFor="convert-expense-date" className={LABEL_CLASS}>
                  Date <span className="text-[#c92a2a]">*</span>
                </label>
                <input
                  id="convert-expense-date"
                  type="date"
                  required
                  disabled={isSubmitting}
                  value={date}
                  onChange={(e) => {
                    setDate(e.target.value);
                    if (errorMsg) setErrorMsg(null);
                  }}
                  className={`${MODAL_INPUT_CLASS} tabular-nums`}
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor="convert-expense-category" className={LABEL_CLASS}>
                  Expense Category
                </label>
                <select
                  id="convert-expense-category"
                  disabled={isSubmitting}
                  value={category}
                  onChange={(e) => setCategory(e.target.value)}
                  className={`${MODAL_INPUT_CLASS} cursor-pointer`}
                >
                  {categoryOptions.map(cat => (
                    <option key={cat} value={cat}>
                      {cat}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="convert-expense-payment" className={LABEL_CLASS}>
                  Payment Method
                </label>
                <select
                  id="convert-expense-payment"
                  disabled={isSubmitting}
                  value={paymentMethod}
                  onChange={(e) => setPaymentMethod(e.target.value as PaymentMethod)}
                  className={`${MODAL_INPUT_CLASS} cursor-pointer`}
                >
                  {PAYMENT_METHODS.map(pm => (
                    <option key={pm} value={pm}>
                      {pm}
                    </option>
                  ))}
                </select>
                {(() => {
                  if (!repository.getHydrationState().hasHydrated) return null;
                  const resolved = resolveExpenseAccount(paymentMethod);
                  if (resolved.account === 'credit_card') {
                    return (
                      <p className="mt-1 text-[11px] text-[#6e6e73]">
                        Charged to Credit Card balance (does not reduce liquid cash now)
                      </p>
                    );
                  }
                  const snap = repository.getLiquidLedgerSnapshot();
                  const balances = calculateAccountBalances(
                    snap.incomes,
                    snap.expenses,
                    getActiveSavingsGoalsFromSnapshot(snap.goals, snap.savingsGoals),
                    snap.savingsTransactions,
                    {
                      debts: snap.debts,
                      debtRepayments: snap.debtRepayments,
                      accountTransfers: snap.accountTransfers
                    }
                  );
                  const bal = getSpendableAccountBalance(balances, resolved.account);
                  return (
                    <p className="mt-1 text-[11px] text-[#6e6e73] font-mono tabular-nums">
                      Available: {formatCurrency(bal, currency)}
                    </p>
                  );
                })()}
              </div>
            </div>

            <div>
              <label htmlFor="convert-expense-notes" className={LABEL_CLASS}>
                Notes <span className="text-[#86868b] font-normal">(optional)</span>
              </label>
              <textarea
                id="convert-expense-notes"
                rows={3}
                maxLength={400}
                disabled={isSubmitting}
                value={notesText}
                onChange={(e) => setNotesText(e.target.value)}
                placeholder="Optional details copied from your planner note..."
                className="w-full px-3.5 py-2 text-base md:text-sm text-[#1d1d1f] bg-white border border-black/[0.12] rounded-xl placeholder:text-[#86868b] focus:outline-none focus:border-[#0071e3] focus:ring-2 focus:ring-[#0071e3]/15 transition-colors resize-y"
              />
            </div>
          </form>
        )
      ) : (
        <div className="space-y-4">
          {createdExpense && (
            <div className="p-4 rounded-2xl bg-[#f0fdf4] border border-[#1f7a4c]/20 space-y-1.5">
              <div className="flex items-center gap-2 text-xs font-semibold text-[#166534]">
                <CheckCircle2 className="w-4 h-4 text-[#1f7a4c] shrink-0" />
                <span>Saved to Expenses</span>
              </div>
              <p className="text-sm font-semibold text-[#1d1d1f]">{createdExpense.title}</p>
              <p className="text-xs text-[#6e6e73] tabular-nums">
                {formatCurrency(createdExpense.amount, currency)} · {createdExpense.category} ·{' '}
                {formatHumanDate(createdExpense.date)}
              </p>
            </div>
          )}

          {!confirmDeleteStep ? (
            <div className="space-y-2.5">
              <p className="text-xs font-medium text-[#6e6e73]">
                How should we update your planner note?
              </p>
              <div className="grid grid-cols-1 gap-2">
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={handleKeepCompleted}
                  className="w-full min-h-[44px] px-4 py-2.5 rounded-xl bg-[#0071e3] hover:bg-[#0077ed] text-white text-xs font-semibold text-left flex items-center justify-between gap-2 transition-colors cursor-pointer disabled:opacity-60"
                >
                  <span>Keep Note as Completed</span>
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                </button>

                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={handleArchiveNote}
                  className="w-full min-h-[44px] px-4 py-2.5 rounded-xl border border-black/[0.12] bg-white hover:bg-[#fbfbfd] text-[#1d1d1f] text-xs font-medium text-left flex items-center justify-between gap-2 transition-colors cursor-pointer disabled:opacity-60"
                >
                  <span>Archive Note</span>
                  <Archive className="w-4 h-4 text-[#6e6e73] shrink-0" />
                </button>

                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={() => setConfirmDeleteStep(true)}
                  className="w-full min-h-[44px] px-4 py-2.5 rounded-xl border border-[#c92a2a]/20 bg-[#fef2f2] hover:bg-[#fee2e2] text-[#c92a2a] text-xs font-medium text-left flex items-center justify-between gap-2 transition-colors cursor-pointer disabled:opacity-60"
                >
                  <span>Delete Note</span>
                  <Trash2 className="w-4 h-4 shrink-0" />
                </button>
              </div>
            </div>
          ) : (
            <div className="p-4 rounded-2xl bg-[#fef2f2] border border-[#c92a2a]/20 space-y-3">
              <p className="text-xs font-semibold text-[#991b1b]">
                Permanently delete "{note.title}"?
              </p>
              <p className="text-xs text-[#6e6e73]">
                Your saved expense remains in your Expenses ledger, and only the planner note will be removed.
              </p>
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={() => setConfirmDeleteStep(false)}
                  className={SECONDARY_BUTTON_CLASS}
                >
                  Back
                </button>
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={handleDeleteNote}
                  className="min-h-[44px] sm:min-h-[40px] inline-flex items-center justify-center gap-1.5 px-4 py-2 text-[13px] font-medium text-white bg-[#c92a2a] hover:bg-[#b02525] rounded-xl transition-colors cursor-pointer disabled:opacity-60"
                >
                  {isSubmitting ? 'Deleting...' : 'Confirm Delete Note'}
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </Modal>
  );
};
