import React, { useDeferredValue, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Banknote,
  Briefcase,
  CalendarCheck,
  ChevronLeft,
  ChevronRight,
  Clock,
  Edit3,
  History,
  Plus,
  Trash2,
  UserX,
  Wallet,
  WifiOff
} from 'lucide-react';
import { motion, useReducedMotion } from 'motion/react';
import { useConnectivity } from '../../hooks/useOnlineStatus';
import { useXOSData } from '../../hooks/useXOSData';
import {
  AttendanceDayType,
  AttendanceRecord,
  AttendanceStatus,
  SelectableAttendanceStatus
} from '../../types';
import {
  buildDateWiseAttendanceSummary,
  calculateAttendanceOverviewSummary,
  calculateDailyEarnedSalary,
  filterRecordsByDateRange,
  getActiveMonthFromDateFilter,
  isSalaryConfigured,
  resolveAttendanceDayType,
  resolveAttendanceRecordSalary,
  resolveMonthFilterState
} from '../../utils/calculations';
import { formatCurrency, formatHumanDate, getIstTodayString } from '../../utils/formatters';
import { MOTION_EASINGS, MOTION_TIMINGS } from '../../utils/motion';
import { sanitizeDatabaseErrorMessage } from '../../utils/authValidation';
import { EmptyState } from '../common/EmptyState';
import { ConfirmDialog } from '../common/ConfirmDialog';
import { SectionErrorState, getSectionFetchError } from '../common/SectionErrorState';
import {
  SectionDateFilterBar,
  SectionDatePreset,
  formatSectionPeriodLabel
} from '../common/SectionDateFilterBar';
import { SectionActivityLogModal } from '../activity/SectionActivityLogModal';
import {
  ActionIconButton,
  FilterBar,
  INPUT_CLASS,
  LABEL_CLASS,
  MONO_INPUT_CLASS,
  Modal,
  PRIMARY_BUTTON_CLASS,
  PageHeader,
  SECONDARY_BUTTON_CLASS,
  SELECT_CLASS,
  SectionCard,
  SegmentedControl
} from '../ui';

const STATUS_TEXT_TONE: Record<AttendanceStatus, string> = {
  Present: 'text-[#1f7a4c] dark:text-emerald-400',
  Absent: 'text-[#c92a2a] dark:text-red-400',
  Leave: 'text-[#a16207] dark:text-amber-400',
  Holiday: 'text-[#0071e3] dark:text-sky-400'
};

const DAY_TYPE_OPTIONS: { id: AttendanceDayType; label: string }[] = [
  { id: 'full_day', label: 'Full Day' },
  { id: 'half_day', label: 'Half Day' }
];

type AttendanceStatusFilter = 'all' | AttendanceStatus;

function formatAttendanceStatusLabel(rec: AttendanceRecord): string {
  if (rec.status === 'Present') {
    return resolveAttendanceDayType(rec) === 'half_day' ? 'Present · Half Day' : 'Present · Full Day';
  }
  if (rec.status === 'Leave') {
    return 'Leave (Legacy)';
  }
  return rec.status;
}

export const WorkView: React.FC = () => {
  const { isOffline } = useConnectivity();
  const data = useXOSData();
  const prefersReducedMotion = useReducedMotion();
  const salaryConfig = data.settings.salaryConfig;
  const currency = data.settings.currency;
  const salaryConfigured = isSalaryConfigured(salaryConfig);

  const todayStr = getIstTodayString();
  const [currentYear, setCurrentYear] = useState(() => Number(todayStr.slice(0, 4)));
  const [currentMonth, setCurrentMonth] = useState(() => Number(todayStr.slice(5, 7)) - 1);
  const [datePreset, setDatePreset] = useState<SectionDatePreset>('this_month');
  const [customStart, setCustomStart] = useState('');
  const [customEnd, setCustomEnd] = useState('');

  const [statusFilter, setStatusFilter] = useState<AttendanceStatusFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const deferredSearchQuery = useDeferredValue(searchQuery);
  const [visibleLimit, setVisibleLimit] = useState(50);

  const [deleteTargetId, setDeleteTargetId] = useState<string | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [pageError, setPageError] = useState<string | null>(null);

  const baseFormId = useId();
  const monthInputId = useId();
  const [modalSeq, setModalSeq] = useState(0);
  const attendanceFormId = `${baseFormId}-attendance-${modalSeq}`;

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingRecord, setEditingRecord] = useState<AttendanceRecord | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const isSubmittingRef = useRef(false);
  const [formError, setFormError] = useState<string | null>(null);

  const [date, setDate] = useState(todayStr);
  const [status, setStatus] = useState<SelectableAttendanceStatus>('Present');
  const [dayType, setDayType] = useState<AttendanceDayType>('full_day');
  const [addonSalary, setAddonSalary] = useState('0');
  const [notes, setNotes] = useState('');
  const [isActivityLogOpen, setIsActivityLogOpen] = useState(false);

  useEffect(() => {
    setVisibleLimit(50);
  }, [datePreset, customStart, customEnd, statusFilter, deferredSearchQuery]);

  const monthName = new Date(currentYear, currentMonth, 1).toLocaleDateString('en-US', {
    month: 'long',
    year: 'numeric'
  });

  const activeMonthInput = useMemo(
    () => getActiveMonthFromDateFilter(datePreset, customStart, customEnd),
    [datePreset, customStart, customEnd]
  );

  const handleDatePresetChange = (nextPreset: SectionDatePreset) => {
    setDatePreset(nextPreset);
    const todayYear = Number(todayStr.slice(0, 4));
    const todayMonthIdx = Number(todayStr.slice(5, 7)) - 1;
    if (nextPreset === 'today' || nextPreset === 'this_month') {
      setCurrentYear(todayYear);
      setCurrentMonth(todayMonthIdx);
    } else if (nextPreset === 'last_month') {
      const prev = new Date(todayYear, todayMonthIdx - 1, 1);
      setCurrentYear(prev.getFullYear());
      setCurrentMonth(prev.getMonth());
    }
  };

  const handleMonthInputChange = (monthStr: string) => {
    const resolved = resolveMonthFilterState(monthStr);
    setDatePreset(resolved.preset);
    setCustomStart(resolved.customStart);
    setCustomEnd(resolved.customEnd);
    if (/^\d{4}-\d{2}$/.test(monthStr)) {
      const y = Number(monthStr.slice(0, 4));
      const m = Number(monthStr.slice(5, 7)) - 1;
      if (Number.isFinite(y) && Number.isFinite(m) && m >= 0 && m <= 11) {
        setCurrentYear(y);
        setCurrentMonth(m);
      }
    }
  };

  const periodAttendance = useMemo(
    () => filterRecordsByDateRange(data.attendance, datePreset, customStart, customEnd),
    [data.attendance, datePreset, customStart, customEnd]
  );

  const overview = useMemo(
    () =>
      calculateAttendanceOverviewSummary(
        data.attendance,
        data.salaryPayouts,
        salaryConfig,
        datePreset,
        customStart,
        customEnd
      ),
    [data.attendance, data.salaryPayouts, salaryConfig, datePreset, customStart, customEnd]
  );

  const periodPayouts = useMemo(
    () =>
      filterRecordsByDateRange(
        data.salaryPayouts.map((p) => ({ ...p, date: p.periodStart })),
        datePreset,
        customStart,
        customEnd
      ).sort((a, b) => (b.paidAt || b.periodStart).localeCompare(a.paidAt || a.periodStart)),
    [data.salaryPayouts, datePreset, customStart, customEnd]
  );

  const dateWiseRows = useMemo(
    () => buildDateWiseAttendanceSummary(periodAttendance, salaryConfig),
    [periodAttendance, salaryConfig]
  );

  const filteredDateWiseRows = useMemo(() => {
    const q = deferredSearchQuery.trim().toLowerCase();
    return dateWiseRows.filter((row) => {
      if (statusFilter !== 'all' && row.status !== statusFilter) return false;
      if (q) {
        const hay = `${row.date} ${row.status} ${row.dayType || ''} ${row.notes}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [dateWiseRows, statusFilter, deferredSearchQuery]);

  const visibleRows = useMemo(
    () => filteredDateWiseRows.slice(0, visibleLimit),
    [filteredDateWiseRows, visibleLimit]
  );

  const activePeriodLabel = formatSectionPeriodLabel(datePreset, customStart, customEnd);

  const attendanceByDate = useMemo(
    () => new Map(data.attendance.map((r) => [r.date, r])),
    [data.attendance]
  );

  const applyRecordToForm = (existing: AttendanceRecord | null, targetDate: string) => {
    setEditingRecord(existing);
    setDate(targetDate);
    if (existing) {
      setStatus(existing.status === 'Leave' ? 'Absent' : existing.status);
      setDayType(resolveAttendanceDayType(existing));
      setAddonSalary(
        existing.addonSalary !== undefined && existing.addonSalary !== null
          ? String(existing.addonSalary)
          : '0'
      );
      setNotes(existing.notes || '');
    } else {
      setStatus('Present');
      setDayType('full_day');
      setAddonSalary('0');
      setNotes('');
    }
  };

  const openLogModalForDate = (dStr: string) => {
    const currentIstToday = getIstTodayString();
    if (dStr > currentIstToday) {
      setPageError('Attendance cannot be logged for future dates.');
      return;
    }
    isSubmittingRef.current = false;
    setPageError(null);
    setFormError(null);
    setIsSubmitting(false);
    applyRecordToForm(attendanceByDate.get(dStr) || null, dStr);
    setModalSeq((seq) => seq + 1);
    setIsModalOpen(true);
  };

  const handlePrevMonth = () => {
    if (currentMonth === 0) {
      setCurrentMonth(11);
      setCurrentYear(currentYear - 1);
    } else {
      setCurrentMonth(currentMonth - 1);
    }
  };

  const handleNextMonth = () => {
    if (currentMonth === 11) {
      setCurrentMonth(0);
      setCurrentYear(currentYear + 1);
    } else {
      setCurrentMonth(currentMonth + 1);
    }
  };

  const effectiveDailyRate =
    typeof editingRecord?.dailyBaseSalary === 'number'
      ? editingRecord.dailyBaseSalary
      : salaryConfig.dailyBaseSalary;

  const previewEarned = useMemo(
    () =>
      calculateDailyEarnedSalary(status, dayType, {
        dailyBaseSalary: effectiveDailyRate,
        addonSalary: parseFloat(addonSalary) || 0,
        addonEnabled: (parseFloat(addonSalary) || 0) > 0
      }).dailyEarnedSalary,
    [status, dayType, effectiveDailyRate, addonSalary]
  );

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmittingRef.current || isSubmitting) return;
    if (isOffline) {
      setFormError('You are currently offline. You can view only.');
      return;
    }
    const currentIstToday = getIstTodayString();
    if (date > currentIstToday) {
      setFormError('Attendance cannot be logged for future dates.');
      return;
    }

    const targetExisting = attendanceByDate.get(date) || null;
    isSubmittingRef.current = true;
    setFormError(null);
    setIsSubmitting(true);
    try {
      const parsedAddon = status === 'Present' ? Math.max(0, parseFloat(addonSalary) || 0) : 0;
      await data.upsertAttendanceRecord({
        id: targetExisting?.id,
        date,
        status,
        dayType: status === 'Present' ? dayType : undefined,
        dailyBaseSalary: targetExisting?.dailyBaseSalary,
        addonSalary: parsedAddon,
        addonEnabled: parsedAddon > 0,
        salaryOverrideEnabled: false,
        salaryOverrideAmount: undefined,
        notes: notes.trim()
      });

      setIsModalOpen(false);
    } catch (err) {
      setFormError(sanitizeDatabaseErrorMessage(err, 'Failed to save attendance record.'));
    } finally {
      isSubmittingRef.current = false;
      setIsSubmitting(false);
    }
  };

  const handleDelete = (id: string) => {
    setDeleteError(null);
    setDeleteTargetId(id);
  };

  const isMondayStart = data.settings.weekStartDay === 'Monday';

  const calendarCells = useMemo(() => {
    const daysInMonth = new Date(currentYear, currentMonth + 1, 0).getDate();
    const rawFirstDayOfWeek = new Date(currentYear, currentMonth, 1).getDay();
    const leadingBlankCount = isMondayStart ? (rawFirstDayOfWeek + 6) % 7 : rawFirstDayOfWeek;

    const cells: (string | null)[] = [];
    for (let i = 0; i < leadingBlankCount; i++) {
      cells.push(null);
    }
    for (let day = 1; day <= daysInMonth; day++) {
      const dStr = `${currentYear}-${String(currentMonth + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      cells.push(dStr);
    }
    return cells;
  }, [currentYear, currentMonth, isMondayStart]);

  const dayLabels = isMondayStart
    ? ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
    : ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

  const todayRecord = attendanceByDate.get(todayStr);

  const attendanceLoadError = getSectionFetchError(data.fetchErrors, [
    'attendance_records',
    'salary_payouts',
    'salary_configs'
  ]);
  const showAttendanceErrorStage = Boolean(
    attendanceLoadError && data.attendance.length === 0 && data.salaryPayouts.length === 0
  );
  const showInitialSkeleton =
    data.isHydrating && !data.hasHydrated && data.attendance.length === 0 && !attendanceLoadError;

  const summaryCards = [
    {
      id: 'jobs',
      label: 'Jobs Completed',
      value: overview.jobsCompleted,
      icon: Briefcase,
      iconTone: 'text-[#0071e3] dark:text-sky-400',
      valueTone: 'text-[#1d1d1f]',
      sublabel: overview.hasMultipleJobsPerDay
        ? `Across ${overview.daysWorked} unique worked ${overview.daysWorked === 1 ? 'day' : 'days'}`
        : `Completed work logs across ${overview.daysWorked} ${overview.daysWorked === 1 ? 'day' : 'days'}`
    },
    {
      id: 'days',
      label: 'Days Worked',
      value: overview.daysWorked,
      icon: CalendarCheck,
      iconTone: 'text-[#1f7a4c] dark:text-emerald-400',
      valueTone: 'text-[#1d1d1f]',
      sublabel: `${overview.fullDays} Full · ${overview.halfDays} Half day${overview.halfDays === 1 ? '' : 's'}`
    },
    {
      id: 'absent',
      label: 'Absent Days',
      value: overview.absentDays,
      icon: UserX,
      iconTone: 'text-[#c92a2a] dark:text-red-400',
      valueTone: overview.absentDays > 0 ? 'text-[#c92a2a] dark:text-red-400' : 'text-[#1d1d1f]',
      sublabel: `${overview.holidayDays} Holiday${overview.holidayDays === 1 ? '' : 's'}${overview.leaveDays > 0 ? ` · ${overview.leaveDays} Legacy Leave` : ''}`
    },
    {
      id: 'earnings',
      label: 'Total Earnings',
      value: formatCurrency(overview.totalEarnings, currency),
      icon: Wallet,
      iconTone: 'text-[#1f7a4c] dark:text-emerald-400',
      valueTone: overview.totalEarnings > 0 ? 'text-[#1f7a4c] dark:text-emerald-400' : 'text-[#1d1d1f]',
      sublabel: salaryConfigured
        ? `Rate ${formatCurrency(salaryConfig.dailyBaseSalary ?? 0, currency)}/day · ${activePeriodLabel}`
        : 'Set Daily Salary in Settings → Finance'
    },
    {
      id: 'paid',
      label: 'Salary Paid',
      value: formatCurrency(overview.totalSalaryPaid, currency),
      icon: Banknote,
      iconTone: 'text-[#0071e3] dark:text-sky-400',
      valueTone: 'text-[#1d1d1f]',
      sublabel: `${overview.payoutCount} payout ${overview.payoutCount === 1 ? 'record' : 'records'} in period`
    },
    {
      id: 'pending',
      label: 'Pending Salary',
      value: formatCurrency(overview.pendingSalary, currency),
      icon: Clock,
      iconTone:
        overview.pendingSalary > 0
          ? 'text-[#a16207] dark:text-amber-400'
          : 'text-[#1f7a4c] dark:text-emerald-400',
      valueTone:
        overview.pendingSalary > 0
          ? 'text-[#0071e3] dark:text-sky-400'
          : overview.totalEarnings > 0
            ? 'text-[#1f7a4c] dark:text-emerald-400'
            : 'text-[#1d1d1f]',
      sublabel:
        overview.overpaidSalary > 0
          ? `Overpaid by ${formatCurrency(overview.overpaidSalary, currency)}`
          : overview.pendingSalary === 0 && overview.totalEarnings > 0
            ? 'Settled for selected period'
            : `Earned minus paid · ${activePeriodLabel}`
    }
  ] as const;

  const containerMotion = prefersReducedMotion
    ? {}
    : {
        initial: { opacity: 0, y: 6 },
        animate: { opacity: 1, y: 0 },
        transition: { duration: MOTION_TIMINGS.base, ease: MOTION_EASINGS.fluid }
      };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Work & Attendance"
        description="Track daily attendance, completed shifts, earnings, salary paid, and pending balance across any period."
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
              onClick={() => openLogModalForDate(todayStr)}
              type="button"
              disabled={isOffline}
              title={isOffline ? 'You are currently offline. You can view only.' : undefined}
              className={PRIMARY_BUTTON_CLASS}
            >
              <Plus className="w-4 h-4" />
              <span>{todayRecord ? 'Update Today' : 'Mark Attendance'}</span>
            </button>
          </div>
        }
      />

      <SectionDateFilterBar
        preset={datePreset}
        onPresetChange={handleDatePresetChange}
        customStart={customStart}
        customEnd={customEnd}
        onCustomStartChange={(val) => {
          setCustomStart(val);
        }}
        onCustomEndChange={(val) => {
          setCustomEnd(val);
        }}
        ariaLabel="Filter attendance by date"
        rightSlot={
          <div className="flex items-center gap-2">
            <label htmlFor={monthInputId} className="text-[11px] font-medium text-[#6e6e73] hidden sm:inline">
              Month
            </label>
            <input
              id={monthInputId}
              type="month"
              value={activeMonthInput}
              onChange={(e) => handleMonthInputChange(e.target.value)}
              aria-label="Filter attendance by specific month"
              className="min-h-[36px] px-2.5 py-1 text-xs font-mono font-medium text-[#1d1d1f] bg-white border border-black/[0.12] rounded-xl focus:outline-none focus:border-[#0071e3] focus:ring-2 focus:ring-[#0071e3]/15"
            />
          </div>
        }
      />

      {pageError && (
        <div className="p-3.5 bg-[#fef2f2] border border-[#c92a2a]/20 text-[#991b1b] text-xs rounded-2xl flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 text-[#c92a2a]" />
            <span>{pageError}</span>
          </div>
          <button
            type="button"
            onClick={() => setPageError(null)}
            className="text-[#991b1b] hover:text-[#1d1d1f] font-medium cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {attendanceLoadError && showAttendanceErrorStage && (
        <SectionErrorState
          title="Could not load attendance"
          message={attendanceLoadError}
          onRetry={data.retryFetchData}
        />
      )}

      {attendanceLoadError && !showAttendanceErrorStage && (
        <SectionErrorState
          variant="banner"
          title="Could not refresh attendance"
          message={attendanceLoadError}
          onRetry={data.retryFetchData}
        />
      )}

      {showInitialSkeleton ? (
        <div className="space-y-4 animate-pulse" aria-busy="true" aria-label="Loading attendance data">
          <div className="h-24 rounded-2xl bg-[#f5f5f7]" />
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
            {Array.from({ length: 6 }).map((_, i) => (
              <div key={i} className="h-28 rounded-2xl bg-[#f5f5f7]" />
            ))}
          </div>
          <div className="h-64 rounded-2xl bg-[#f5f5f7]" />
        </div>
      ) : !showAttendanceErrorStage && (
        <motion.div {...containerMotion} className="space-y-6">
          {/* Today Spotlight + 6 Dedicated Summary Cards */}
          <section aria-label="Attendance Summary" className="rounded-3xl bg-[#f5f5f7] p-4 sm:p-5 space-y-4">
            <div className="rounded-2xl bg-white border border-black/[0.06] p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="space-y-1 min-w-0">
                <span className="block text-[11px] font-medium text-[#6e6e73]">
                  Today · <span className="font-mono tabular-nums">{formatHumanDate(todayStr)}</span>
                </span>
                {todayRecord ? (
                  <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                    <span className={`text-lg font-semibold tracking-tight ${STATUS_TEXT_TONE[todayRecord.status]}`}>
                      {formatAttendanceStatusLabel(todayRecord)}
                    </span>
                    <span className="text-xs text-[#6e6e73] font-mono tabular-nums">
                      Earned {formatCurrency(resolveAttendanceRecordSalary(todayRecord, salaryConfig).earnedSalary, currency)}
                    </span>
                  </div>
                ) : (
                  <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                    <span className="text-base font-semibold text-[#1d1d1f]">Not marked yet</span>
                    <span className="text-xs text-[#6e6e73]">
                      Log today as Present (Full or Half Day), Absent, or Holiday.
                    </span>
                  </div>
                )}
              </div>

              <button
                onClick={() => openLogModalForDate(todayStr)}
                type="button"
                disabled={isOffline}
                title={isOffline ? 'You are currently offline. You can view only.' : undefined}
                className={`${PRIMARY_BUTTON_CLASS} self-start sm:self-center`}
              >
                {todayRecord ? 'Edit Today' : 'Mark Today'}
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
              {summaryCards.map((card) => {
                const Icon = card.icon;
                return (
                  <div
                    key={card.id}
                    className="rounded-2xl bg-white border border-black/[0.06] p-4 sm:p-5 flex flex-col justify-between gap-3"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-medium text-[#6e6e73]">{card.label}</span>
                      <Icon className={`w-4 h-4 shrink-0 ${card.iconTone}`} aria-hidden="true" />
                    </div>
                    <div className="space-y-1">
                      <div
                        className={`text-2xl sm:text-[26px] font-semibold font-mono tabular-nums tracking-[-0.025em] leading-tight ${card.valueTone}`}
                      >
                        {card.value}
                      </div>
                      <p className="text-xs text-[#6e6e73] leading-snug">{card.sublabel}</p>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          {/* Period Salary Payout Breakdown (Read-Only Linkage from Salary Payouts) */}
          {periodPayouts.length > 0 && (
            <SectionCard
              title={`Salary Payouts · ${activePeriodLabel}`}
              subtitle="Recorded payouts applied toward Salary Paid and Pending Salary for this period."
              surface="grouped"
            >
              <div className="divide-y divide-black/[0.06]">
                {periodPayouts.map((payout) => (
                  <div
                    key={payout.id}
                    className="py-2.5 first:pt-0 last:pb-0 flex flex-wrap items-center justify-between gap-2 text-xs"
                  >
                    <div className="min-w-0">
                      <span className="font-medium text-[#1d1d1f] font-mono tabular-nums">
                        {formatHumanDate(payout.periodStart)} – {formatHumanDate(payout.periodEnd)}
                      </span>
                      <span className="text-[#6e6e73] block sm:inline sm:ml-2">
                        · Paid {formatHumanDate(payout.paidAt)}
                        {payout.notes ? ` · ${payout.notes}` : ''}
                      </span>
                    </div>
                    <span className="font-mono font-semibold text-[#1f7a4c] dark:text-emerald-400 tabular-nums">
                      {formatCurrency(payout.amountPaid, currency)}
                    </span>
                  </div>
                ))}
              </div>
            </SectionCard>
          )}

          {/* Monthly Attendance Calendar */}
          <SectionCard
            title={`${monthName} Calendar`}
            subtitle="Tap any past or current date to view or update attendance and earnings."
            action={
              <div className="flex items-center gap-1.5">
                <button
                  onClick={handlePrevMonth}
                  type="button"
                  className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-xl border border-black/[0.08] bg-white hover:bg-[#f5f5f7] transition-colors text-[#1d1d1f] cursor-pointer"
                  aria-label="Previous month"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <span className="text-xs font-medium text-[#1d1d1f] font-mono px-2 tabular-nums hidden sm:inline">
                  {monthName}
                </span>
                <button
                  onClick={handleNextMonth}
                  type="button"
                  className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-xl border border-black/[0.08] bg-white hover:bg-[#f5f5f7] transition-colors text-[#1d1d1f] cursor-pointer"
                  aria-label="Next month"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
            }
          >
            <div className="grid grid-cols-7 gap-1.5 text-center text-[11px] font-medium text-[#86868b] mb-2">
              {dayLabels.map((label) => (
                <div key={label}>{label}</div>
              ))}
            </div>

            <div className="grid grid-cols-7 gap-1 sm:gap-1.5">
              {calendarCells.map((dStr, idx) => {
                if (!dStr) {
                  return <div key={`blank_${idx}`} className="h-12 sm:h-16 bg-[#fbfbfd] rounded-xl" />;
                }

                const dayNum = parseInt(dStr.split('-')[2], 10);
                const rec = attendanceByDate.get(dStr);
                const isToday = dStr === todayStr;
                const isFuture = dStr > todayStr;

                const calendarLabel = rec
                  ? rec.status === 'Present'
                    ? resolveAttendanceDayType(rec) === 'half_day'
                      ? 'Half Day'
                      : 'Full Day'
                    : rec.status
                  : '';

                const earnedOnDay = rec
                  ? resolveAttendanceRecordSalary(rec, salaryConfig).earnedSalary
                  : 0;

                return (
                  <button
                    key={dStr}
                    onClick={() => openLogModalForDate(dStr)}
                    disabled={isFuture || isOffline}
                    title={isOffline ? 'You are currently offline. You can view only.' : undefined}
                    type="button"
                    className={`h-12 sm:h-16 p-1.5 sm:p-2 rounded-xl border text-left flex flex-col justify-between transition-colors ${
                      isFuture
                        ? 'border-black/[0.04] bg-[#fbfbfd] text-[#d2d2d7] cursor-not-allowed'
                        : isOffline
                          ? 'border-black/[0.07] bg-white cursor-not-allowed opacity-85'
                          : isToday
                            ? 'ring-2 ring-[#0071e3] border-[#0071e3] bg-[#e8f2ff]/60 cursor-pointer'
                            : 'border-black/[0.07] hover:border-black/20 hover:bg-[#f5f5f7]/60 bg-white cursor-pointer'
                    }`}
                  >
                    <div className="flex items-center justify-between w-full gap-1">
                      <span
                        className={`text-[11px] sm:text-xs font-semibold font-mono tabular-nums ${
                          isToday ? 'text-[#0071e3]' : isFuture ? 'text-[#86868b]' : 'text-[#1d1d1f]'
                        }`}
                      >
                        {dayNum}
                      </span>
                      {rec && earnedOnDay > 0 && (
                        <span className="hidden lg:inline text-[10px] font-mono tabular-nums text-[#6e6e73] truncate">
                          {formatCurrency(earnedOnDay, currency)}
                        </span>
                      )}
                    </div>

                    {rec ? (
                      <span className={`text-[9px] sm:text-[10px] font-medium block truncate ${STATUS_TEXT_TONE[rec.status]}`}>
                        {calendarLabel}
                      </span>
                    ) : (
                      <span className="hidden sm:block text-[10px] text-[#86868b] opacity-0 hover:opacity-100">
                        + Log
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </SectionCard>

          {/* Date-Wise Jobs, Attendance & Earnings */}
          <div className="space-y-4">
            <FilterBar
              leading={
                <div>
                  <h3 className="text-[15px] font-semibold text-[#1d1d1f]">
                    Date-wise Attendance &amp; Earnings
                  </h3>
                  <p className="text-xs text-[#6e6e73] font-mono tabular-nums">
                    {filteredDateWiseRows.length} {filteredDateWiseRows.length === 1 ? 'day' : 'days'} · {activePeriodLabel}
                  </p>
                </div>
              }
              searchValue={searchQuery}
              onSearchChange={setSearchQuery}
              searchPlaceholder="Search notes or date…"
              searchAriaLabel="Search attendance records"
              filters={
                <select
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value as AttendanceStatusFilter)}
                  aria-label="Filter by attendance status"
                  className={`${SELECT_CLASS} sm:w-44`}
                >
                  <option value="all">All Statuses</option>
                  <option value="Present">Present</option>
                  <option value="Absent">Absent</option>
                  <option value="Holiday">Holiday</option>
                  <option value="Leave">Leave (Legacy)</option>
                </select>
              }
            />

            {filteredDateWiseRows.length === 0 ? (
              <EmptyState
                icon={CalendarCheck}
                iconName="attendance"
                title={
                  data.attendance.length > 0
                    ? 'No attendance records in this period'
                    : 'No attendance records yet'
                }
                description={
                  data.attendance.length > 0
                    ? `No attendance entries found for ${activePeriodLabel}. Switch the date filter or mark a day.`
                    : 'Mark daily attendance as Present (Full Day or Half Day), Absent, or Holiday to track work days and salary earnings.'
                }
                actionLabel="Mark Today's Attendance"
                onAction={() => openLogModalForDate(todayStr)}
                actionDisabled={isOffline}
                actionTitle={isOffline ? 'You are currently offline. You can view only.' : undefined}
              />
            ) : (
              <>
                {/* Mobile Card List */}
                <div className="md:hidden divide-y divide-black/[0.06] bg-white rounded-2xl border border-black/[0.08] overflow-hidden">
                  {visibleRows.map((row) => {
                    const rec = row.primaryRecord;
                    return (
                      <div key={row.date} className="cv-auto p-4 space-y-2.5">
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <span className="font-mono font-medium text-sm text-[#1d1d1f] tabular-nums block">
                              {formatHumanDate(row.date)}
                            </span>
                            <span className={`text-xs font-medium block mt-0.5 ${STATUS_TEXT_TONE[row.status]}`}>
                              {formatAttendanceStatusLabel(rec)}
                            </span>
                          </div>
                          <div className="text-right">
                            <span className="font-mono font-semibold text-sm text-[#1d1d1f] tabular-nums block">
                              {formatCurrency(row.earnedSalary, currency)}
                            </span>
                            <span className="text-[11px] text-[#6e6e73] font-mono tabular-nums block">
                              {row.jobsCount} {row.jobsCount === 1 ? 'job' : 'jobs'} · {row.status === 'Present' ? '1 worked day' : '0 worked days'}
                            </span>
                          </div>
                        </div>

                        {row.status === 'Present' && row.addonSalary > 0 && (
                          <div className="text-[11px] text-[#6e6e73] font-mono tabular-nums">
                            Base {formatCurrency(row.baseSalary, currency)} + Add-on {formatCurrency(row.addonSalary, currency)}
                          </div>
                        )}

                        {row.notes && (
                          <p className="text-xs text-[#6e6e73] leading-relaxed">{row.notes}</p>
                        )}

                        <div className="flex items-center justify-end gap-1 -mr-1 pt-1">
                          <ActionIconButton
                            icon={Edit3}
                            label={`Edit attendance for ${row.date}`}
                            variant="edit"
                            disabled={isOffline}
                            onClick={() => openLogModalForDate(row.date)}
                          />
                          <ActionIconButton
                            icon={Trash2}
                            label={`Delete attendance for ${row.date}`}
                            variant="delete"
                            disabled={isOffline}
                            onClick={() => handleDelete(rec.id)}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* Desktop Table */}
                <SectionCard
                  title="Date-wise Log"
                  padding="none"
                  className="hidden md:block overflow-hidden"
                >
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="bg-[#fbfbfd] border-b border-black/[0.06] text-[11px] font-medium text-[#6e6e73]">
                        <th className="py-3 px-4">Date</th>
                        <th className="py-3 px-4">Attendance</th>
                        <th className="py-3 px-4">Day Type</th>
                        <th className="py-3 px-4 text-right">Jobs</th>
                        <th className="py-3 px-4 text-right">Earned</th>
                        <th className="py-3 px-4">Notes</th>
                        <th className="py-3 px-4 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-black/[0.06] text-[13px] text-[#1d1d1f]">
                      {visibleRows.map((row) => {
                        const rec = row.primaryRecord;
                        return (
                          <tr key={row.date} className="hover:bg-[#f5f5f7]/60 transition-colors">
                            <td className="py-3 px-4 font-mono font-medium text-[#1d1d1f] tabular-nums whitespace-nowrap">
                              {formatHumanDate(row.date)}
                            </td>
                            <td className={`py-3 px-4 font-medium ${STATUS_TEXT_TONE[row.status]}`}>
                              {row.status === 'Leave' ? 'Leave (Legacy)' : row.status}
                            </td>
                            <td className="py-3 px-4 text-[#6e6e73] whitespace-nowrap">
                              {row.status === 'Present'
                                ? row.dayType === 'half_day'
                                  ? 'Half Day'
                                  : 'Full Day'
                                : '—'}
                            </td>
                            <td className="py-3 px-4 text-right font-mono tabular-nums text-[#6e6e73] whitespace-nowrap">
                              {row.jobsCount}
                            </td>
                            <td className="py-3 px-4 text-right font-mono tabular-nums whitespace-nowrap">
                              <span className="font-semibold text-[#1d1d1f]">
                                {formatCurrency(row.earnedSalary, currency)}
                              </span>
                              {row.status === 'Present' && row.addonSalary > 0 && (
                                <span className="block text-[11px] text-[#6e6e73]">
                                  incl. +{formatCurrency(row.addonSalary, currency)} add-on
                                </span>
                              )}
                            </td>
                            <td className="py-3 px-4 text-[#6e6e73]">
                              {row.notes || '—'}
                            </td>
                            <td className="py-3 px-4 text-right">
                              <div className="inline-flex items-center justify-end gap-0.5">
                                <ActionIconButton
                                  icon={Edit3}
                                  label={`Edit attendance for ${row.date}`}
                                  variant="edit"
                                  disabled={isOffline}
                                  onClick={() => openLogModalForDate(row.date)}
                                />
                                <ActionIconButton
                                  icon={Trash2}
                                  label={`Delete attendance for ${row.date}`}
                                  variant="delete"
                                  disabled={isOffline}
                                  onClick={() => handleDelete(rec.id)}
                                />
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </SectionCard>

                {filteredDateWiseRows.length > visibleRows.length && (
                  <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 rounded-2xl bg-[#fbfbfd] border border-black/[0.06]">
                    <span className="text-xs text-[#6e6e73] font-mono tabular-nums">
                      Showing {visibleRows.length} of {filteredDateWiseRows.length} attendance days
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setVisibleLimit((limit) => limit + 50)}
                        className={SECONDARY_BUTTON_CLASS}
                      >
                        Show 50 more
                      </button>
                      <button
                        type="button"
                        onClick={() => setVisibleLimit(filteredDateWiseRows.length)}
                        className="min-h-[40px] px-3 py-2 text-xs font-medium text-[#0071e3] hover:bg-[#e8f2ff] rounded-xl transition-colors cursor-pointer"
                      >
                        Show all
                      </button>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        </motion.div>
      )}

      {/* Modal Attendance Logger */}
      <Modal
        isOpen={isModalOpen}
        onClose={() => { if (!isSubmitting) setIsModalOpen(false); }}
        disableClose={isSubmitting}
        maxWidth="md"
        title={editingRecord ? 'Edit Attendance Record' : 'Mark Attendance'}
        subtitle="Select attendance status and day type."
        footer={
          <>
            <button
              type="button"
              disabled={isSubmitting}
              onClick={() => { if (!isSubmitting) setIsModalOpen(false); }}
              className={SECONDARY_BUTTON_CLASS}
            >
              Cancel
            </button>
            <button
              type="submit"
              form={attendanceFormId}
              disabled={isSubmitting || isOffline}
              className={PRIMARY_BUTTON_CLASS}
            >
              {isSubmitting ? 'Saving…' : 'Save Record'}
            </button>
          </>
        }
      >
        <form id={attendanceFormId} onSubmit={handleSubmit} className="space-y-4">
          {isOffline && (
            <div className="p-3 text-xs bg-[#f5f5f7] border border-black/[0.08] text-[#6e6e73] rounded-xl flex items-center gap-2">
              <WifiOff className="w-3.5 h-3.5 shrink-0" />
              <span>You are currently offline. You can view only.</span>
            </div>
          )}

          {formError && (
            <div className="p-3 bg-[#fef2f2] border border-[#c92a2a]/20 text-[#991b1b] text-xs rounded-xl flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 text-[#c92a2a]" />
              <span>{formError}</span>
            </div>
          )}

          {editingRecord?.status === 'Leave' && (
            <div className="p-3 bg-[#fefce8] border border-[#a16207]/20 text-[#854d0e] text-xs rounded-xl">
              Legacy Leave record — saving will update this entry to Present, Absent, or Holiday.
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label className={LABEL_CLASS}>Date</label>
              <input
                type="date"
                required
                max={todayStr}
                value={date}
                onChange={(e) => {
                  const nextDate = e.target.value;
                  applyRecordToForm(attendanceByDate.get(nextDate) || null, nextDate);
                }}
                className={INPUT_CLASS}
              />
            </div>

            <div>
              <label className={LABEL_CLASS}>Status</label>
              <select
                value={status}
                onChange={(e) => setStatus(e.target.value as SelectableAttendanceStatus)}
                className={SELECT_CLASS}
              >
                <option value="Present">Present</option>
                <option value="Absent">Absent</option>
                <option value="Holiday">Holiday</option>
              </select>
            </div>
          </div>

          {status === 'Present' && (
            <div className="space-y-3 p-3.5 bg-[#f5f5f7] rounded-2xl">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-[#6e6e73]">Day Type</span>
                <span className="text-xs font-mono font-semibold text-[#1d1d1f] tabular-nums">
                  {salaryConfigured || typeof effectiveDailyRate === 'number'
                    ? formatCurrency(previewEarned, currency)
                    : 'Set Daily Salary in Settings'}
                </span>
              </div>
              <SegmentedControl
                options={DAY_TYPE_OPTIONS}
                value={dayType}
                onChange={setDayType}
                ariaLabel="Attendance day type"
                fullWidth
                size="md"
              />
              <p className="text-[11px] text-[#6e6e73]">
                {dayType === 'full_day' ? 'Full Day earns 100% of daily salary.' : 'Half Day earns 50% of daily salary.'}
              </p>

              <div className="pt-2 border-t border-black/[0.06] space-y-1.5">
                <label className={LABEL_CLASS}>Add-on Salary ({currency})</label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  placeholder="0.00"
                  value={addonSalary}
                  onChange={(e) => setAddonSalary(e.target.value)}
                  className={MONO_INPUT_CLASS}
                />
                <p className="text-[11px] text-[#6e6e73]">Extra earnings for this attendance day.</p>
              </div>
            </div>
          )}

          {status !== 'Present' && (
            <div className="p-3 bg-[#f5f5f7] rounded-xl text-xs text-[#6e6e73] flex items-center justify-between">
              <span>Earned for {status}</span>
              <span className="font-mono font-semibold text-[#1d1d1f] tabular-nums">
                {formatCurrency(0, currency)}
              </span>
            </div>
          )}

          <div>
            <label className={LABEL_CLASS}>Notes</label>
            <input
              type="text"
              maxLength={500}
              placeholder="Optional note"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              className={INPUT_CLASS}
            />
          </div>
        </form>
      </Modal>

      <ConfirmDialog
        isOpen={deleteTargetId !== null}
        title="Delete Attendance Record"
        message="Are you sure you want to delete this attendance entry? Monthly salary and attendance totals will update automatically."
        confirmLabel="Delete Record"
        isLoading={isDeleting}
        error={deleteError}
        onConfirm={async () => {
          if (!deleteTargetId || isDeleting) return;
          setIsDeleting(true);
          setDeleteError(null);
          try {
            await data.deleteAttendanceRecord(deleteTargetId);
            setDeleteTargetId(null);
          } catch (err) {
            setDeleteError(sanitizeDatabaseErrorMessage(err, 'Failed to delete attendance record.'));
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
        section="attendance"
      />
    </div>
  );
};
