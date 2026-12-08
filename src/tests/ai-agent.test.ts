import test from 'node:test';
import assert from 'node:assert';
import {
  clearAuthVerificationCacheForTests,
  handleAssistantStreamRequest,
  verifySupabaseSessionToken
} from '../../api/_lib/aiHandler.js';
import { validateEmailAddress, validateSignUpInputs, sanitizeAuthErrorMessage, normalizeAuthEmail } from '../utils/authValidation.js';

function createUnsignedJwtWithExp(expUnixSec: number): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({ sub: 'user-uuid-cache', exp: expUnixSec })).toString('base64url');
  return `${header}.${payload}.sig`;
}

test('XOS AI Agent Fail-Closed Authentication', async (t) => {
  const originalEnv = process.env;

  t.beforeEach(() => {
    process.env = { ...originalEnv };
    clearAuthVerificationCacheForTests();
  });

  t.afterEach(() => {
    process.env = originalEnv;
    clearAuthVerificationCacheForTests();
  });

  await t.test('1. Returns status 503 when Supabase configuration is missing in production', async () => {
    process.env.NODE_ENV = 'production';
    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_ANON_KEY;
    delete process.env.VITE_SUPABASE_URL;
    delete process.env.VITE_SUPABASE_ANON_KEY;

    const result = await verifySupabaseSessionToken('Bearer valid-token', async () => new Response('{}', { status: 200 }));
    assert.strictEqual(result.valid, false);
    assert.strictEqual(result.status, 503);
    assert.ok(result.reason?.includes('Supabase configuration is missing'));
  });

  await t.test('2. Returns status 401 when Bearer token is missing', async () => {
    process.env.NODE_ENV = 'development';
    process.env.SUPABASE_URL = 'https://example.supabase.co';
    process.env.SUPABASE_ANON_KEY = 'anon-key';

    const result = await verifySupabaseSessionToken(undefined, async () => new Response('{}', { status: 200 }));
    assert.strictEqual(result.valid, false);
    assert.strictEqual(result.status, 401);
    assert.ok(result.reason?.includes('session has expired'));
  });

  await t.test('3. Returns status 401 when JWT token is invalid/rejected by Supabase', async () => {
    process.env.NODE_ENV = 'development';
    process.env.SUPABASE_URL = 'https://example.supabase.co';
    process.env.SUPABASE_ANON_KEY = 'anon-key';

    let fetchCount = 0;
    const mockFetch = async () => {
      fetchCount += 1;
      return new Response(JSON.stringify({ error: 'invalid jwt' }), { status: 401 });
    };
    const r1 = await verifySupabaseSessionToken('Bearer invalid-token', mockFetch, 6000, { useCache: true });
    const r2 = await verifySupabaseSessionToken('Bearer invalid-token', mockFetch, 6000, { useCache: true });
    assert.strictEqual(r1.valid, false);
    assert.strictEqual(r1.status, 401);
    assert.strictEqual(r2.valid, false);
    assert.strictEqual(fetchCount, 2);
  });

  await t.test('4. Returns valid true and userId when JWT token is valid', async () => {
    process.env.NODE_ENV = 'development';
    process.env.SUPABASE_URL = 'https://example.supabase.co';
    process.env.SUPABASE_ANON_KEY = 'anon-key';

    const mockFetch = async () => new Response(JSON.stringify({ id: 'user-uuid-123' }), { status: 200 });
    const result = await verifySupabaseSessionToken('Bearer valid-jwt-token', mockFetch);
    assert.strictEqual(result.valid, true);
    assert.strictEqual(result.userId, 'user-uuid-123');
  });

  await t.test('5. Allows local development bypass when NODE_ENV is not production and no AI keys are configured', async () => {
    process.env.NODE_ENV = 'development';
    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_ANON_KEY;
    delete process.env.GROQ_API_KEY;
    delete process.env.GEMINI_API_KEY;
    delete process.env.VITE_GEMINI_API_KEY;

    const result = await verifySupabaseSessionToken(undefined, async () => new Response('{}', { status: 200 }));
    assert.strictEqual(result.valid, true);
    assert.strictEqual(result.userId, 'local-workspace');
  });

  await t.test('6. Rejects expired JWTs locally and caches valid JWTs briefly when caching is active', async () => {
    process.env.NODE_ENV = 'development';
    process.env.SUPABASE_URL = 'https://example.supabase.co';
    process.env.SUPABASE_ANON_KEY = 'anon-key';

    let fetchCount = 0;
    const mockFetch: typeof fetch = async () => {
      fetchCount += 1;
      return new Response(JSON.stringify({ id: 'user-uuid-cache' }), { status: 200 });
    };

    const expiredToken = createUnsignedJwtWithExp(Math.floor(Date.now() / 1000) - 60);
    const expiredRes = await verifySupabaseSessionToken(`Bearer ${expiredToken}`, mockFetch, 6000, { useCache: true });
    assert.strictEqual(expiredRes.valid, false);
    assert.strictEqual(expiredRes.status, 401);
    assert.strictEqual(fetchCount, 0);

    const activeToken = createUnsignedJwtWithExp(Math.floor(Date.now() / 1000) + 300);
    const first = await verifySupabaseSessionToken(`Bearer ${activeToken}`, mockFetch, 6000, { useCache: true });
    const second = await verifySupabaseSessionToken(`Bearer ${activeToken}`, mockFetch, 6000, { useCache: true });
    assert.strictEqual(first.valid, true);
    assert.strictEqual(first.authCacheHit, false);
    assert.strictEqual(second.valid, true);
    assert.strictEqual(second.authCacheHit, true);
    assert.strictEqual(fetchCount, 1);

    clearAuthVerificationCacheForTests();
    const third = await verifySupabaseSessionToken(`Bearer ${activeToken}`, mockFetch, 6000, { useCache: true });
    assert.strictEqual(third.authCacheHit, false);
    assert.strictEqual(fetchCount, 2);
  });
});

test('OVELIS AI SSE Streaming (Groq, Gemini fallback, and atomic transaction previews)', async (t) => {
  const originalEnv = process.env;

  t.beforeEach(() => {
    process.env = { ...originalEnv };
    clearAuthVerificationCacheForTests();
    process.env.NODE_ENV = 'development';
    process.env.SUPABASE_URL = 'https://example.supabase.co';
    process.env.SUPABASE_ANON_KEY = 'anon-key';
  });

  t.afterEach(() => {
    process.env = originalEnv;
    clearAuthVerificationCacheForTests();
  });

  const authFetch: typeof fetch = async () =>
    new Response(JSON.stringify({ id: 'user-stream-1' }), { status: 200 });

  await t.test('Streams read-only Groq tokens via delta events and reports stage timings', async () => {
    process.env.GROQ_API_KEY = 'test-groq-key';
    delete process.env.GEMINI_API_KEY;

    const groqSseFetch: typeof fetch = async () => {
      const encoder = new TextEncoder();
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"You spent "}}]}\n\n'));
          controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"₹1,250 this month."}}]}\n\n'));
          controller.enqueue(encoder.encode('data: [DONE]\n\n'));
          controller.close();
        }
      });
      return new Response(stream, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' }
      });
    };

    const events: Array<{ event: string; data: Record<string, unknown> }> = [];
    const res = await handleAssistantStreamRequest({
      payload: {
        message: 'How are my expenses this month?',
        preferredLanguage: 'en-IN',
        groundedContext: { workspace: { currency: 'INR' } }
      },
      authHeader: 'Bearer valid-tok',
      deps: { fetchImpl: authFetch, groqFetchImpl: groqSseFetch },
      writeEvent: (event, data) => events.push({ event, data })
    });

    assert.strictEqual(res.status, 200);
    const deltas = events.filter(e => e.event === 'delta').map(e => e.data.delta);
    assert.deepStrictEqual(deltas, ['You spent ', '₹1,250 this month.']);

    const doneEvt = events.find(e => e.event === 'done');
    assert.ok(doneEvt);
    assert.strictEqual(doneEvt.data.reply, 'You spent ₹1,250 this month.');
    assert.strictEqual(doneEvt.data.provider, 'groq');
    const timing = doneEvt.data.timing as Record<string, unknown>;
    assert.strictEqual(typeof timing.authMs, 'number');
    assert.strictEqual(typeof timing.providerMs, 'number');
    assert.strictEqual(typeof timing.totalMs, 'number');
  });

  await t.test('Streams Gemini generateContentStream fallback when Groq key is absent', async () => {
    delete process.env.GROQ_API_KEY;
    process.env.GEMINI_API_KEY = 'test-gemini-key';

    const events: Array<{ event: string; data: Record<string, unknown> }> = [];
    const res = await handleAssistantStreamRequest({
      payload: {
        message: 'Summarize my available balance',
        preferredLanguage: 'en-IN',
        groundedContext: { workspace: { currency: 'INR' } }
      },
      authHeader: 'Bearer valid-tok',
      deps: {
        fetchImpl: authFetch,
        createClient: () => ({
          models: {
            async generateContent() {
              throw new Error('Should stream instead');
            },
            async generateContentStream() {
              return (async function* () {
                yield { text: 'Available balance ' };
                yield { text: 'is ₹4,200.' };
              })();
            }
          }
        })
      },
      writeEvent: (event, data) => events.push({ event, data })
    });

    assert.strictEqual(res.status, 200);
    const deltas = events.filter(e => e.event === 'delta').map(e => e.data.delta);
    assert.deepStrictEqual(deltas, ['Available balance ', 'is ₹4,200.']);

    const doneEvt = events.find(e => e.event === 'done');
    assert.ok(doneEvt);
    assert.strictEqual(doneEvt.data.provider, 'gemini');
    assert.strictEqual(doneEvt.data.reply, 'Available balance is ₹4,200.');
  });

  await t.test('Keeps transaction preview atomic and never leaks raw JSON into delta events', async () => {
    process.env.GROQ_API_KEY = 'test-groq-key';
    delete process.env.GEMINI_API_KEY;

    const groqJsonFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  action: 'transaction_proposal',
                  reply: 'Should I save a ₹500 Food & Dining expense for Lunch today?',
                  confidence: 0.96,
                  transaction: {
                    intent: 'create_expense',
                    title: 'Lunch',
                    amount: 500,
                    category: 'Food & Dining',
                    date: '2026-12-07',
                    paymentMethod: 'Cash'
                  }
                })
              }
            }
          ]
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );

    const events: Array<{ event: string; data: Record<string, unknown> }> = [];
    const res = await handleAssistantStreamRequest({
      payload: {
        message: 'Add 500 expense for Lunch today',
        preferredLanguage: 'en-IN',
        entryCatalog: {
          todayIst: '2026-12-07',
          currency: 'INR',
          expenseCategories: ['Food & Dining', 'Other'],
          incomeSources: ['Salary', 'Other'],
          activeSavingsGoals: []
        },
        groundedContext: { workspace: { currency: 'INR' } }
      },
      authHeader: 'Bearer valid-tok',
      deps: { fetchImpl: authFetch, groqFetchImpl: groqJsonFetch },
      writeEvent: (event, data) => events.push({ event, data })
    });

    assert.strictEqual(res.status, 200);
    assert.strictEqual(events.filter(e => e.event === 'delta').length, 0);
    assert.ok(events.some(e => e.event === 'status' && e.data.status === 'preparing_preview'));
    const doneEvt = events.find(e => e.event === 'done');
    assert.ok(doneEvt);
    assert.strictEqual(doneEvt.data.actionType, 'transaction_proposal');
    assert.ok(doneEvt.data.pendingTransaction);
  });
});

test('XOS Authentication Validation & Sanitization Helpers', async (t) => {
  await t.test('Normalize email', () => {
    assert.strictEqual(normalizeAuthEmail('  TEST@Example.com '), 'test@example.com');
  });

  await t.test('Validate email address', () => {
    assert.strictEqual(validateEmailAddress('invalid-email'), 'Please enter a valid email address.');
    assert.strictEqual(validateEmailAddress('user@example.com'), null);
  });

  await t.test('Validate signup inputs', () => {
    assert.strictEqual(validateSignUpInputs('', 'user@example.com', 'password123', 'password123'), 'Please enter your full name.');
    assert.strictEqual(validateSignUpInputs('John', 'user@example.com', 'short', 'short'), 'Password must be at least 8 characters long.');
    assert.strictEqual(validateSignUpInputs('John', 'user@example.com', 'password123', 'different'), 'Passwords do not match. Please re-enter carefully.');
    assert.strictEqual(validateSignUpInputs('John', 'user@example.com', 'password123', 'password123'), null);
  });

  await t.test('Sanitize auth error messages', () => {
    assert.strictEqual(sanitizeAuthErrorMessage('Invalid login credentials'), 'Incorrect email or password. Please verify and try again.');
    assert.strictEqual(sanitizeAuthErrorMessage('Email not confirmed'), 'Please verify your email address before logging in. Check your inbox for the confirmation link.');
    assert.strictEqual(sanitizeAuthErrorMessage('Token has expired'), 'This verification or reset link has expired. Please request a new one.');
  });
});
