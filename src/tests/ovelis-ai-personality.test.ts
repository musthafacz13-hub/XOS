import test from 'node:test';
import assert from 'node:assert/strict';
import type { SupabaseClient } from '@supabase/supabase-js';
import { handleAssistantRequest } from '../../api/_lib/aiHandler.js';
import { DEFAULT_USER_SETTINGS } from '../data/initialData.js';
import {
  buildEntryCatalog,
  buildSelectiveXosContext,
  extractReliableProfileName,
  XOSReadOnlySnapshot
} from '../services/ai/contextBuilder.js';
import {
  executeConfirmedTransaction,
  resetTransactionExecutorState
} from '../services/ai/transactionExecutor.js';
import { PendingTransactionProposal } from '../services/ai/transactionSchemas.js';
import {
  OVELIS_AI_SYSTEM_SPECIFICATION,
  XOS_SYSTEM_SPECIFICATION
} from '../services/ai/xosKnowledge.js';
import { configureRepositoryBackendForTests, repository } from '../services/repository.js';

function makeAuthOkFetch(userId: string = 'ovelis-test-user-1'): typeof fetch {
  return async () =>
    new Response(JSON.stringify({ id: userId }), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    });
}

function createMockSnapshot(overrides?: Partial<XOSReadOnlySnapshot>): XOSReadOnlySnapshot {
  return {
    settings: {
      ...DEFAULT_USER_SETTINGS,
      profile: { name: 'Musthafa C Z', email: 'musthafa@example.com' },
      currency: 'INR',
      salaryConfig: {
        ...DEFAULT_USER_SETTINGS.salaryConfig,
        isConfigured: false,
        dailyBaseSalary: undefined
      }
    },
    goals: [
      {
        id: 'g1',
        title: 'Emergency Reserve',
        description: '6-month cushion',
        category: 'Financial',
        targetAmount: 50000,
        progressPercentage: 24,
        priority: 'High',
        status: 'In Progress',
        createdAt: '2026-10-01T10:00:00Z',
        savingsGoalId: 'sg1'
      }
    ],
    expenses: [
      {
        id: 'e1',
        title: 'Groceries',
        amount: 3200,
        category: 'Food & Dining',
        date: '2026-12-03',
        paymentMethod: 'Cash',
        createdAt: '2026-12-03T10:00:00Z'
      },
      {
        id: 'e2',
        title: 'Debt Repayment to Rahul',
        amount: 1000,
        category: 'Debt',
        date: '2026-12-04',
        paymentMethod: 'Bank Transfer',
        debtRepaymentId: 'rep_1',
        createdAt: '2026-12-04T10:00:00Z'
      },
      {
        id: 'e_prev',
        title: 'Rent',
        amount: 5400,
        category: 'Housing',
        date: '2026-11-10',
        paymentMethod: 'Bank Transfer',
        createdAt: '2026-11-10T10:00:00Z'
      }
    ],
    incomes: [
      {
        id: 'i1',
        title: 'Freelance UI Sprint',
        amount: 15000,
        source: 'Freelance',
        date: '2026-12-02',
        createdAt: '2026-12-02T10:00:00Z'
      }
    ],
    attendance: [
      { id: 'a1', date: '2026-12-01', status: 'Present', dayType: 'full_day' },
      { id: 'a2', date: '2026-12-02', status: 'Present', dayType: 'full_day' },
      { id: 'a3', date: '2026-12-03', status: 'Present', dayType: 'half_day' },
      { id: 'a4', date: '2026-12-04', status: 'Absent' }
    ],
    savingsGoals: [
      {
        id: 'sg1',
        name: 'Emergency Reserve',
        targetAmount: 50000,
        currentAmount: 12000,
        isArchived: false,
        createdAt: '2026-10-01T10:00:00Z'
      }
    ],
    savingsTransactions: [
      {
        id: 'st1',
        savingsGoalId: 'sg1',
        amount: 12000,
        type: 'deposit',
        date: '2026-11-15',
        createdAt: '2026-11-15T10:00:00Z'
      }
    ],
    salaryPayouts: [],
    debts: [
      {
        id: 'd_pay',
        personName: 'Rahul',
        direction: 'pay',
        originalAmount: 4000,
        date: '2026-11-20',
        dueDate: '2026-12-01',
        status: 'Partially Paid',
        isArchived: false,
        createdAt: '2026-11-20T10:00:00Z'
      },
      {
        id: 'd_rec',
        personName: 'Anas',
        direction: 'receive',
        originalAmount: 2500,
        date: '2026-11-25',
        dueDate: '2026-12-20',
        status: 'Pending',
        isArchived: false,
        createdAt: '2026-11-25T10:00:00Z'
      }
    ],
    debtRepayments: [
      {
        id: 'rep_1',
        debtId: 'd_pay',
        amount: 1000,
        date: '2026-12-04',
        paymentMethod: 'Bank Transfer',
        linkedExpenseId: 'e2',
        createdAt: '2026-12-04T10:00:00Z'
      }
    ],
    ...overrides
  };
}

test('OVELIS AI Personality, Data Grounding & Multilingual Behaviour', async (t) => {
  const prevEnv = { ...process.env };

  t.beforeEach(() => {
    process.env.VITE_SUPABASE_URL = 'https://example-project.supabase.co';
    process.env.VITE_SUPABASE_ANON_KEY = 'anon-test-key';
    process.env.GROQ_API_KEY = 'gsk_test_key';
    process.env.GEMINI_API_KEY = 'gem_test_key';
    resetTransactionExecutorState();
  });

  t.afterEach(() => {
    repository.clearUserData();
    configureRepositoryBackendForTests(null, null);
    resetTransactionExecutorState();
    process.env = { ...prevEnv };
  });

  await t.test('1. Specification includes official OVELIS AI personality & safety rules', () => {
    assert.strictEqual(XOS_SYSTEM_SPECIFICATION, OVELIS_AI_SYSTEM_SPECIFICATION);
    assert.match(OVELIS_AI_SYSTEM_SPECIFICATION, /OVELIS AI/);
    assert.match(OVELIS_AI_SYSTEM_SPECIFICATION, /60% natural personal assistant/);
    assert.match(OVELIS_AI_SYSTEM_SPECIFICATION, /Based on the provided financial data/);
    assert.match(OVELIS_AI_SYSTEM_SPECIFICATION, /isFirstTurn/);
    assert.match(OVELIS_AI_SYSTEM_SPECIFICATION, /so far this month/);
    assert.match(OVELIS_AI_SYSTEM_SPECIFICATION, /double-count/i);
    assert.match(OVELIS_AI_SYSTEM_SPECIFICATION, /missing is NOT leave/i);
    assert.match(OVELIS_AI_SYSTEM_SPECIFICATION, /Never claim to be human/i);
  });

  await t.test('2. Reliable first-name extraction filters placeholders & emails', () => {
    assert.deepEqual(extractReliableProfileName('Musthafa C Z'), {
      fullName: 'Musthafa C Z',
      firstName: 'Musthafa'
    });
    assert.deepEqual(extractReliableProfileName('XOS User'), {});
    assert.deepEqual(extractReliableProfileName('My Workspace'), {});
    assert.deepEqual(extractReliableProfileName('user@example.com'), {});
    assert.deepEqual(extractReliableProfileName('   '), {});
  });

  await t.test('3. Context builder grounds debt, linked repayments, incomplete month, and attendance safely', () => {
    const snap = createMockSnapshot();
    const midMonth = new Date('2026-12-06T08:00:00.000Z');

    const debtCtx = buildSelectiveXosContext({
      query: 'എനിക്ക് കിട്ടാനുള്ള കടം, കൊടുക്കാനുള്ള കടം എത്രയാണ്?',
      data: snap,
      now: midMonth
    });
    assert.ok(debtCtx.selectedModules.includes('debt'));
    const ws = debtCtx.groundedContext.workspace as Record<string, unknown>;
    assert.equal(ws.firstName, 'Musthafa');
    assert.equal(ws.currentMonthInProgress, true);

    const debtPayload = debtCtx.groundedContext.debt as {
      summary: {
        outstandingReceivables: number;
        outstandingPayables: number;
        overdueCount: number;
      };
      doubleCountGuard: string;
      items: Array<{ personName: string; direction: string; remainingBalance: number; isOverdue: boolean }>;
    };
    assert.equal(debtPayload.summary.outstandingReceivables, 2500);
    assert.equal(debtPayload.summary.outstandingPayables, 3000);
    assert.equal(debtPayload.summary.overdueCount, 1);
    assert.match(debtPayload.doubleCountGuard, /never add linked repayments/i);

    const expCtx = buildSelectiveXosContext({
      query: 'Ente ee masam chelav ethra aayi?',
      data: snap,
      now: midMonth
    });
    assert.ok(expCtx.selectedModules.includes('expenses'));
    const expPayload = expCtx.groundedContext.expenses as {
      debtRepaymentLinkedCount?: number;
      monthComparison: { currentMonthInProgress: boolean };
      recentTransactions: Array<{ title: string; linkedToDebtRepayment: boolean }>;
    };
    assert.equal(expPayload.debtRepaymentLinkedCount, 1);
    assert.equal(expPayload.monthComparison.currentMonthInProgress, true);
    assert.equal(
      expPayload.recentTransactions.find(t => t.title.includes('Rahul'))?.linkedToDebtRepayment,
      true
    );

    const attCtx = buildSelectiveXosContext({
      query: 'ഈ മാസം ഞാൻ എത്ര ദിവസം ജോലിക്ക് പോയി?',
      data: snap,
      now: midMonth
    });
    const attPayload = attCtx.groundedContext.attendance as {
      workScheduleExpectedDaysConfigured: boolean;
      missingDaysNote: string;
    };
    assert.equal(attPayload.workScheduleExpectedDaysConfigured, false);
    assert.match(attPayload.missingDaysNote, /NOT Leave/);
  });

  await t.test('4. Backend prompt injects first-turn/ongoing state & name rules on Groq and Gemini fallback', async () => {
    const snap = createMockSnapshot();
    const midMonth = new Date('2026-12-06T08:00:00.000Z');
    const ctx = buildSelectiveXosContext({
      query: 'ഈ മാസം എന്റെ ചെലവ് എത്രയായി?',
      data: snap,
      now: midMonth
    });

    let capturedGroqSystem = '';
    let capturedGroqUser = '';
    const firstTurnRes = await handleAssistantRequest(
      {
        message: 'ഈ മാസം എന്റെ ചെലവ് എത്രയായി?',
        history: [],
        groundedContext: ctx.groundedContext,
        preferredLanguage: 'ml-IN'
      },
      'Bearer tok-1',
      {
        fetchImpl: makeAuthOkFetch(),
        groqFetchImpl: async (_url, init) => {
          const body = JSON.parse(String(init?.body || '{}')) as {
            messages: Array<{ role: string; content: string }>;
          };
          capturedGroqSystem = body.messages[0]?.content || '';
          capturedGroqUser = body.messages[body.messages.length - 1]?.content || '';
          return new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content:
                      'ഹായ് Musthafa! ഈ മാസം ഇതുവരെ ₹4,200 expenses ഉണ്ട്, അതിൽ ₹1,000 debt repayment ആണ്.'
                  }
                }
              ]
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
      }
    );

    assert.equal(firstTurnRes.status, 200);
    assert.equal(firstTurnRes.body.actionType, 'read_only_query');
    assert.equal(firstTurnRes.body.pendingTransaction, null);
    assert.match(capturedGroqSystem, /isFirstTurn: true/);
    assert.match(capturedGroqSystem, /trustedFirstName: Musthafa/);
    assert.match(capturedGroqSystem, /currentMonthInProgress: true/);
    assert.match(capturedGroqUser, /OVELIS GROUNDED DATA CONTEXT/);

    // Ongoing conversation turn with unreliable placeholder name + Gemini fallback
    const placeholderSnap = createMockSnapshot({
      settings: {
        ...DEFAULT_USER_SETTINGS,
        profile: { name: 'XOS User', email: 'test@example.com' },
        currency: 'INR'
      }
    });
    const ongoingCtx = buildSelectiveXosContext({
      query: 'Compare my spending with my salary this month',
      data: placeholderSnap,
      now: midMonth
    });

    let capturedGeminiSystem = '';
    let capturedGeminiUser = '';
    const geminiFallbackRes = await handleAssistantRequest(
      {
        message: 'Compare my spending with my salary this month',
        history: [
          { role: 'user', text: 'Hi' },
          { role: 'model', text: 'Hey! How can I help today?' }
        ],
        groundedContext: ongoingCtx.groundedContext,
        preferredLanguage: 'en-IN'
      },
      'Bearer tok-1',
      {
        fetchImpl: makeAuthOkFetch(),
        groqFetchImpl: async () =>
          new Response(JSON.stringify({ error: { message: 'Temporary outage' } }), { status: 503 }),
        createClient: () => ({
          models: {
            generateContent: async (params: Record<string, unknown>) => {
              const cfg = (params.config || {}) as { systemInstruction?: string };
              const contents = (params.contents || []) as Array<{ parts?: Array<{ text?: string }> }>;
              capturedGeminiSystem = cfg.systemInstruction || '';
              capturedGeminiUser = contents[contents.length - 1]?.parts?.[0]?.text || '';
              return {
                text: 'Your daily salary is not set in OVELIS yet. So far this month your recorded expenses are ₹4,200 against ₹15,000 in recorded freelance income.'
              };
            }
          }
        })
      }
    );

    assert.equal(geminiFallbackRes.status, 200);
    assert.equal(geminiFallbackRes.body.provider, 'gemini');
    assert.equal(geminiFallbackRes.body.fallbackUsed, true);
    assert.match(capturedGeminiSystem, /isFirstTurn: false/);
    assert.match(capturedGeminiSystem, /trustedFirstName: UNAVAILABLE/);
    assert.match(capturedGeminiUser, /OVELIS GROUNDED DATA CONTEXT/);
  });

  await t.test('5. Manglish & Malayalam write requests strictly require confirmation before persisting', async () => {
    const snap = createMockSnapshot();
    const catalog = buildEntryCatalog(snap, new Date('2026-12-06T08:00:00.000Z'));

    const insertedExpenses: Array<Record<string, unknown>> = [];
    const mockClient = {
      auth: {
        async getSession() {
          return { data: { session: { user: { id: 'ovelis-test-user-1' } } }, error: null };
        }
      },
      from(table: string) {
        let op: 'select' | 'insert' = 'select';
        let payload: Record<string, unknown> | null = null;
        const chain: Record<string, unknown> = {
          select() {
            return chain;
          },
          insert(p: Record<string, unknown>) {
            op = 'insert';
            payload = p;
            return chain;
          },
          eq() {
            return chain;
          },
          single() {
            return chain;
          },
          maybeSingle() {
            return Promise.resolve({ data: null, error: null });
          },
          then(resolve: (res: { data: unknown; error: unknown }) => void) {
            if (op === 'insert' && payload && (table === 'expenses' || table === 'incomes')) {
              const row = { id: `${table}_${insertedExpenses.length + 1}`, created_at: new Date().toISOString(), ...payload };
              if (table === 'expenses') insertedExpenses.push(row);
              resolve({ data: row, error: null });
              return;
            }
            resolve({ data: [], error: null });
          }
        };
        return chain;
      }
    };

    configureRepositoryBackendForTests(mockClient as unknown as SupabaseClient, true);
    repository.clearUserData();
    repository.setActiveUserId('ovelis-test-user-1');
    await repository.addIncome({
      title: 'Cash Float',
      amount: 1000,
      source: 'Salary',
      paymentMethod: 'Cash',
      date: catalog.todayIst
    });

    // Manglish transaction proposal -> 0 DB writes before confirmation
    const proposalResp = await handleAssistantRequest(
      {
        message: 'Innu 250 rupa food expense add cheyyu',
        groundedContext: {},
        entryCatalog: catalog,
        preferredLanguage: 'auto'
      },
      'Bearer tok-1',
      {
        fetchImpl: makeAuthOkFetch(),
        groqFetchImpl: async () =>
          new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      action: 'transaction_proposal',
                      confidence: 0.95,
                      reply: 'ശരി, ഇന്ന് ₹250 food expense ആയി add ചെയ്യട്ടേ?',
                      transaction: {
                        intent: 'create_expense',
                        amount: 250,
                        category: 'Food & Dining',
                        title: 'Food',
                        date: catalog.todayIst,
                        paymentMethod: 'Cash'
                      }
                    })
                  }
                }
              ]
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          )
      }
    );

    assert.equal(proposalResp.status, 200);
    assert.equal(proposalResp.body.actionType, 'transaction_proposal');
    assert.equal(insertedExpenses.length, 0);

    const proposal = proposalResp.body.pendingTransaction as PendingTransactionProposal;
    assert.ok(proposal);
    assert.match(proposal.summaryReply, /add ചെയ്യട്ടേ/);

    // Unconfirmed execution is rejected
    await assert.rejects(
      () =>
        executeConfirmedTransaction({
          proposal,
          confirmedByUser: false,
          confirmationSource: 'button'
        }),
      /Explicit user confirmation is required/i
    );
    assert.equal(insertedExpenses.length, 0);

    // Explicit confirmation persists exactly 1 record
    const confirmed = await executeConfirmedTransaction({
      proposal,
      confirmedByUser: true,
      confirmationSource: 'voice'
    });
    assert.equal(confirmed.ok, true);
    assert.equal(insertedExpenses.length, 1);
    assert.match(confirmed.confirmationMessage, /വിജയകരമായി save ആയി/);
  });

  await t.test('6. Unsupported delete/edit requests reference OVELIS cleanly without writes', async () => {
    const res = await handleAssistantRequest(
      {
        message: 'Delete my last expense',
        groundedContext: {},
        preferredLanguage: 'en-IN'
      },
      'Bearer tok-1',
      {
        fetchImpl: makeAuthOkFetch()
      }
    );

    assert.equal(res.status, 200);
    assert.equal(res.body.actionType, 'unsupported_mutation');
    assert.match(String(res.body.reply), /OVELIS module/);
  });
});
