import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildSectionActivityLogs } from '../utils/activityLogs';
import {
  countUnreadPublishedUpdates,
  getSuggestedNextVersionNumber,
  hasUnreadPublishedUpdates,
  sortAppUpdatesNewestFirst
} from '../services/appUpdatesService';
import { AppUpdate } from '../types';
import { filterRecordsByDateRange } from '../utils/calculations';
import {
  assertCanPublishRelease,
  computeNextReleaseVersionNumber,
  ReleaseAnnouncementManifest,
  validateReleaseAnnouncementManifest
} from '../../scripts/releaseAnnouncements';

test('Section-Specific Activity Log Builders & App Updates Utilities', async (t) => {
  await t.test('Builds strictly scoped activity logs for Expenses, Income, Debt, Savings, Attendance, and Salary', () => {
    const bundle = {
      currency: 'INR' as const,
      expenses: [
        {
          id: 'e1',
          title: 'Groceries',
          amount: 1200,
          category: 'Food & Dining',
          date: '2026-12-08',
          time: '18:30',
          paymentMethod: 'Credit Card' as const,
          createdAt: '2026-12-08T13:00:00.000Z'
        },
        {
          id: 'e2',
          title: 'Repayment: Alex',
          amount: 500,
          category: 'Debt',
          date: '2026-12-09',
          paymentMethod: 'Cash' as const,
          debtRepaymentId: 'r1',
          createdAt: '2026-12-09T10:00:00.000Z'
        }
      ],
      incomes: [
        {
          id: 'i1',
          title: 'Monthly Salary Payout',
          amount: 45000,
          source: 'Salary',
          date: '2026-12-01',
          salaryPayoutId: 'p1',
          createdAt: '2026-12-01T09:00:00.000Z'
        }
      ],
      debts: [
        {
          id: 'd1',
          personName: 'Alex',
          direction: 'pay' as const,
          debtType: 'cash_borrowed' as const,
          originalAmount: 2000,
          date: '2026-12-05',
          originIncomeId: 'i_debt',
          status: 'Partially Paid' as const,
          isArchived: false,
          createdAt: '2026-12-05T08:00:00.000Z',
          updatedAt: '2026-12-05T08:00:00.000Z'
        }
      ],
      debtRepayments: [
        {
          id: 'r1',
          debtId: 'd1',
          amount: 500,
          date: '2026-12-09',
          paymentMethod: 'Cash' as const,
          linkedExpenseId: 'e2',
          createdAt: '2026-12-09T10:00:00.000Z'
        }
      ],
      goals: [
        {
          id: 'g1',
          title: 'Emergency Reserve',
          description: '',
          category: 'Financial',
          targetAmount: 50000,
          progressPercentage: 20,
          priority: 'High' as const,
          status: 'In Progress' as const,
          createdAt: '2026-12-01T00:00:00.000Z',
          savingsGoalId: 'sg1'
        }
      ],
      savingsGoals: [
        {
          id: 'sg1',
          name: 'Emergency Reserve',
          targetAmount: 50000,
          currentAmount: 10000,
          createdAt: '2026-12-01T00:00:00.000Z'
        }
      ],
      savingsTransactions: [
        {
          id: 'st1',
          savingsGoalId: 'sg1',
          amount: 10000,
          type: 'deposit' as const,
          date: '2026-12-03',
          note: 'Initial transfer',
          createdAt: '2026-12-03T11:00:00.000Z'
        }
      ],
      attendance: [
        {
          id: 'a1',
          date: '2026-12-07',
          status: 'Present' as const,
          dayType: 'full_day' as const,
          dailyEarnedSalary: 1500,
          addonSalary: 200
        },
        {
          id: 'a2',
          date: '2026-12-08',
          status: 'Absent' as const
        }
      ],
      salaryPayouts: [
        {
          id: 'p1',
          periodStart: '2026-11-01',
          periodEnd: '2026-11-30',
          amountPaid: 45000,
          paidAt: '2026-12-01T09:00:00.000Z',
          notes: 'November settlement'
        }
      ]
    };

    const expenseLogs = buildSectionActivityLogs('expenses', bundle);
    assert.strictEqual(expenseLogs.length, 2);
    assert.strictEqual(expenseLogs[0].title, 'Repayment: Alex');
    assert.ok(expenseLogs[0].metaParts.includes('Debt Repayment'));

    const incomeLogs = buildSectionActivityLogs('income', bundle);
    assert.strictEqual(incomeLogs.length, 1);
    assert.ok(incomeLogs[0].metaParts.includes('Salary Payout'));

    const debtLogs = buildSectionActivityLogs('debt', bundle);
    assert.strictEqual(debtLogs.length, 2);
    assert.strictEqual(debtLogs[0].filterKey, 'Repayments & Collections');
    assert.ok(debtLogs[0].metaParts.includes('Added to Expenses'));
    assert.strictEqual(debtLogs[1].filterKey, 'Created');
    assert.ok(debtLogs[1].metaParts.includes('Added to Income'));

    const savingsLogs = buildSectionActivityLogs('savings', bundle);
    assert.strictEqual(savingsLogs.length, 1);
    assert.strictEqual(savingsLogs[0].title, 'Emergency Reserve');
    assert.strictEqual(savingsLogs[0].filterKey, 'Deposit');

    const attendanceLogs = buildSectionActivityLogs('attendance', bundle);
    assert.strictEqual(attendanceLogs.length, 2);
    assert.strictEqual(attendanceLogs[0].filterKey, 'Absent');
    assert.strictEqual(attendanceLogs[1].filterKey, 'Present');

    const salaryLogs = buildSectionActivityLogs('salary', bundle);
    assert.strictEqual(salaryLogs.length, 2);
    assert.ok(salaryLogs.some(item => item.filterKey === 'Daily Earnings'));
    assert.ok(salaryLogs.some(item => item.filterKey === 'Salary Payouts'));
  });

  await t.test('Sorts App Updates newest-first, suggests next version, and counts unread published updates only', () => {
    const sampleUpdates: AppUpdate[] = [
      {
        id: 'u1',
        versionNumber: 1,
        versionLabel: 'V1',
        title: 'First release',
        description: 'Desc 1',
        updateType: 'Feature Added',
        status: 'published',
        publishedAt: '2026-12-01T10:00:00.000Z',
        createdAt: '2026-12-01T09:00:00.000Z',
        updatedAt: '2026-12-01T10:00:00.000Z',
        isRead: true
      },
      {
        id: 'u2',
        versionNumber: 2,
        versionLabel: 'V2',
        title: 'Second release',
        description: 'Desc 2',
        updateType: 'Security Update',
        status: 'published',
        publishedAt: '2026-12-05T10:00:00.000Z',
        createdAt: '2026-12-05T09:00:00.000Z',
        updatedAt: '2026-12-05T10:00:00.000Z',
        isRead: false
      },
      {
        id: 'u3',
        versionNumber: 3,
        versionLabel: 'V3',
        title: 'Upcoming draft',
        description: 'Draft desc',
        updateType: 'Feature Improved',
        status: 'draft',
        createdAt: '2026-12-08T09:00:00.000Z',
        updatedAt: '2026-12-08T09:00:00.000Z',
        isRead: false
      }
    ];

    assert.strictEqual(countUnreadPublishedUpdates(sampleUpdates), 1);
    assert.strictEqual(getSuggestedNextVersionNumber(sampleUpdates), 4);
    const sorted = sortAppUpdatesNewestFirst(sampleUpdates);
    assert.deepStrictEqual(
      sorted.map(item => item.versionLabel),
      ['V3', 'V2', 'V1']
    );
  });

  await t.test('Global header & section Activity Log layout audit invariants', () => {
    const rootDir = process.cwd();
    const headerSrc = fs.readFileSync(path.join(rootDir, 'src/components/layout/Header.tsx'), 'utf8');
    const sidebarSrc = fs.readFileSync(path.join(rootDir, 'src/components/layout/Sidebar.tsx'), 'utf8');

    assert.ok(!headerSrc.includes('Log Activity') && !headerSrc.includes('onOpenQuickAction'), 'Global Header removes generic Log Activity button');
    assert.ok(headerSrc.includes('OVELIS') && headerSrc.includes('Inbox') && headerSrc.includes('hasUnreadUpdates'), 'Global Header displays OVELIS brand with Inbox button and boolean unread dot');
    assert.ok(
      !headerSrc.includes('unreadUpdatesCount') &&
        !headerSrc.includes('useTheme') &&
        !headerSrc.includes('toggleTheme') &&
        !headerSrc.includes('Sun') &&
        !headerSrc.includes('Moon') &&
        !headerSrc.includes('DashboardDateFilterControl') &&
        !headerSrc.includes('NAV_ITEMS') &&
        !headerSrc.includes('todayStr'),
      'Global Header contains ONLY OVELIS brand and Inbox dot indicator without counts, badges, theme toggles, or date filters'
    );
    assert.ok(!sidebarSrc.includes('XOSLogo') && !sidebarSrc.includes('Personal OS'), 'Sidebar removes duplicate OVELIS brand header');

    // Minimal User Inbox invariants: zero manual publisher UI in user-facing client
    assert.ok(
      !fs.existsSync(path.join(rootDir, 'src/components/updates/AppUpdatesPublisherPanel.tsx')),
      'Manual AppUpdatesPublisherPanel UI is completely removed from user-facing frontend'
    );
    const inboxModalSrc = fs.readFileSync(path.join(rootDir, 'src/components/updates/AppUpdatesInboxModal.tsx'), 'utf8');
    assert.ok(
      !inboxModalSrc.includes('Publish & Manage') &&
        !inboxModalSrc.includes('Compose New Release Update') &&
        !inboxModalSrc.includes('AppUpdatesPublisherPanel') &&
        !inboxModalSrc.includes('isPublisher') &&
        !inboxModalSrc.includes('onSaveUpdate') &&
        !inboxModalSrc.includes('onSetStatus') &&
        !inboxModalSrc.includes('RefreshCw') &&
        !inboxModalSrc.includes('<select'),
      'AppUpdatesInboxModal contains ONLY official published announcements without publishing, admin, filter, or refresh controls'
    );

    const updatesServiceSrc = fs.readFileSync(path.join(rootDir, 'src/services/appUpdatesService.ts'), 'utf8');
    assert.ok(
      !updatesServiceSrc.includes('xos_save_app_update') &&
        !updatesServiceSrc.includes('xos_set_app_update_status') &&
        !updatesServiceSrc.includes('xos_get_app_updates_publisher_status') &&
        updatesServiceSrc.includes(".eq('status', 'published')"),
      'Client appUpdatesService fetches published announcements only and never invokes publisher write RPCs'
    );

    const sectionPairs = [
      ['src/components/expenses/ExpensesView.tsx', 'section="expenses"'],
      ['src/components/income/IncomeView.tsx', 'section="income"'],
      ['src/components/debt/DebtView.tsx', 'section="debt"'],
      ['src/components/goals/GoalsAndSavingsView.tsx', 'section="savings"'],
      ['src/components/work/WorkView.tsx', 'section="attendance"'],
      ['src/components/salary/SalaryView.tsx', 'section="salary"']
    ] as const;

    for (const [relPath, sectionProp] of sectionPairs) {
      const content = fs.readFileSync(path.join(rootDir, relPath), 'utf8');
      assert.ok(content.includes('Activity Log') && content.includes(sectionProp), `${relPath} wires contextual ${sectionProp}`);
    }

    const nonLogSections = [
      'src/components/reports/ReportsView.tsx',
      'src/components/calculator/CalculatorView.tsx',
      'src/components/ai/AiAgentView.tsx',
      'src/components/settings/SettingsView.tsx'
    ];
    for (const relPath of nonLogSections) {
      const content = fs.readFileSync(path.join(rootDir, relPath), 'utf8');
      assert.ok(!content.includes('Activity Log') && !content.includes('Log Activity'), `${relPath} does not render an unrelated Log button`);
    }
  });

  await t.test('Per-section independent date filters & Settings-only Light/Dark theme control', () => {
    const rootDir = process.cwd();

    const sectionFilterViews = [
      ['src/components/dashboard/DashboardView.tsx', 'DashboardDateFilterControl'],
      ['src/components/expenses/ExpensesView.tsx', 'SectionDateFilterBar'],
      ['src/components/income/IncomeView.tsx', 'SectionDateFilterBar'],
      ['src/components/work/WorkView.tsx', 'SectionDateFilterBar'],
      ['src/components/debt/DebtView.tsx', 'SectionDateFilterBar'],
      ['src/components/goals/GoalsAndSavingsView.tsx', 'SectionDateFilterBar'],
      ['src/components/salary/SalaryView.tsx', 'selectedMonth']
    ] as const;

    for (const [relPath, marker] of sectionFilterViews) {
      const content = fs.readFileSync(path.join(rootDir, relPath), 'utf8');
      assert.ok(content.includes(marker), `${relPath} renders its own section-local date filter (${marker})`);
    }

    const settingsSrc = fs.readFileSync(path.join(rootDir, 'src/components/settings/SettingsView.tsx'), 'utf8');
    assert.ok(
      settingsSrc.includes('useTheme') && settingsSrc.includes('Light Mode') && settingsSrc.includes('Dark Mode'),
      'SettingsView provides Light Mode and Dark Mode theme controls'
    );

    const componentsDir = path.join(rootDir, 'src/components');
    const walk = (dir: string): string[] => {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      const files: string[] = [];
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          files.push(...walk(full));
        } else if (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) {
          files.push(full);
        }
      }
      return files;
    };

    const themeConsumers = walk(componentsDir)
      .filter((filePath) => fs.readFileSync(filePath, 'utf8').includes('useTheme'))
      .map((filePath) => path.relative(rootDir, filePath).replace(/\\/g, '/'));

    assert.deepStrictEqual(
      themeConsumers,
      ['src/components/settings/SettingsView.tsx'],
      'Theme controls exist exclusively inside SettingsView'
    );

    const refNow = new Date(2026, 11, 10, 12, 0, 0); // 2026-12-10
    const records = [
      { id: '1', date: '2026-01-15' },
      { id: '2', date: '2026-11-20' },
      { id: '3', date: '2026-12-03' },
      { id: '4', date: '2026-12-10' }
    ];

    assert.strictEqual(filterRecordsByDateRange(records, 'all', undefined, undefined, refNow).length, 4);
    assert.deepStrictEqual(
      filterRecordsByDateRange(records, 'today', undefined, undefined, refNow).map((r) => r.id),
      ['4']
    );
    assert.deepStrictEqual(
      filterRecordsByDateRange(records, 'this_month', undefined, undefined, refNow).map((r) => r.id),
      ['3', '4']
    );
    assert.deepStrictEqual(
      filterRecordsByDateRange(records, 'last_month', undefined, undefined, refNow).map((r) => r.id),
      ['2']
    );
    assert.deepStrictEqual(
      filterRecordsByDateRange(records, 'this_year', undefined, undefined, refNow).length,
      4
    );
    assert.deepStrictEqual(
      filterRecordsByDateRange(records, 'custom', '2026-11-01', '2026-12-05', refNow).map((r) => r.id),
      ['2', '3']
    );
  });

  await t.test('Automatic Release Announcement Workflow validation, version sequencing, and server-only publish guards', () => {
    const rootDir = process.cwd();
    assert.ok(fs.existsSync(path.join(rootDir, 'AGENTS.md')), 'Project-level AGENTS.md release rule exists');
    assert.ok(fs.existsSync(path.join(rootDir, 'scripts/publish-release-announcement.ts')), 'Server-side publish script exists');

    const manifestRaw = fs.readFileSync(path.join(rootDir, 'releases/announcements.json'), 'utf8');
    const manifest = JSON.parse(manifestRaw) as ReleaseAnnouncementManifest;
    validateReleaseAnnouncementManifest(manifest);
    assert.ok(manifest.announcements.length >= 1, 'Manifest contains prepared release announcement');

    // Next version avoids colliding with remote versions
    assert.strictEqual(computeNextReleaseVersionNumber(manifest, [1, 2, 3]), 4);

    const draftEntry = manifest.announcements[0]!;
    assert.throws(
      () =>
        assertCanPublishRelease(draftEntry, {
          verifiedDeployment: false,
          isAuthorizedPublisher: true,
          remoteExistingVersions: [1]
        }),
      /deployment verification/i
    );

    assert.throws(
      () =>
        assertCanPublishRelease(draftEntry, {
          verifiedDeployment: true,
          isAuthorizedPublisher: false,
          remoteExistingVersions: [1]
        }),
      /authorized/i
    );

    assert.throws(
      () =>
        assertCanPublishRelease(
          { ...draftEntry, versionNumber: 2 },
          {
            verifiedDeployment: true,
            isAuthorizedPublisher: true,
            remoteExistingVersions: [1, 2]
          }
        ),
      /already exists/i
    );

    const allowed = assertCanPublishRelease(draftEntry, {
      verifiedDeployment: true,
      isAuthorizedPublisher: true,
      remoteExistingVersions: [1, 2]
    });
    assert.strictEqual(allowed.nextVersionNumber, 3);

    // Boolean unread helper clears immediately once all published announcements are read
    const unreadState: AppUpdate[] = [
      {
        id: 'a1',
        versionNumber: 1,
        versionLabel: 'V1',
        title: 'First',
        description: 'Desc',
        updateType: 'Feature Added',
        status: 'published',
        createdAt: '2026-12-10T00:00:00.000Z',
        updatedAt: '2026-12-10T00:00:00.000Z',
        isRead: false
      }
    ];
    assert.strictEqual(hasUnreadPublishedUpdates(unreadState), true);
    assert.strictEqual(hasUnreadPublishedUpdates([{ ...unreadState[0]!, isRead: true }]), false);
  });
});
