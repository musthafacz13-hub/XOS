import React, { useId, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Edit3,
  ListChecks,
  Plus,
  RotateCcw,
  Search,
  Trash2,
  WifiOff
} from 'lucide-react';
import { ConfirmDialog } from '../common/ConfirmDialog';
import {
  ActionIconButton,
  INPUT_CLASS,
  LABEL_CLASS,
  MONO_INPUT_CLASS,
  Modal,
  PRIMARY_BUTTON_CLASS,
  SECONDARY_BUTTON_CLASS,
  SELECT_CLASS,
  SegmentedControl
} from '../ui';
import { formatCurrency } from '../../utils/formatters';
import { sanitizeDatabaseErrorMessage } from '../../utils/authValidation';
import {
  DEFAULT_MONTHLY_SUGGESTION_TEMPLATES,
  validateMonthlySuggestionInput
} from '../../utils/monthlySuggestions';
import type { CurrencyCode, ExpenseCategory } from '../../types';
import type {
  MonthlyExpenseSuggestion,
  MonthlyExpenseSuggestionInput
} from '../../types/monthlySuggestions';

interface MonthlySuggestionsManagerModalProps {
  isOpen: boolean;
  onClose: () => void;
  currency: CurrencyCode;
  monthLabel: string;
  expenseCategories: ExpenseCategory[];
  suggestions: MonthlyExpenseSuggestion[];
  addedSuggestionIdsForMonth: Set<string>;
  isOffline: boolean;
  onInitializeDefaults: () => Promise<MonthlyExpenseSuggestion[]>;
  onCreateSuggestion: (input: MonthlyExpenseSuggestionInput) => Promise<MonthlyExpenseSuggestion>;
  onUpdateSuggestion: (id: string, input: MonthlyExpenseSuggestionInput) => Promise<MonthlyExpenseSuggestion>;
  onToggleSuggestionActive: (id: string, isActive: boolean) => Promise<MonthlyExpenseSuggestion>;
  onDeleteSuggestion: (id: string) => Promise<void>;
}

type StatusFilter = 'all' | 'active' | 'paused';

export const MonthlySuggestionsManagerModal: React.FC<MonthlySuggestionsManagerModalProps> = ({
  isOpen,
  onClose,
  currency,
  monthLabel,
  expenseCategories,
  suggestions,
  addedSuggestionIdsForMonth,
  isOffline,
  onInitializeDefaults,
  onCreateSuggestion,
  onUpdateSuggestion,
  onToggleSuggestionActive,
  onDeleteSuggestion
}) => {
  const formId = useId();
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');

  // Create / Edit form panel state
  const [isEditorOpen, setIsEditorOpen] = useState(false);
  const [editingSuggestion, setEditingSuggestion] = useState<MonthlyExpenseSuggestion | null>(null);
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState<ExpenseCategory>(() => expenseCategories[0] || 'Housing');
  const [amount, setAmount] = useState('');
  const [dueDay, setDueDay] = useState('1');
  const [description, setDescription] = useState('');
  const [isActive, setIsActive] = useState(true);
  const [formError, setFormError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const isSavingRef = useRef(false);

  // Action states
  const [actionError, setActionError] = useState<string | null>(null);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [isRestoringDefaults, setIsRestoringDefaults] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<MonthlyExpenseSuggestion | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const categoryOptions = useMemo(() => {
    const base = new Set((expenseCategories || []).filter(Boolean));
    DEFAULT_MONTHLY_SUGGESTION_TEMPLATES.forEach(t => base.add(t.category));
    if (category) base.add(category);
    return Array.from(base);
  }, [expenseCategories, category]);

  const missingDefaultsCount = useMemo(() => {
    const existingKeys = new Set(
      suggestions.map(s => s.templateKey).filter((k): k is string => Boolean(k))
    );
    return DEFAULT_MONTHLY_SUGGESTION_TEMPLATES.filter(t => !existingKeys.has(t.templateKey)).length;
  }, [suggestions]);

  const filteredSuggestions = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return suggestions.filter(s => {
      if (statusFilter === 'active' && !s.isActive) return false;
      if (statusFilter === 'paused' && s.isActive) return false;
      if (q) {
        return (
          s.title.toLowerCase().includes(q) ||
          s.category.toLowerCase().includes(q) ||
          (s.description && s.description.toLowerCase().includes(q))
        );
      }
      return true;
    });
  }, [suggestions, statusFilter, searchQuery]);

  const openCreateEditor = () => {
    setEditingSuggestion(null);
    setTitle('');
    setCategory(expenseCategories[0] || 'Housing');
    setAmount('');
    setDueDay('1');
    setDescription('');
    setIsActive(true);
    setFormError(null);
    setActionError(null);
    setIsEditorOpen(true);
  };

  const openEditEditor = (item: MonthlyExpenseSuggestion) => {
    setEditingSuggestion(item);
    setTitle(item.title);
    setCategory(item.category);
    setAmount(String(item.suggestedAmount));
    setDueDay(String(item.dueDay));
    setDescription(item.description || '');
    setIsActive(item.isActive);
    setFormError(null);
    setActionError(null);
    setIsEditorOpen(true);
  };

  const handleSaveForm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSavingRef.current || isSaving || isOffline) return;

    const input: MonthlyExpenseSuggestionInput = {
      title,
      category,
      suggestedAmount: Number(amount),
      dueDay: Number(dueDay),
      description,
      isActive
    };

    const validation = validateMonthlySuggestionInput(input);
    if (!validation.ok) {
      setFormError(validation.error);
      return;
    }

    isSavingRef.current = true;
    setIsSaving(true);
    setFormError(null);

    try {
      if (editingSuggestion) {
        await onUpdateSuggestion(editingSuggestion.id, input);
      } else {
        await onCreateSuggestion(input);
      }
      setIsEditorOpen(false);
      setEditingSuggestion(null);
    } catch (err) {
      setFormError(sanitizeDatabaseErrorMessage(err, 'Could not save monthly suggestion.'));
    } finally {
      isSavingRef.current = false;
      setIsSaving(false);
    }
  };

  const handleRestoreDefaults = async () => {
    if (isOffline || isRestoringDefaults) return;
    setActionError(null);
    setIsRestoringDefaults(true);
    try {
      await onInitializeDefaults();
    } catch (err) {
      setActionError(sanitizeDatabaseErrorMessage(err, 'Could not restore starter suggestions.'));
    } finally {
      setIsRestoringDefaults(false);
    }
  };

  const handleToggleActive = async (item: MonthlyExpenseSuggestion) => {
    if (isOffline || togglingId) return;
    setActionError(null);
    setTogglingId(item.id);
    try {
      await onToggleSuggestionActive(item.id, !item.isActive);
    } catch (err) {
      setActionError(sanitizeDatabaseErrorMessage(err, 'Could not update suggestion status.'));
    } finally {
      setTogglingId(null);
    }
  };

  return (
    <>
      <Modal
        isOpen={isOpen}
        onClose={() => {
          if (!isSaving && !isDeleting) onClose();
        }}
        disableClose={isSaving || isDeleting}
        maxWidth="2xl"
        title="Monthly Expense Suggestions"
        subtitle="Create, edit, pause, or delete the regular bills and budgets suggested each month."
        footer={
          <button
            type="button"
            disabled={isSaving || isDeleting}
            onClick={onClose}
            className={SECONDARY_BUTTON_CLASS}
          >
            Done
          </button>
        }
      >
        <div className="space-y-4">
          {isOffline && (
            <div className="p-3 text-xs bg-[#f5f5f7] border border-black/[0.08] text-[#6e6e73] rounded-xl flex items-center gap-2">
              <WifiOff className="w-3.5 h-3.5 shrink-0" />
              <span>You are currently offline. You can view saved suggestions only.</span>
            </div>
          )}

          {actionError && (
            <div className="p-3 text-xs bg-[#fef2f2] border border-[#c92a2a]/20 text-[#991b1b] rounded-xl flex items-center gap-2 font-medium">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{actionError}</span>
            </div>
          )}

          {/* Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              disabled={isOffline || isSaving}
              title={isOffline ? 'You are currently offline. You can view only.' : undefined}
              onClick={openCreateEditor}
              className={PRIMARY_BUTTON_CLASS}
            >
              <Plus className="w-4 h-4" />
              <span>New Suggestion</span>
            </button>

            {missingDefaultsCount > 0 && (
              <button
                type="button"
                disabled={isOffline || isRestoringDefaults || isSaving}
                onClick={() => void handleRestoreDefaults()}
                className={SECONDARY_BUTTON_CLASS}
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>
                  {isRestoringDefaults
                    ? 'Adding…'
                    : suggestions.length === 0
                      ? 'Add 10 starter suggestions'
                      : `Restore missing defaults (${missingDefaultsCount})`}
                </span>
              </button>
            )}
          </div>

          {/* Inline Create / Edit Panel */}
          {isEditorOpen && (
            <form
              id={formId}
              onSubmit={handleSaveForm}
              className="rounded-2xl border border-black/[0.08] bg-[#fbfbfd] p-4 space-y-3.5"
            >
              <div className="flex items-center justify-between gap-2">
                <h4 className="text-sm font-semibold text-[#1d1d1f]">
                  {editingSuggestion ? 'Edit Monthly Suggestion' : 'New Monthly Suggestion'}
                </h4>
                <button
                  type="button"
                  disabled={isSaving}
                  onClick={() => {
                    setIsEditorOpen(false);
                    setEditingSuggestion(null);
                  }}
                  className="text-xs font-medium text-[#6e6e73] hover:text-[#1d1d1f] cursor-pointer"
                >
                  Cancel
                </button>
              </div>

              {formError && (
                <div className="p-2.5 text-xs bg-[#fef2f2] border border-[#c92a2a]/20 text-[#991b1b] rounded-xl font-medium">
                  {formError}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className={LABEL_CLASS}>Expense name *</label>
                  <input
                    type="text"
                    required
                    maxLength={120}
                    placeholder="e.g. House rent"
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    className={INPUT_CLASS}
                  />
                </div>
                <div>
                  <label className={LABEL_CLASS}>Category *</label>
                  <select
                    value={category}
                    onChange={(e) => setCategory(e.target.value)}
                    className={SELECT_CLASS}
                  >
                    {categoryOptions.map(c => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className={LABEL_CLASS}>Suggested amount ({currency}) *</label>
                  <input
                    type="number"
                    step="0.01"
                    min="0.01"
                    required
                    placeholder="0.00"
                    value={amount}
                    onChange={(e) => setAmount(e.target.value)}
                    className={MONO_INPUT_CLASS}
                  />
                </div>
                <div>
                  <label className={LABEL_CLASS}>Due day of month (1–31) *</label>
                  <input
                    type="number"
                    min="1"
                    max="31"
                    step="1"
                    required
                    value={dueDay}
                    onChange={(e) => setDueDay(e.target.value)}
                    className={MONO_INPUT_CLASS}
                  />
                </div>
              </div>

              <div>
                <label className={LABEL_CLASS}>Description (optional)</label>
                <input
                  type="text"
                  maxLength={500}
                  placeholder="Optional note shown in monthly review"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  className={INPUT_CLASS}
                />
              </div>

              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1">
                <label className="flex items-center gap-2 text-xs font-medium text-[#1d1d1f] cursor-pointer min-h-[36px]">
                  <input
                    type="checkbox"
                    checked={isActive}
                    onChange={(e) => setIsActive(e.target.checked)}
                    className="rounded border-black/25 text-[#0071e3] focus:ring-[#0071e3]"
                  />
                  <span>Active in future monthly reminders</span>
                </label>

                <button
                  type="submit"
                  disabled={isSaving || isOffline}
                  className={PRIMARY_BUTTON_CLASS}
                >
                  {isSaving
                    ? 'Saving…'
                    : editingSuggestion
                      ? 'Save Changes'
                      : 'Create Suggestion'}
                </button>
              </div>
            </form>
          )}

          {/* Filter Bar */}
          {suggestions.length > 0 && (
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
              <div className="relative flex-1 min-w-0">
                <Search className="w-4 h-4 text-[#86868b] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search monthly suggestions…"
                  aria-label="Search monthly suggestions"
                  className={`${INPUT_CLASS} pl-9`}
                />
              </div>

              <SegmentedControl<StatusFilter>
                ariaLabel="Filter suggestions by status"
                value={statusFilter}
                onChange={setStatusFilter}
                options={[
                  { id: 'all', label: `All (${suggestions.length})` },
                  { id: 'active', label: `Active (${suggestions.filter(s => s.isActive).length})` },
                  { id: 'paused', label: `Paused (${suggestions.filter(s => !s.isActive).length})` }
                ]}
              />
            </div>
          )}

          {/* Saved Suggestions List */}
          {suggestions.length === 0 ? (
            <div className="py-10 px-4 text-center rounded-2xl border border-black/[0.06] bg-[#fbfbfd] space-y-2">
              <ListChecks className="w-7 h-7 text-[#86868b] mx-auto" />
              <p className="text-sm font-medium text-[#1d1d1f]">
                No monthly suggestions yet
              </p>
              <p className="text-xs text-[#6e6e73] max-w-sm mx-auto">
                Add custom recurring expenses or restore starter templates to get monthly prompts without automatic charges.
              </p>
            </div>
          ) : filteredSuggestions.length === 0 ? (
            <div className="py-8 text-center text-xs text-[#6e6e73]">
              No suggestions match your search or status filter.
            </div>
          ) : (
            <div className="rounded-2xl border border-black/[0.08] bg-white divide-y divide-black/[0.06] overflow-hidden">
              {filteredSuggestions.map(item => {
                const addedThisMonth = addedSuggestionIdsForMonth.has(item.id);
                const isToggling = togglingId === item.id;

                return (
                  <div
                    key={item.id}
                    className={`p-3.5 sm:px-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 transition-opacity ${
                      item.isActive ? 'opacity-100' : 'opacity-70'
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-baseline gap-2">
                        <span className="text-sm font-medium text-[#1d1d1f] truncate">
                          {item.title}
                        </span>
                        <span
                          className={`text-[11px] font-medium ${
                            item.isActive ? 'text-[#1f7a4c]' : 'text-[#86868b]'
                          }`}
                        >
                          · {item.isActive ? 'Active' : 'Paused'}
                        </span>
                        {addedThisMonth && (
                          <span className="text-[11px] font-medium text-[#0071e3]">
                            · Added in {monthLabel}
                          </span>
                        )}
                      </div>
                      <span className="text-xs text-[#6e6e73] block truncate mt-0.5">
                        {item.category} · Due day {item.dueDay}
                        {item.description ? ` · ${item.description}` : ''}
                      </span>
                    </div>

                    <div className="flex items-center justify-between sm:justify-end gap-3 shrink-0">
                      <span className="font-mono font-semibold text-sm text-[#1d1d1f] tabular-nums">
                        {formatCurrency(item.suggestedAmount, currency)}
                      </span>

                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          role="switch"
                          aria-checked={item.isActive}
                          aria-label={`${item.isActive ? 'Pause' : 'Enable'} ${item.title}`}
                          disabled={isOffline || isToggling}
                          title={
                            isOffline
                              ? 'You are currently offline. You can view only.'
                              : item.isActive
                                ? 'Pause suggestion'
                                : 'Enable suggestion'
                          }
                          onClick={() => void handleToggleActive(item)}
                          className={`relative inline-flex h-6 w-10 items-center rounded-full transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed mr-1 ${
                            item.isActive ? 'bg-[#1f7a4c]' : 'bg-black/20'
                          }`}
                        >
                          <span
                            className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                              item.isActive ? 'translate-x-5' : 'translate-x-1'
                            }`}
                          />
                        </button>

                        <ActionIconButton
                          icon={Edit3}
                          label={`Edit ${item.title}`}
                          variant="edit"
                          disabled={isOffline}
                          onClick={() => openEditEditor(item)}
                        />
                        <ActionIconButton
                          icon={Trash2}
                          label={`Delete ${item.title}`}
                          variant="delete"
                          disabled={isOffline}
                          onClick={() => {
                            setDeleteError(null);
                            setDeleteTarget(item);
                          }}
                        />
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </Modal>

      <ConfirmDialog
        isOpen={deleteTarget !== null}
        title="Delete Monthly Suggestion"
        message={
          deleteTarget
            ? `Delete "${deleteTarget.title}" from your monthly suggestions? Expenses already added in previous months will stay in your ledger.`
            : ''
        }
        confirmLabel="Delete Suggestion"
        tone="danger"
        isLoading={isDeleting}
        error={deleteError}
        onCancel={() => {
          setDeleteError(null);
          setDeleteTarget(null);
        }}
        onConfirm={async () => {
          if (!deleteTarget || isDeleting) return;
          setIsDeleting(true);
          setDeleteError(null);
          try {
            await onDeleteSuggestion(deleteTarget.id);
            if (editingSuggestion?.id === deleteTarget.id) {
              setIsEditorOpen(false);
              setEditingSuggestion(null);
            }
            setDeleteTarget(null);
          } catch (err) {
            setDeleteError(
              sanitizeDatabaseErrorMessage(err, 'Failed to delete monthly suggestion.')
            );
          } finally {
            setIsDeleting(false);
          }
        }}
      />
    </>
  );
};
