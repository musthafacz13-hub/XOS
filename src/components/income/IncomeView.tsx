import React, { useDeferredValue, useEffect, useState, useMemo, useRef, useId } from 'react';
import { TrendingUp, History, Plus, Trash2, Edit3, WifiOff } from 'lucide-react';
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, Cell } from 'recharts';
import { useConnectivity } from '../../hooks/useOnlineStatus';
import { useXOSData } from '../../hooks/useXOSData';
import { INCOME_PAYMENT_METHODS, Income, IncomePaymentMethod, IncomeSource } from '../../types';
import { filterRecordsByDateRange, resolveIncomeAccount } from '../../utils/calculations';
import { formatCurrency, formatHumanDate, getTodayString } from '../../utils/formatters';
import { EmptyState } from '../common/EmptyState';
import { ConfirmDialog } from '../common/ConfirmDialog';
import { SectionErrorState, getSectionFetchError } from '../common/SectionErrorState';
import {
  SectionDateFilterBar,
  SectionDatePreset,
  formatSectionPeriodLabel
} from '../common/SectionDateFilterBar';
import { SectionActivityLogModal } from '../activity/SectionActivityLogModal';
import { sanitizeDatabaseErrorMessage } from '../../utils/authValidation';
import {
  ActionIconButton,
  FilterBar,
  INPUT_CLASS,
  LABEL_CLASS,
  MONO_INPUT_CLASS,
  MetricCard,
  Modal,
  PRIMARY_BUTTON_CLASS,
  PageHeader,
  SECONDARY_BUTTON_CLASS,
  SELECT_CLASS,
  SectionCard
} from '../ui';

const BAR_COLORS = ['#0071e3', '#1f7a4c', '#1d1d1f', '#5ac8fa', '#6e6e73', '#aeaeb2'];

export const IncomeView: React.FC = () => {
  const { isOffline } = useConnectivity();
  const data = useXOSData();

  const [datePreset, setDatePreset] = useState<SectionDatePreset>('all');
  const [customStart, setCustomStart] = useState('');
  const [customEnd, setCustomEnd] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const deferredSearchQuery = useDeferredValue(searchQuery);
  const [selectedSource, setSelectedSource] = useState<string>('all');
  const [selectedPaymentMethod, setSelectedPaymentMethod] = useState<string>('all');
  const [visibleLimit, setVisibleLimit] = useState(50);

  useEffect(() => {
    setVisibleLimit(50);
  }, [datePreset, customStart, customEnd, deferredSearchQuery, selectedSource, selectedPaymentMethod]);

  // Confirmation dialog state
  const [deleteTargetId, setDeleteTargetId] = useState<string | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [isActivityLogOpen, setIsActivityLogOpen] = useState(false);

  // Modal State
  const baseFormId = useId();
  const [modalSeq, setModalSeq] = useState(0);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingIncome, setEditingIncome] = useState<Income | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const isSubmittingRef = useRef(false);
  const [formError, setFormError] = useState<string | null>(null);
  const incomeFormId = `${baseFormId}-income-${modalSeq}`;

  // Form Fields
  const [title, setTitle] = useState('');
  const [amount, setAmount] = useState('');
  const [source, setSource] = useState<IncomeSource>(() => data.settings.customIncomeSources[0] || 'Other');
  const [date, setDate] = useState(getTodayString());
  const [time, setTime] = useState(() => new Date().toTimeString().slice(0, 5));
  const [paymentMethod, setPaymentMethod] = useState<IncomePaymentMethod | ''>('Cash');
  const [notes, setNotes] = useState('');

  const openCreateModal = () => {
    isSubmittingRef.current = false;
    setEditingIncome(null);
    setFormError(null);
    setIsSubmitting(false);
    setTitle('');
    setAmount('');
    setSource(data.settings.customIncomeSources[0] || 'Other');
    setDate(getTodayString());
    setTime(new Date().toTimeString().slice(0, 5));
    setPaymentMethod('Cash');
    setNotes('');
    setModalSeq(seq => seq + 1);
    setIsModalOpen(true);
  };

  const openEditModal = (inc: Income) => {
    isSubmittingRef.current = false;
    setEditingIncome(inc);
    setFormError(null);
    setIsSubmitting(false);
    setTitle(inc.title);
    setAmount(String(inc.amount));
    setSource(inc.source);
    setDate(inc.date);
    setTime(inc.time || '12:00');
    const existingPm =
      inc.paymentMethod === 'Cash' ||
      inc.paymentMethod === 'Bank Transfer' ||
      inc.paymentMethod === 'Digital Wallet'
        ? inc.paymentMethod
        : inc.paymentMethod === 'Debit Card'
          ? 'Bank Transfer'
          : '';
    setPaymentMethod(existingPm);
    setNotes(inc.notes || '');
    setModalSeq(seq => seq + 1);
    setIsModalOpen(true);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmittingRef.current || isSubmitting) return;
    if (isOffline) {
      setFormError('You are currently offline. You can view only.');
      return;
    }

    if (!title.trim()) {
      setFormError('Income title is required.');
      return;
    }

    const numAmount = parseFloat(amount);
    if (!amount || isNaN(numAmount) || numAmount <= 0) {
      setFormError('Amount must be greater than zero.');
      return;
    }

    isSubmittingRef.current = true;
    setFormError(null);
    setIsSubmitting(true);

    const payload: {
      title: string;
      amount: number;
      source: IncomeSource;
      date: string;
      time: string;
      notes: string;
      paymentMethod?: IncomePaymentMethod;
    } = {
      title: title.trim(),
      amount: numAmount,
      source,
      date,
      time,
      notes: notes.trim()
    };
    if (paymentMethod) {
      payload.paymentMethod = paymentMethod;
    }

    try {
      if (editingIncome) {
        await data.updateIncome(editingIncome.id, payload);
      } else {
        await data.addIncome(payload);
      }
      setIsModalOpen(false);
    } catch (err: any) {
      if (import.meta.env?.DEV) {
        console.error('Failed to save income:', err);
      }
      setFormError(sanitizeDatabaseErrorMessage(err, 'Database error: Could not save income.'));
    } finally {
      isSubmittingRef.current = false;
      setIsSubmitting(false);
    }
  };

  const handleDelete = (id: string) => {
    setDeleteError(null);
    setDeleteTargetId(id);
  };

  const syncedPayoutIds = useMemo(
    () => new Set(data.salaryPayouts.map(p => p.id)),
    [data.salaryPayouts]
  );

  const dateFilteredIncomes = useMemo(
    () => filterRecordsByDateRange(data.incomes, datePreset, customStart, customEnd),
    [data.incomes, datePreset, customStart, customEnd]
  );

  const filteredIncomes = useMemo(() => {
    const q = deferredSearchQuery.toLowerCase();
    return dateFilteredIncomes.filter(i => {
      if (selectedSource !== 'all' && i.source !== selectedSource) return false;
      if (selectedPaymentMethod !== 'all') {
        if (selectedPaymentMethod === 'unassigned') {
          if (i.paymentMethod) return false;
        } else {
          const resolved = resolveIncomeAccount(i.paymentMethod);
          if (resolved.account !== selectedPaymentMethod) return false;
        }
      }
      if (q) {
        return i.title.toLowerCase().includes(q) || (i.notes && i.notes.toLowerCase().includes(q));
      }
      return true;
    });
  }, [dateFilteredIncomes, selectedSource, selectedPaymentMethod, deferredSearchQuery]);

  const activePeriodLabel = formatSectionPeriodLabel(datePreset, customStart, customEnd);

  const visibleIncomes = useMemo(
    () => filteredIncomes.slice(0, visibleLimit),
    [filteredIncomes, visibleLimit]
  );

  const totalIncomeSum = useMemo(
    () => filteredIncomes.reduce((sum, i) => sum + i.amount, 0),
    [filteredIncomes]
  );

  const sourceChartData = useMemo(() => {
    const sourceMap: Record<string, number> = {};
    filteredIncomes.forEach(i => {
      sourceMap[i.source] = (sourceMap[i.source] || 0) + i.amount;
    });

    return Object.entries(sourceMap)
      .map(([name, value]) => ({
        name,
        amount: Number(value.toFixed(2))
      }))
      .sort((a, b) => b.amount - a.amount);
  }, [filteredIncomes]);

  const incomeSourceOptions = useMemo(() => {
    const base = (data.settings.customIncomeSources || []).filter(Boolean);
    return base.length > 0 ? Array.from(new Set(base)) : ['Other'];
  }, [data.settings.customIncomeSources]);

  const filterSourceOptions = useMemo(() => {
    const merged = new Set(incomeSourceOptions);
    data.incomes.forEach(inc => {
      if (inc.source) merged.add(inc.source);
    });
    return Array.from(merged);
  }, [incomeSourceOptions, data.incomes]);

  const modalSourceOptions = useMemo(() => {
    if (source && !incomeSourceOptions.includes(source)) {
      return [source, ...incomeSourceOptions];
    }
    return incomeSourceOptions;
  }, [incomeSourceOptions, source]);

  const incomeLoadError = getSectionFetchError(data.fetchErrors, ['incomes']);
  const showIncomeErrorStage = Boolean(incomeLoadError && data.incomes.length === 0);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Income"
        description="Track salaries, freelance earnings, investments, and other revenue streams."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={() => setIsActivityLogOpen(true)}
              type="button"
              className={SECONDARY_BUTTON_CLASS}
            >
              <History className="w-4 h-4" />
              <span>Activity Log</span>
            </button>
            <button
              onClick={openCreateModal}
              type="button"
              disabled={isOffline}
              title={isOffline ? 'You are currently offline. You can view only.' : undefined}
              className={PRIMARY_BUTTON_CLASS}
            >
              <Plus className="w-4 h-4" />
              <span>Log Income</span>
            </button>
          </div>
        }
      />

      <SectionDateFilterBar
        preset={datePreset}
        onPresetChange={setDatePreset}
        customStart={customStart}
        customEnd={customEnd}
        onCustomStartChange={setCustomStart}
        onCustomEndChange={setCustomEnd}
        ariaLabel="Filter income by date"
      />

      {incomeLoadError && !showIncomeErrorStage && (
        <SectionErrorState
          variant="banner"
          title="Could not refresh income"
          message={incomeLoadError}
          onRetry={data.retryFetchData}
        />
      )}

      {showIncomeErrorStage ? (
        <SectionErrorState
          title="Could not load income"
          message={incomeLoadError!}
          onRetry={data.retryFetchData}
        />
      ) : (
        <>
          {/* Unified Summary & Chart Stage */}
          <section aria-label="Revenue Overview" className="rounded-3xl bg-[#f5f5f7] p-4 sm:p-5">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
              <div className="lg:col-span-4 rounded-2xl bg-white border border-black/[0.06] p-5 sm:p-6 flex flex-col justify-between gap-4">
                <span className="text-xs font-medium text-[#6e6e73]">Total Revenue · {activePeriodLabel}</span>
                <div>
                  <div className="text-[28px] sm:text-[32px] font-semibold font-mono tabular-nums tracking-[-0.03em] text-[#1f7a4c] leading-tight">
                    {formatCurrency(totalIncomeSum, data.settings.currency)}
                  </div>
                  <p className="mt-1.5 text-xs text-[#86868b]">
                    {filteredIncomes.length} {filteredIncomes.length === 1 ? 'entry' : 'entries'} · {sourceChartData.length} {sourceChartData.length === 1 ? 'source' : 'sources'}
                  </p>
                </div>
              </div>

              <SectionCard
                title="Revenue by Source"
                subtitle="Earnings across income categories"
                className="lg:col-span-8"
              >
                {sourceChartData.length === 0 ? (
                  <div className="h-40 flex items-center justify-center text-xs text-[#86868b]">
                    No revenue entries logged yet. Log income to view breakdown by source.
                  </div>
                ) : (
                  <div className="h-44 w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={sourceChartData} margin={{ top: 8, right: 8, left: -18, bottom: 0 }}>
                        <XAxis dataKey="name" tick={{ fontSize: 11, fill: '#6e6e73' }} axisLine={false} tickLine={false} />
                        <YAxis tick={{ fontSize: 11, fill: '#6e6e73' }} axisLine={false} tickLine={false} />
                        <Tooltip
                          formatter={(val: any) => [formatCurrency(Number(val || 0), data.settings.currency), 'Amount']}
                          contentStyle={{
                            backgroundColor: '#ffffff',
                            color: '#1d1d1f',
                            borderRadius: '12px',
                            fontSize: '12px',
                            border: '1px solid rgba(0,0,0,0.08)',
                            boxShadow: '0 8px 24px rgba(0,0,0,0.08)'
                          }}
                        />
                        <Bar dataKey="amount" radius={[6, 6, 0, 0]}>
                          {sourceChartData.map((_, index) => (
                            <Cell key={`cell-${index}`} fill={BAR_COLORS[index % BAR_COLORS.length]} />
                          ))}
                        </Bar>
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                )}
              </SectionCard>
            </div>
          </section>

          {/* Filters */}
          <FilterBar
            searchValue={searchQuery}
            onSearchChange={setSearchQuery}
            searchPlaceholder="Search income descriptions or notes…"
            searchAriaLabel="Search income"
            filters={
              <>
                <select
                  value={selectedSource}
                  onChange={(e) => setSelectedSource(e.target.value)}
                  aria-label="Filter by income source"
                  className={`${SELECT_CLASS} sm:w-48`}
                >
                  <option value="all">All Income Sources</option>
                  {filterSourceOptions.map(s => (
                    <option key={s} value={s}>{s}</option>
                  ))}
                </select>
                <select
                  value={selectedPaymentMethod}
                  onChange={(e) => setSelectedPaymentMethod(e.target.value)}
                  aria-label="Filter by payment method"
                  className={`${SELECT_CLASS} sm:w-44`}
                >
                  <option value="all">All Accounts</option>
                  <option value="cash">Cash</option>
                  <option value="bank">Bank</option>
                  <option value="digital_wallet">Digital Wallet</option>
                  <option value="unassigned">Unassigned (Legacy)</option>
                </select>
              </>
            }
          />

          {/* Data Presentation */}
          {filteredIncomes.length === 0 ? (
            <EmptyState
              icon={TrendingUp}
              iconName="income"
              title={datePreset !== 'all' && data.incomes.length > 0 ? 'No income in this period' : 'No income records yet'}
              description={
                datePreset !== 'all' || searchQuery || selectedSource !== 'all' || selectedPaymentMethod !== 'all'
                  ? 'No revenue records match the active date or search criteria.'
                  : 'Add your salary payments, freelance invoices, or other earnings to calculate your net cash flow.'
              }
              actionLabel="Log Income"
              onAction={openCreateModal}
              actionDisabled={isOffline}
              actionTitle={isOffline ? 'You are currently offline. You can view only.' : undefined}
            />
          ) : (
        <>
          {/* Mobile List */}
          <div className="md:hidden divide-y divide-black/[0.06] bg-white rounded-2xl border border-black/[0.08] overflow-hidden">
            {visibleIncomes.map((inc) => {
              const isSynced = Boolean(inc.salaryPayoutId && syncedPayoutIds.has(inc.salaryPayoutId));
              return (
                <div key={inc.id} className="cv-auto p-4 space-y-2">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <span className="font-medium text-sm text-[#1d1d1f] block truncate">{inc.title}</span>
                      <span className="text-xs text-[#6e6e73] block truncate mt-0.5">
                        {inc.source}
                        {` · ${inc.paymentMethod || 'Unassigned (Cash)'}`}
                        {isSynced ? ' · Payout Synced' : ''}
                        {inc.debtRepaymentId ? ' · Debt Collection' : ''}
                        {inc.debtOriginId ? ' · Cash Borrowed' : ''}
                      </span>
                    </div>
                    <div className="text-right shrink-0">
                      <span className="font-mono font-semibold text-sm text-[#1f7a4c] block tabular-nums">
                        +{formatCurrency(inc.amount, data.settings.currency)}
                      </span>
                      <span className="text-[11px] text-[#86868b] font-mono tabular-nums block">
                        {formatHumanDate(inc.date)}{inc.time ? ` · ${inc.time}` : ''}
                      </span>
                    </div>
                  </div>

                  {inc.notes && (
                    <p className="text-xs text-[#6e6e73] leading-relaxed">
                      {inc.notes}
                    </p>
                  )}

                  <div className="flex items-center justify-end pt-1 text-xs text-[#86868b]">
                    {isSynced ? (
                      <span className="text-xs text-[#6e6e73]">Managed via Salary Payout</span>
                    ) : (
                      <div className="flex items-center gap-1 -mr-1">
                        <ActionIconButton
                          icon={Edit3}
                          label="Edit income"
                          variant="edit"
                          disabled={isOffline}
                          onClick={() => openEditModal(inc)}
                        />
                        <ActionIconButton
                          icon={Trash2}
                          label="Delete income"
                          variant="delete"
                          disabled={isOffline}
                          onClick={() => handleDelete(inc.id)}
                        />
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {/* Desktop Table */}
          <div className="hidden md:block bg-white rounded-2xl border border-black/[0.08] overflow-hidden">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-[#fbfbfd] border-b border-black/[0.06] text-[11px] font-medium text-[#6e6e73]">
                  <th className="py-3 px-4">Title &amp; Details</th>
                  <th className="py-3 px-4">Source</th>
                  <th className="py-3 px-4">Method</th>
                  <th className="py-3 px-4">Date Received</th>
                  <th className="py-3 px-4 text-right">Amount</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-black/[0.06] text-[13px] text-[#1d1d1f]">
                {visibleIncomes.map((inc) => {
                  const isSynced = Boolean(inc.salaryPayoutId && syncedPayoutIds.has(inc.salaryPayoutId));
                  return (
                    <tr key={inc.id} className="hover:bg-[#f5f5f7]/60 transition-colors">
                      <td className="py-3 px-4">
                        <span className="font-medium text-[#1d1d1f] block">
                          {inc.title}
                          {isSynced && (
                            <span className="ml-2 text-xs font-normal text-[#0071e3]">· Payout Synced</span>
                          )}
                          {inc.debtRepaymentId && (
                            <span className="ml-2 text-xs font-normal text-[#0071e3]">· Debt Collection</span>
                          )}
                          {inc.debtOriginId && (
                            <span className="ml-2 text-xs font-normal text-[#0071e3]">· Cash Borrowed</span>
                          )}
                        </span>
                        {inc.notes && <span className="text-xs text-[#6e6e73] block mt-0.5">{inc.notes}</span>}
                      </td>
                      <td className="py-3 px-4 text-[#1d1d1f]">
                        {inc.source}
                      </td>
                      <td className="py-3 px-4 text-xs text-[#6e6e73]">
                        {inc.paymentMethod || 'Unassigned (Cash)'}
                      </td>
                      <td className="py-3 px-4 font-mono text-xs text-[#6e6e73] tabular-nums">
                        {formatHumanDate(inc.date)} {inc.time ? `· ${inc.time}` : ''}
                      </td>
                      <td className="py-3 px-4 text-right font-mono font-semibold text-[#1f7a4c] tabular-nums">
                        +{formatCurrency(inc.amount, data.settings.currency)}
                      </td>
                      <td className="py-3 px-4 text-right">
                        {isSynced ? (
                          <span
                            className="text-xs text-[#86868b]"
                            title="Manage or delete this payout inside the Salary section"
                          >
                            Managed in Salary
                          </span>
                        ) : (
                          <div className="inline-flex items-center justify-end gap-0.5">
                            <ActionIconButton
                              icon={Edit3}
                              label="Edit income"
                              variant="edit"
                              disabled={isOffline}
                              onClick={() => openEditModal(inc)}
                            />
                            <ActionIconButton
                              icon={Trash2}
                              label="Delete income"
                              variant="delete"
                              disabled={isOffline}
                              onClick={() => handleDelete(inc.id)}
                            />
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {filteredIncomes.length > visibleIncomes.length && (
            <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 rounded-2xl bg-[#fbfbfd] border border-black/[0.06]">
              <span className="text-xs text-[#6e6e73] font-mono tabular-nums">
                Showing {visibleIncomes.length} of {filteredIncomes.length} income entries
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setVisibleLimit(limit => limit + 50)}
                  className={SECONDARY_BUTTON_CLASS}
                >
                  Show 50 more
                </button>
                <button
                  type="button"
                  onClick={() => setVisibleLimit(filteredIncomes.length)}
                  className="min-h-[40px] px-3 py-2 text-xs font-medium text-[#0071e3] hover:bg-[#e8f2ff] rounded-xl transition-colors cursor-pointer"
                >
                  Show all
                </button>
              </div>
            </div>
          )}
        </>
      )}
        </>
      )}

      {/* Modal Add / Edit Income */}
      <Modal
        isOpen={isModalOpen}
        onClose={() => { if (!isSubmitting) setIsModalOpen(false); }}
        disableClose={isSubmitting}
        title={editingIncome ? 'Edit Income' : 'Log Income'}
        subtitle="Record received earnings and revenue source."
        footer={
          <>
            <button
              type="button"
              disabled={isSubmitting}
              onClick={() => {
                if (!isSubmitting) setIsModalOpen(false);
              }}
              className={SECONDARY_BUTTON_CLASS}
            >
              Cancel
            </button>
            <button
              type="submit"
              form={incomeFormId}
              disabled={isSubmitting || isOffline}
              className={PRIMARY_BUTTON_CLASS}
            >
              {isSubmitting ? 'Saving…' : (editingIncome ? 'Update Income' : 'Save Income')}
            </button>
          </>
        }
      >
        <form id={incomeFormId} onSubmit={handleSubmit} className="space-y-4">
          {isOffline && (
            <div className="p-3 text-xs bg-[#f5f5f7] border border-black/[0.08] text-[#6e6e73] rounded-xl flex items-center gap-2">
              <WifiOff className="w-3.5 h-3.5 shrink-0" />
              <span>You are currently offline. You can view only.</span>
            </div>
          )}

          {editingIncome?.debtRepaymentId && (
            <div className="p-3 text-xs bg-[#e8f2ff] border border-[#0071e3]/20 text-[#004c99] rounded-xl leading-relaxed">
              This income entry is linked to a Debt collection. Updating the amount or date automatically updates the Debt balance and status.
            </div>
          )}

          {editingIncome?.debtOriginId && (
            <div className="p-3 text-xs bg-[#e8f2ff] border border-[#0071e3]/20 text-[#004c99] rounded-xl leading-relaxed">
              This income entry originated from a Cash Borrowed Debt. Updating the amount or date automatically updates the linked Debt.
            </div>
          )}

          {formError && (
            <div className="p-3 text-xs bg-[#fef2f2] border border-[#c92a2a]/20 text-[#991b1b] rounded-xl font-medium">
              {formError}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label className={LABEL_CLASS}>Title *</label>
              <input
                type="text"
                required
                maxLength={120}
                placeholder="e.g. Monthly Salary"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                className={INPUT_CLASS}
              />
            </div>
            <div>
              <label className={LABEL_CLASS}>Amount ({data.settings.currency}) *</label>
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
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
            <div>
              <label className={LABEL_CLASS}>Source</label>
              <select
                value={source}
                onChange={(e) => setSource(e.target.value)}
                disabled={Boolean(editingIncome?.debtRepaymentId || editingIncome?.debtOriginId)}
                title={
                  editingIncome?.debtRepaymentId
                    ? 'Debt-linked income source must remain Debt Collection.'
                    : editingIncome?.debtOriginId
                      ? 'Debt-linked income source must remain Debt Borrowed.'
                      : undefined
                }
                className={`${SELECT_CLASS} disabled:opacity-60 disabled:cursor-not-allowed`}
              >
                {modalSourceOptions.map(s => (
                  <option key={s} value={s}>{s}</option>
                ))}
              </select>
            </div>
            <div>
              <label className={LABEL_CLASS}>Date Received</label>
              <input
                type="date"
                value={date}
                onChange={(e) => setDate(e.target.value)}
                className={INPUT_CLASS}
              />
            </div>
            <div>
              <label className={LABEL_CLASS}>Time (HH:mm)</label>
              <input
                type="time"
                value={time}
                onChange={(e) => setTime(e.target.value)}
                className={MONO_INPUT_CLASS}
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label className={LABEL_CLASS}>Received Into (Payment Method)</label>
              <select
                value={paymentMethod}
                onChange={(e) => setPaymentMethod(e.target.value as IncomePaymentMethod | '')}
                className={SELECT_CLASS}
              >
                {editingIncome && !editingIncome.paymentMethod && (
                  <option value="">Unassigned (Cash fallback)</option>
                )}
                {INCOME_PAYMENT_METHODS.map(pm => (
                  <option key={pm} value={pm}>{pm}</option>
                ))}
              </select>
            </div>
            <div>
              <label className={LABEL_CLASS}>Notes</label>
              <input
                type="text"
                maxLength={500}
                placeholder="Optional details"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                className={INPUT_CLASS}
              />
            </div>
          </div>
        </form>
      </Modal>

      <ConfirmDialog
        isOpen={deleteTargetId !== null}
        title="Delete Income Record"
        message={(() => {
          const target = data.incomes.find(i => i.id === deleteTargetId);
          if (target?.debtRepaymentId) {
            return 'Deleting this Debt-linked income will also remove the linked collection record and restore the Debt remaining balance. Continue?';
          }
          if (target?.debtOriginId) {
            return 'Deleting this Cash Borrowed income will also remove the linked Debt record and any repayment history. Continue?';
          }
          return 'Are you sure you want to permanently delete this income entry from your records?';
        })()}
        confirmLabel="Delete Income"
        isLoading={isDeleting}
        error={deleteError}
        onConfirm={async () => {
          if (!deleteTargetId || isDeleting) return;
          setIsDeleting(true);
          setDeleteError(null);
          try {
            await data.deleteIncome(deleteTargetId);
            setDeleteTargetId(null);
          } catch (err) {
            if (import.meta.env?.DEV) {
              console.error('Delete income failed:', err);
            }
            setDeleteError(sanitizeDatabaseErrorMessage(err, 'Failed to delete income record.'));
          } finally {
            setIsDeleting(false);
          }
        }}
        onCancel={() => {
          setDeleteError(null);
          setDeleteTargetId(null);
        }}
      />

      <SectionActivityLogModal
        isOpen={isActivityLogOpen}
        onClose={() => setIsActivityLogOpen(false)}
        section="income"
      />
    </div>
  );
};
