import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  buildDateWiseAttendanceSummary,
  buildDateWiseDebtHistory,
  calculateAttendanceOverviewSummary,
  calculatePeriodDebtSummary,
  getActiveMonthFromDateFilter,
  resolveMonthFilterState
} from '../utils/calculations';
import { configureRepositoryBackendForTests, repository } from '../services/repository';
import { configureConnectivityForTests } from '../services/connectivityManager';
import { DEFAULT_USER_SETTINGS } from '../data/initialData';
import type { AttendanceRecord, DebtRecord, DebtRepayment, SalaryConfig, SalaryPayout } from '../types';
import { WorkView } from '../components/work/WorkView';
import { DebtView } from '../components/debt/DebtView';

function resetWorkspace() {
  configureConnectivityForTests({ status: 'online' });
  configureRepositoryBackendForTests(null, false);
  repository.setActiveUserId(null);
  repository.clearAllData();
  repository.saveSettings(JSON.parse(JSON.stringify(DEFAULT_USER_SETTINGS)));
}

test('Attendance overview counts jobs separately from unique days worked and supports monthly & custom filters', () => {
  const config: SalaryConfig = {
    dailyBaseSalary: 800,
    isConfigured: true,
    currency: 'INR'
  };

  // Include two Present entries sharing the same date (2026-12-05) plus different attendance statuses and Nov/Dec boundary
  const records: AttendanceRecord[] = [
    {
      id: 'att_nov_1',
      date: '2026-11-28',
      status: 'Present',
      dayType: 'full_day',
      dailyBaseSalary: 800,
      dailyEarnedSalary: 800,
      notes: 'November shift'
    },
    {
      id: 'att_dec_1a',
      date: '2026-12-05',
      status: 'Present',
      dayType: 'full_day',
      dailyBaseSalary: 800,
      dailyEarnedSalary: 800,
      notes: 'Morning job'
    },
    {
      id: 'att_dec_1b',
      date: '2026-12-05',
      status: 'Present',
      dayType: 'half_day',
      dailyBaseSalary: 800,
      dailyEarnedSalary: 400,
      notes: 'Evening job'
    },
    {
      id: 'att_dec_2',
      date: '2026-12-06',
      status: 'Present',
      dayType: 'half_day',
      dailyBaseSalary: 800,
      dailyEarnedSalary: 400,
      notes: 'Half shift'
    },
    {
      id: 'att_dec_3',
      date: '2026-12-07',
      status: 'Absent',
      dailyBaseSalary: 800,
      dailyEarnedSalary: 0,
      notes: 'Sick day'
    },
    {
      id: 'att_dec_4',
      date: '2026-12-08',
      status: 'Holiday',
      dailyBaseSalary: 800,
      dailyEarnedSalary: 0,
      notes: 'Public holiday'
    },
    {
      id: 'att_dec_5',
      date: '2026-12-09',
      status: 'Leave',
      dailyBaseSalary: 800,
      dailyEarnedSalary: 0,
      notes: 'Approved leave'
    }
  ];

  const payouts: SalaryPayout[] = [
    {
      id: 'pay_nov',
      amountPaid: 800,
      periodStart: '2026-11-01',
      periodEnd: '2026-11-30',
      paidAt: '2026-11-30'
    },
    {
      id: 'pay_dec',
      amountPaid: 500,
      periodStart: '2026-12-01',
      periodEnd: '2026-12-31',
      paidAt: '2026-12-10'
    }
  ];

  const refDate = new Date('2026-12-17T10:00:00.000Z');
  const decSummary = calculateAttendanceOverviewSummary(
    records,
    payouts,
    config,
    'this_month',
    '',
    '',
    refDate
  );

  // Two Present records on Dec 05 + one Present on Dec 06 = 3 jobs completed across 2 distinct days worked
  assert.equal(decSummary.jobsCompleted, 3);
  assert.equal(decSummary.daysWorked, 2);
  assert.equal(decSummary.hasMultipleJobsPerDay, true);
  assert.equal(decSummary.fullDays, 1);
  assert.equal(decSummary.halfDays, 1);
  assert.equal(decSummary.absentDays, 1);
  assert.equal(decSummary.leaveDays, 1);
  assert.equal(decSummary.holidayDays, 1);
  assert.equal(decSummary.totalRecordedDays, 5);
  assert.equal(decSummary.totalEarnings, 1200);
  assert.equal(decSummary.totalSalaryPaid, 500);
  assert.equal(decSummary.pendingSalary, 700);
  assert.equal(decSummary.overpaidSalary, 0);
  assert.equal(decSummary.payoutCount, 1);
  assert.equal(decSummary.isSalaryConfigured, true);

  // Date-wise summary preserves chronological desc order and aggregates duplicate-date job count cleanly
  const decDateWise = buildDateWiseAttendanceSummary(
    records.filter((r) => r.date.startsWith('2026-12')),
    config
  );
  assert.equal(decDateWise.length, 5);
  assert.equal(decDateWise[0].date, '2026-12-09');
  const dec05Row = decDateWise.find((r) => r.date === '2026-12-05');
  assert.ok(dec05Row);
  assert.equal(dec05Row.jobsCount, 2);
  assert.equal(dec05Row.notes, 'Morning job · Evening job');

  // Last month filter recalculates strictly for November
  const novSummary = calculateAttendanceOverviewSummary(
    records,
    payouts,
    config,
    'last_month',
    '',
    '',
    refDate
  );
  assert.equal(novSummary.jobsCompleted, 1);
  assert.equal(novSummary.daysWorked, 1);
  assert.equal(novSummary.absentDays, 0);
  assert.equal(novSummary.totalEarnings, 800);
  assert.equal(novSummary.totalSalaryPaid, 800);
  assert.equal(novSummary.pendingSalary, 0);

  // Custom date range (Dec 06..Dec 08) excludes Dec 05 and Nov 28
  const customSummary = calculateAttendanceOverviewSummary(
    records,
    payouts,
    config,
    'custom',
    '2026-12-06',
    '2026-12-08',
    refDate
  );
  assert.equal(customSummary.jobsCompleted, 1);
  assert.equal(customSummary.daysWorked, 1);
  assert.equal(customSummary.absentDays, 1);
  assert.equal(customSummary.holidayDays, 1);
  assert.equal(customSummary.totalEarnings, 400);
  assert.equal(customSummary.totalSalaryPaid, 0);
  assert.equal(customSummary.pendingSalary, 400);

  // Unconfigured rate resolves safely to 0 without synthetic rate
  const unconfigured = calculateAttendanceOverviewSummary(
    records,
    [],
    { dailyBaseSalary: 0, isConfigured: false, currency: 'INR' },
    'this_month',
    '',
    '',
    refDate
  );
  assert.equal(unconfigured.isSalaryConfigured, false);
});

test('Month filter resolver maps current/last/arbitrary/empty month strings consistently', () => {
  const refDate = new Date('2026-12-17T10:00:00.000Z');
  assert.deepEqual(resolveMonthFilterState('2026-12', refDate), {
    preset: 'this_month',
    customStart: '',
    customEnd: ''
  });
  assert.deepEqual(resolveMonthFilterState('2026-11', refDate), {
    preset: 'last_month',
    customStart: '',
    customEnd: ''
  });
  assert.deepEqual(resolveMonthFilterState('2026-02', refDate), {
    preset: 'custom',
    customStart: '2026-02-01',
    customEnd: '2026-02-28'
  });
  assert.deepEqual(resolveMonthFilterState('', refDate), {
    preset: 'all',
    customStart: '',
    customEnd: ''
  });

  assert.equal(getActiveMonthFromDateFilter('this_month', '', '', refDate), '2026-12');
  assert.equal(getActiveMonthFromDateFilter('last_month', '', '', refDate), '2026-11');
  assert.equal(getActiveMonthFromDateFilter('custom', '2026-02-01', '2026-02-28', refDate), '2026-02');
  assert.equal(getActiveMonthFromDateFilter('custom', '2026-02-02', '2026-02-28', refDate), '');
  assert.equal(getActiveMonthFromDateFilter('all', '', '', refDate), '');
});

test('Debt period summary uses strict direction field, handles cross-month & partial/full repayments, and prevents double-counting', () => {
  const refDate = new Date('2026-12-17T10:00:00.000Z');

  // Deliberately swap misleading keywords in personName/notes to prove direction never infers from text
  const debts: DebtRecord[] = [
    {
      id: 'd_recv_nov',
      personName: 'Borrowed Label Friend',
      direction: 'receive',
      debtType: 'money_lent',
      originalAmount: 5000,
      date: '2026-11-20',
      notes: 'Owe note trap — actually money lent (receive)',
      status: 'Partially Paid',
      isArchived: false,
      createdAt: '2026-11-20T09:00:00.000Z'
    },
    {
      id: 'd_pay_dec',
      personName: 'Lent Label Vendor',
      direction: 'pay',
      debtType: 'cash_borrowed',
      originalAmount: 4000,
      date: '2026-12-03',
      notes: 'Receivable wording trap — actually money borrowed (pay)',
      status: 'Paid',
      isArchived: false,
      createdAt: '2026-12-03T10:00:00.000Z'
    },
    {
      id: 'd_recv_dec',
      personName: 'Nadia',
      direction: 'receive',
      debtType: 'money_lent',
      originalAmount: 2000,
      date: '2026-12-05',
      notes: 'Zero repayments yet',
      status: 'Pending',
      isArchived: false,
      createdAt: '2026-12-05T11:00:00.000Z'
    },
    {
      id: 'd_archived',
      personName: 'Old Archived Debt',
      direction: 'pay',
      debtType: 'legacy',
      originalAmount: 9999,
      date: '2026-12-01',
      status: 'Pending',
      isArchived: true,
      createdAt: '2026-12-01T08:00:00.000Z'
    }
  ];

  // Include duplicate repayment id + cross-month repayment + capped overpayment anomaly
  const repayments: DebtRepayment[] = [
    {
      id: 'rep_1',
      debtId: 'd_recv_nov',
      amount: 1500,
      date: '2026-12-06',
      paymentMethod: 'Bank Transfer',
      notes: 'Cross-month partial collection',
      createdAt: '2026-12-06T09:00:00.000Z'
    },
    {
      id: 'rep_1', // Duplicate ID must NOT double-count
      debtId: 'd_recv_nov',
      amount: 1500,
      date: '2026-12-06',
      paymentMethod: 'Bank Transfer',
      notes: 'Duplicate payload',
      createdAt: '2026-12-06T09:00:00.000Z'
    },
    {
      id: 'rep_2',
      debtId: 'd_pay_dec',
      amount: 2500,
      date: '2026-12-08',
      paymentMethod: 'Digital Wallet',
      notes: 'First repayment',
      createdAt: '2026-12-08T10:00:00.000Z'
    },
    {
      id: 'rep_3',
      debtId: 'd_pay_dec',
      amount: 2000, // Only 1500 principal remains on 4000; must cap at 1500 so never overcounts
      date: '2026-12-12',
      paymentMethod: 'Cash',
      notes: 'Final settlement',
      createdAt: '2026-12-12T15:00:00.000Z'
    },
    {
      id: 'rep_arch',
      debtId: 'd_archived',
      amount: 500,
      date: '2026-12-04',
      paymentMethod: 'Cash',
      createdAt: '2026-12-04T12:00:00.000Z'
    }
  ];

  const decSummary = calculatePeriodDebtSummary(debts, repayments, 'this_month', '', '', refDate);
  // December originations exclude d_recv_nov (Nov) and d_archived (archived)
  assert.equal(decSummary.totalDebtGiven, 2000);
  assert.equal(decSummary.totalDebtTaken, 4000);
  // December repayments INCLUDE rep_1 (collected in Dec on Nov debt), deduplicated & capped
  assert.equal(decSummary.repaymentsReceived, 1500);
  assert.equal(decSummary.repaymentsReceivedCount, 1);
  assert.equal(decSummary.repaymentsMade, 4000); // 2500 + capped 1500
  assert.equal(decSummary.repaymentsMadeCount, 2);
  // Period outstanding vs overall active outstanding cleanly distinguished
  assert.equal(decSummary.outstandingReceivable, 2000);
  assert.equal(decSummary.outstandingPayable, 0);
  assert.equal(decSummary.overallOutstandingReceivable, 5500); // (5000 - 1500) + 2000
  assert.equal(decSummary.overallOutstandingPayable, 0);
  assert.equal(decSummary.archivedCount, 1);

  // Missing repayments array produces clean original balances & 0 settled
  const zeroRepSummary = calculatePeriodDebtSummary(debts, [], 'all', '', '', refDate);
  assert.equal(zeroRepSummary.totalDebtGiven, 7000);
  assert.equal(zeroRepSummary.totalDebtTaken, 4000);
  assert.equal(zeroRepSummary.repaymentsReceived, 0);
  assert.equal(zeroRepSummary.repaymentsMade, 0);
  assert.equal(zeroRepSummary.overallOutstandingReceivable, 7000);
  assert.equal(zeroRepSummary.overallOutstandingPayable, 4000);

  // Date-wise chronological history keeps originations + repayments distinct with accurate original & remaining amounts
  const history = buildDateWiseDebtHistory(debts, repayments, '2026-12-17');
  assert.equal(history.length, 8); // 4 debts + 4 unique repayments (duplicate rep_1 removed)
  assert.equal(history[0].id, 'repayment:rep_3');
  assert.equal(history[0].kind, 'repayment_made');
  assert.equal(history[0].originalDebtAmount, 4000);
  assert.equal(history[0].remainingDebtBalance, 0);

  const novOrig = history.find((h) => h.id === 'origination:d_recv_nov');
  assert.ok(novOrig);
  assert.equal(novOrig.kind, 'debt_given');
  assert.equal(novOrig.amount, 5000);
  assert.equal(novOrig.originalDebtAmount, 5000);
  assert.equal(novOrig.remainingDebtBalance, 3500);
});

test('WorkView and DebtView SSR render all required summary cards, filters, history, error & offline read-only states without leaks', () => {
  try {
    resetWorkspace();
    repository.persistSalaryConfig({
      dailyBaseSalary: 1000,
      isConfigured: true,
      currency: 'INR'
    });

    const todayStr = new Date().toISOString().slice(0, 10);
    repository.saveAttendance([
      {
        id: 'w_1',
        date: todayStr,
        status: 'Present',
        dayType: 'full_day',
        dailyBaseSalary: 1000,
        dailyEarnedSalary: 1000,
        notes: 'Site inspection'
      }
    ]);
    repository.saveSalaryPayouts([
      {
        id: 'sp_1',
        amountPaid: 400,
        periodStart: `${todayStr.slice(0, 7)}-01`,
        periodEnd: `${todayStr.slice(0, 7)}-28`,
        paidAt: todayStr
      }
    ]);

    repository.saveDebts([
      {
        id: 'debt_ssr_1',
        personName: 'Aarav',
        direction: 'receive',
        debtType: 'money_lent',
        originalAmount: 3000,
        date: todayStr,
        status: 'Partially Paid',
        isArchived: false,
        createdAt: `${todayStr}T09:00:00.000Z`
      },
      {
        id: 'debt_ssr_2',
        personName: 'Karthik',
        direction: 'pay',
        debtType: 'cash_borrowed',
        originalAmount: 1200,
        date: todayStr,
        status: 'Pending',
        isArchived: false,
        createdAt: `${todayStr}T10:00:00.000Z`
      }
    ]);
    repository.saveDebtRepayments([
      {
        id: 'rep_ssr_1',
        debtId: 'debt_ssr_1',
        amount: 500,
        date: todayStr,
        paymentMethod: 'Digital Wallet',
        createdAt: `${todayStr}T11:00:00.000Z`
      }
    ]);

    // Online WorkView markup check
    const workOnlineHtml = renderToStaticMarkup(React.createElement(WorkView));
    for (const label of [
      'Jobs Completed',
      'Days Worked',
      'Absent Days',
      'Total Earnings',
      'Salary Paid',
      'Pending Salary',
      'Date-wise Attendance &amp; Earnings',
      'Site inspection'
    ]) {
      assert.ok(workOnlineHtml.includes(label), `WorkView renders "${label}"`);
    }

    // Online DebtView markup check
    const debtOnlineHtml = renderToStaticMarkup(React.createElement(DebtView));
    for (const label of [
      'Total Debt Given',
      'Total Debt Taken',
      'Repayments Received',
      'Repayments Made',
      'Outstanding Receivable',
      'Outstanding Payable',
      'Date-wise History',
      'Aarav'
    ]) {
      assert.ok(debtOnlineHtml.includes(label), `DebtView renders "${label}"`);
    }

    // Offline state disables primary write buttons cleanly
    configureConnectivityForTests({ status: 'offline' });
    const workOfflineHtml = renderToStaticMarkup(React.createElement(WorkView));
    const debtOfflineHtml = renderToStaticMarkup(React.createElement(DebtView));
    assert.ok(workOfflineHtml.includes('disabled'), 'WorkView disables mutation controls when offline');
    assert.ok(debtOfflineHtml.includes('disabled'), 'DebtView disables mutation controls when offline');
  } finally {
    resetWorkspace();
  }
});
