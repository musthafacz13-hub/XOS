/**
 * XOS Personal AI Agent — Frontend Service Interface
 * Communicates strictly with backend /api/ai/* routes using authenticated user Bearer tokens.
 * Never embeds API keys or invokes any XOS repository write operations.
 */
import { supabase, isSupabaseConfigured } from '../supabase';
import { connectivityManager } from '../connectivityManager';
import { SessionTurnMemory } from './contextBuilder';
import {
  AssistantActionType,
  ClarificationResult,
  EntryCatalog,
  PendingTransactionProposal
} from './transactionSchemas';

export type PreferredVoiceLanguage = 'auto' | 'ml-IN' | 'en-IN';

export type AiServiceErrorCode =
  | 'auth_required'
  | 'invalid_api_key'
  | 'rate_limited'
  | 'quota_exceeded'
  | 'timeout'
  | 'model_unavailable'
  | 'invalid_request'
  | 'invalid_response'
  | 'server_error'
  | 'network_error'
  | 'cancelled';

export const FRONTEND_ASSISTANT_TIMEOUT_MS = 52000;
export const FRONTEND_TRANSCRIBE_TIMEOUT_MS = 52000;
export const FRONTEND_SPEAK_TIMEOUT_MS = 42000;

export interface AiServiceErrorDetails {
  code: AiServiceErrorCode;
  status?: number;
  requestId?: string;
  stage?: string;
  durationMs?: number;
  model?: string;
}

export class AiServiceError extends Error {
  code: AiServiceErrorCode;
  category: AiServiceErrorCode;
  status?: number;
  requestId?: string;
  stage?: string;
  durationMs?: number;
  model?: string;
  retryable: boolean;

  constructor(message: string, code: AiServiceErrorCode, details: Omit<AiServiceErrorDetails, 'code'> = {}) {
    super(message);
    this.name = 'AiServiceError';
    this.code = code;
    this.category = code;
    this.status = details.status;
    this.requestId = details.requestId;
    this.stage = details.stage;
    this.durationMs = details.durationMs;
    this.model = details.model;
    this.retryable =
      code === 'timeout' ||
      code === 'rate_limited' ||
      code === 'network_error' ||
      code === 'server_error' ||
      code === 'invalid_response' ||
      code === 'model_unavailable';
  }
}

export interface AssistantTimingMetrics {
  authMs: number;
  providerMs: number;
  firstTokenMs: number | null;
  totalMs: number;
}

export interface AssistantReplyResult {
  reply: string;
  detectedLanguage: 'ml' | 'en' | 'mixed';
  actionType?: AssistantActionType;
  pendingTransaction?: PendingTransactionProposal | null;
  clarification?: ClarificationResult | null;
  provider?: string;
  fallbackUsed?: boolean;
  model?: string;
  requestId?: string;
  durationMs?: number;
  timing?: AssistantTimingMetrics;
}

export interface TranscribeResult {
  transcript: string;
  provider?: 'groq' | 'gemini';
  fallbackUsed?: boolean;
  detectedLanguage?: string;
  requestId?: string;
  model?: string;
  durationMs?: number;
}

export interface SpeakResult {
  audioBase64: string;
  mimeType: string;
  provider?: string;
  requestId?: string;
  model?: string;
  durationMs?: number;
}

export interface PostAiOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  externalSignal?: AbortSignal;
}

const VALID_CATEGORIES = new Set<AiServiceErrorCode>([
  'auth_required',
  'invalid_api_key',
  'rate_limited',
  'quota_exceeded',
  'timeout',
  'model_unavailable',
  'invalid_request',
  'invalid_response',
  'server_error',
  'network_error',
  'cancelled'
]);

function normalizeErrorCategory(rawCode: unknown, status: number): AiServiceErrorCode {
  if (typeof rawCode === 'string' && VALID_CATEGORIES.has(rawCode as AiServiceErrorCode)) {
    return rawCode as AiServiceErrorCode;
  }
  if (status === 401) return 'auth_required';
  if (status === 403) return 'invalid_api_key';
  if (status === 429) return 'rate_limited';
  if (status === 504 || status === 524 || status === 408) return 'timeout';
  if (status === 404) return 'model_unavailable';
  if (status === 400 || status === 413 || status === 422) return 'invalid_request';
  if (status === 503) return 'invalid_api_key';
  return 'server_error';
}

function getHumanReadableErrorMessage(
  category: AiServiceErrorCode,
  serverMessage?: unknown,
  rawCode?: unknown
): string {
  switch (category) {
    case 'auth_required':
      return 'Your session has expired. Please sign in again.';
    case 'invalid_api_key':
    case 'quota_exceeded':
    case 'model_unavailable':
      return 'AI service is temporarily unavailable.';
    case 'rate_limited':
      if (rawCode === 'daily_quota_exceeded' && typeof serverMessage === 'string' && serverMessage.trim()) {
        return serverMessage.trim();
      }
      return 'AI service is busy right now. Please wait a moment and try again.';
    case 'timeout':
      return 'AI is taking longer than expected. Please try again.';
    case 'invalid_response':
      return 'Received an unexpected response from the AI service. Please try again.';
    case 'invalid_request':
      return typeof serverMessage === 'string' && serverMessage.trim()
        ? serverMessage.trim()
        : 'Could not process that request. Please rephrase and try again.';
    case 'network_error':
      return typeof navigator !== 'undefined' && navigator.onLine === false
        ? 'You appear to be offline. Reconnect and try again.'
        : 'Could not reach the AI service. Please try again.';
    case 'cancelled':
      return 'Request cancelled.';
    case 'server_error':
    default:
      return 'AI service is temporarily unavailable. Please try again.';
  }
}

function isJwtExpiringSoon(token: string, bufferSeconds: number = 30): boolean {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return false;
    const base64Url = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64Url.padEnd(base64Url.length + ((4 - (base64Url.length % 4)) % 4), '=');
    const decoded =
      typeof atob === 'function'
        ? atob(padded)
        : Buffer.from(padded, 'base64').toString('utf8');
    const payload = JSON.parse(decoded) as { exp?: unknown };
    if (typeof payload.exp !== 'number') return false;
    return payload.exp <= Math.floor(Date.now() / 1000) + bufferSeconds;
  } catch {
    return false;
  }
}

async function resolveBearerToken(explicitAccessToken?: string | null): Promise<string | null> {
  const candidate = explicitAccessToken?.trim() || null;
  if (!isSupabaseConfigured) {
    return candidate;
  }

  if (candidate && !isJwtExpiringSoon(candidate)) {
    return candidate;
  }

  try {
    const { data } = await supabase.auth.getSession();
    const sessionToken = data.session?.access_token || null;
    if (sessionToken && !isJwtExpiringSoon(sessionToken)) {
      return sessionToken;
    }

    const { data: refreshed } = await supabase.auth.refreshSession();
    if (refreshed.session?.access_token) {
      return refreshed.session.access_token;
    }
    return sessionToken || candidate;
  } catch {
    return candidate;
  }
}

async function refreshBearerTokenAfter401(currentToken: string | null): Promise<string | null> {
  if (!isSupabaseConfigured) return null;
  try {
    const { data } = await supabase.auth.getSession();
    const sessionToken = data.session?.access_token || null;
    if (sessionToken && sessionToken !== currentToken && !isJwtExpiringSoon(sessionToken, 5)) {
      return sessionToken;
    }
    const { data: refreshed } = await supabase.auth.refreshSession();
    const fresh = refreshed.session?.access_token || null;
    if (fresh && fresh !== currentToken) {
      return fresh;
    }
  } catch {
    // Ignore session refresh errors
  }
  return null;
}

export async function postAiEndpoint<T>(
  endpoint: string,
  body: Record<string, unknown>,
  accessToken?: string | null,
  options: PostAiOptions = {}
): Promise<T> {
  if (connectivityManager.isOffline()) {
    throw new AiServiceError('You are currently offline. You can view only.', 'network_error', {
      stage: 'network'
    });
  }
  const timeoutMs = options.timeoutMs ?? FRONTEND_ASSISTANT_TIMEOUT_MS;
  const fetchImpl = options.fetchImpl ?? fetch;

  let token = await resolveBearerToken(accessToken);
  if (isSupabaseConfigured && !token) {
    throw new AiServiceError(
      'Your session has expired. Please sign in again.',
      'auth_required',
      { status: 401, stage: 'auth' }
    );
  }

  const executeAttempt = async (bearerToken: string | null): Promise<T> => {
    const startedAt = Date.now();
    const controller = new AbortController();
    let timedOut = false;
    let cancelledExternally = false;
    const timeoutId = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);

    const onExternalAbort = () => {
      cancelledExternally = true;
      controller.abort();
    };
    if (options.externalSignal) {
      if (options.externalSignal.aborted) {
        clearTimeout(timeoutId);
        throw new AiServiceError('Request cancelled.', 'cancelled', { stage: 'network' });
      }
      options.externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }

    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Accept: 'application/json'
      };
      if (bearerToken) {
        headers.Authorization = `Bearer ${bearerToken}`;
      }

      const response = await fetchImpl(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: controller.signal
      });

      const elapsedMs = Date.now() - startedAt;
      const contentType = (response.headers.get('content-type') || '').toLowerCase();

      let rawText = '';
      try {
        rawText = await response.text();
      } catch {
        throw new AiServiceError(
          getHumanReadableErrorMessage('invalid_response'),
          'invalid_response',
          { status: response.status, stage: 'response', durationMs: elapsedMs }
        );
      }

      const trimmedText = rawText.trim();
      const looksLikeJson =
        contentType.includes('application/json') ||
        trimmedText.startsWith('{') ||
        trimmedText.startsWith('[');

      let data: Record<string, unknown> | null = null;
      if (looksLikeJson && trimmedText) {
        try {
          const parsed = JSON.parse(trimmedText) as unknown;
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            data = parsed as Record<string, unknown>;
          }
        } catch {
          data = null;
        }
      }

      if (!data) {
        if (response.status === 504 || response.status === 524 || response.status === 408) {
          throw new AiServiceError(
            getHumanReadableErrorMessage('timeout'),
            'timeout',
            { status: response.status, stage: 'vercel', durationMs: elapsedMs }
          );
        }
        if (response.status === 413) {
          throw new AiServiceError(
            'Your request is too large. Please shorten your message or voice clip.',
            'invalid_request',
            { status: 413, stage: 'vercel', durationMs: elapsedMs }
          );
        }
        if (response.status === 401) {
          throw new AiServiceError(
            getHumanReadableErrorMessage('auth_required'),
            'auth_required',
            { status: 401, stage: 'auth', durationMs: elapsedMs }
          );
        }
        if (response.status === 429) {
          throw new AiServiceError(
            getHumanReadableErrorMessage('rate_limited'),
            'rate_limited',
            { status: 429, stage: 'vercel', durationMs: elapsedMs }
          );
        }
        if (response.status >= 500 && response.status <= 599 && !trimmedText.startsWith('<')) {
          throw new AiServiceError(
            getHumanReadableErrorMessage('server_error'),
            'server_error',
            { status: response.status, stage: 'vercel', durationMs: elapsedMs }
          );
        }
        throw new AiServiceError(
          getHumanReadableErrorMessage('invalid_response'),
          'invalid_response',
          { status: response.status, stage: 'vercel', durationMs: elapsedMs }
        );
      }

      if (!response.ok) {
        const category = normalizeErrorCategory(data.category || data.code, response.status);
        const message = getHumanReadableErrorMessage(category, data.error, data.code);

        throw new AiServiceError(message, category, {
          status: response.status,
          requestId: typeof data.requestId === 'string' ? data.requestId : undefined,
          stage: typeof data.stage === 'string' ? data.stage : undefined,
          durationMs: typeof data.durationMs === 'number' ? data.durationMs : elapsedMs,
          model: typeof data.model === 'string' ? data.model : undefined
        });
      }

      return data as T;
    } catch (err) {
      if (err instanceof AiServiceError) {
        throw err;
      }
      const elapsedMs = Date.now() - startedAt;
      const errName = (err as { name?: string })?.name;
      if (cancelledExternally || options.externalSignal?.aborted) {
        throw new AiServiceError('Request cancelled.', 'cancelled', {
          stage: 'network',
          durationMs: elapsedMs
        });
      }
      if (timedOut || errName === 'AbortError' || errName === 'TimeoutError') {
        throw new AiServiceError(
          getHumanReadableErrorMessage('timeout'),
          'timeout',
          { stage: 'network', durationMs: elapsedMs }
        );
      }
      throw new AiServiceError(
        getHumanReadableErrorMessage('network_error'),
        'network_error',
        { stage: 'network', durationMs: elapsedMs }
      );
    } finally {
      clearTimeout(timeoutId);
      if (options.externalSignal) {
        options.externalSignal.removeEventListener('abort', onExternalAbort);
      }
    }
  };

  try {
    return await executeAttempt(token);
  } catch (err) {
    if (err instanceof AiServiceError && err.code === 'auth_required' && err.status === 401) {
      const refreshedToken = await refreshBearerTokenAfter401(token);
      if (refreshedToken) {
        return await executeAttempt(refreshedToken);
      }
    }
    throw err;
  }
}

let inFlightAssistantRequest: {
  key: string;
  promise: Promise<AssistantReplyResult>;
} | null = null;

let inFlightTranscribeRequest: {
  key: string;
  promise: Promise<TranscribeResult>;
} | null = null;

let inFlightSpeakRequest: {
  key: string;
  promise: Promise<SpeakResult>;
} | null = null;

async function postOrStreamAiAssistant(
  body: Record<string, unknown>,
  accessToken?: string | null,
  options: PostAiOptions = {},
  onDelta?: (partialReply: string, delta: string) => void
): Promise<AssistantReplyResult> {
  if (connectivityManager.isOffline()) {
    throw new AiServiceError('You are currently offline. You can view only.', 'network_error', {
      stage: 'network'
    });
  }
  const timeoutMs = options.timeoutMs ?? FRONTEND_ASSISTANT_TIMEOUT_MS;
  const fetchImpl = options.fetchImpl ?? fetch;

  const token = await resolveBearerToken(accessToken);
  if (isSupabaseConfigured && !token) {
    throw new AiServiceError(
      'Your session has expired. Please sign in again.',
      'auth_required',
      { status: 401, stage: 'auth' }
    );
  }

  const executeStreamAttempt = async (bearerToken: string | null): Promise<AssistantReplyResult> => {
    const startedAt = Date.now();
    const controller = new AbortController();
    let timedOut = false;
    let cancelledExternally = false;
    const timeoutId = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);

    const onExternalAbort = () => {
      cancelledExternally = true;
      controller.abort();
    };
    if (options.externalSignal) {
      if (options.externalSignal.aborted) {
        clearTimeout(timeoutId);
        throw new AiServiceError('Request cancelled.', 'cancelled', { stage: 'network' });
      }
      options.externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }

    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream, application/json'
      };
      if (bearerToken) {
        headers.Authorization = `Bearer ${bearerToken}`;
      }

      const response = await fetchImpl('/api/ai/assistant', {
        method: 'POST',
        headers,
        body: JSON.stringify({ ...body, stream: true }),
        signal: controller.signal
      });

      const contentType = (response.headers.get('content-type') || '').toLowerCase();
      if (!contentType.includes('text/event-stream') || !response.body || typeof response.body.getReader !== 'function') {
        const rawText = await response.text();
        const elapsedMs = Date.now() - startedAt;
        const trimmed = rawText.trim();
        let data: Record<string, unknown> | null = null;
        if (trimmed.startsWith('{')) {
          try {
            const parsed = JSON.parse(trimmed) as unknown;
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
              data = parsed as Record<string, unknown>;
            }
          } catch {
            data = null;
          }
        }
        if (!response.ok) {
          const category = normalizeErrorCategory(data?.category || data?.code, response.status);
          throw new AiServiceError(getHumanReadableErrorMessage(category, data?.error, data?.code), category, {
            status: response.status,
            requestId: typeof data?.requestId === 'string' ? data.requestId : undefined,
            stage: typeof data?.stage === 'string' ? data.stage : undefined,
            durationMs: typeof data?.durationMs === 'number' ? data.durationMs : elapsedMs,
            model: typeof data?.model === 'string' ? data.model : undefined
          });
        }
        if (!data || typeof data.reply !== 'string' || !data.reply.trim()) {
          throw new AiServiceError(getHumanReadableErrorMessage('invalid_response'), 'invalid_response', {
            status: response.status,
            stage: 'response',
            durationMs: elapsedMs
          });
        }
        return data as unknown as AssistantReplyResult;
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let sseBuffer = '';
      let currentEvent = 'message';
      let currentDataLines: string[] = [];
      let accumulatedReply = '';
      let doneResult: AssistantReplyResult | null = null;

      const dispatchEvent = () => {
        if (currentDataLines.length === 0) {
          currentEvent = 'message';
          return;
        }
        const dataRaw = currentDataLines.join('\n').trim();
        const evtName = currentEvent;
        currentEvent = 'message';
        currentDataLines = [];
        if (!dataRaw) return;

        let parsedData: Record<string, unknown> | null = null;
        try {
          const parsed = JSON.parse(dataRaw) as unknown;
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            parsedData = parsed as Record<string, unknown>;
          }
        } catch {
          return;
        }
        if (!parsedData) return;

        if (evtName === 'delta') {
          const delta = typeof parsedData.delta === 'string' ? parsedData.delta : '';
          if (delta) {
            accumulatedReply += delta;
            onDelta?.(accumulatedReply, delta);
          }
          return;
        }

        if (evtName === 'done') {
          doneResult = parsedData as unknown as AssistantReplyResult;
          return;
        }

        if (evtName === 'error') {
          const category = normalizeErrorCategory(parsedData.category || parsedData.code, response.status || 502);
          throw new AiServiceError(
            getHumanReadableErrorMessage(category, parsedData.error, parsedData.code),
            category,
            {
              status: response.status || 502,
              requestId: typeof parsedData.requestId === 'string' ? parsedData.requestId : undefined,
              stage: typeof parsedData.stage === 'string' ? parsedData.stage : undefined,
              durationMs: typeof parsedData.durationMs === 'number' ? parsedData.durationMs : Date.now() - startedAt,
              model: typeof parsedData.model === 'string' ? parsedData.model : undefined
            }
          );
        }
      };

      const processLines = (lines: string[]) => {
        for (const line of lines) {
          if (line === '') {
            dispatchEvent();
          } else if (line.startsWith('event:')) {
            currentEvent = line.slice(6).trim();
          } else if (line.startsWith('data:')) {
            currentDataLines.push(line.slice(5).trimStart());
          }
        }
      };

      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          sseBuffer += decoder.decode(value, { stream: true });
          const lines = sseBuffer.split(/\r?\n/);
          sseBuffer = lines.pop() ?? '';
          processLines(lines);
        }
        const tail = sseBuffer + decoder.decode();
        if (tail) {
          processLines(tail.split(/\r?\n/));
        }
        dispatchEvent();
      } finally {
        reader.releaseLock();
      }

      const finalResult = doneResult as AssistantReplyResult | null;
      if (!finalResult || typeof finalResult.reply !== 'string' || !finalResult.reply.trim()) {
        throw new AiServiceError(getHumanReadableErrorMessage('invalid_response'), 'invalid_response', {
          status: 502,
          stage: 'response',
          durationMs: Date.now() - startedAt
        });
      }

      return finalResult;
    } catch (err) {
      if (err instanceof AiServiceError) throw err;
      const elapsedMs = Date.now() - startedAt;
      const errName = (err as { name?: string })?.name;
      if (cancelledExternally || options.externalSignal?.aborted) {
        throw new AiServiceError('Request cancelled.', 'cancelled', { stage: 'network', durationMs: elapsedMs });
      }
      if (timedOut || errName === 'AbortError' || errName === 'TimeoutError') {
        throw new AiServiceError(getHumanReadableErrorMessage('timeout'), 'timeout', {
          stage: 'network',
          durationMs: elapsedMs
        });
      }
      throw new AiServiceError(getHumanReadableErrorMessage('network_error'), 'network_error', {
        stage: 'network',
        durationMs: elapsedMs
      });
    } finally {
      clearTimeout(timeoutId);
      if (options.externalSignal) {
        options.externalSignal.removeEventListener('abort', onExternalAbort);
      }
    }
  };

  try {
    return await executeStreamAttempt(token);
  } catch (err) {
    if (err instanceof AiServiceError && err.code === 'auth_required' && err.status === 401) {
      const refreshedToken = await refreshBearerTokenAfter401(token);
      if (refreshedToken) {
        return await executeStreamAttempt(refreshedToken);
      }
    }
    throw err;
  }
}

export const agentService = {
  async sendMessage(params: {
    message: string;
    history: SessionTurnMemory[];
    groundedContext: Record<string, unknown>;
    preferredLanguage: PreferredVoiceLanguage;
    entryCatalog?: EntryCatalog;
    accessToken?: string | null;
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
    signal?: AbortSignal;
  }): Promise<AssistantReplyResult> {
    const requestKey = JSON.stringify({
      message: params.message.trim(),
      preferredLanguage: params.preferredLanguage,
      historyLength: params.history.length
    });
    if (inFlightAssistantRequest && inFlightAssistantRequest.key === requestKey) {
      return inFlightAssistantRequest.promise;
    }

    const requestPromise = (async () => {
      const data = await postAiEndpoint<AssistantReplyResult>(
        '/api/ai/assistant',
        {
          message: params.message,
          history: params.history.map(h => ({ role: h.role, text: h.text })),
          groundedContext: params.groundedContext,
          preferredLanguage: params.preferredLanguage,
          ...(params.entryCatalog ? { entryCatalog: params.entryCatalog } : {})
        },
        params.accessToken,
        {
          fetchImpl: params.fetchImpl,
          timeoutMs: params.timeoutMs ?? FRONTEND_ASSISTANT_TIMEOUT_MS,
          externalSignal: params.signal
        }
      );

      if (!data || typeof data.reply !== 'string' || !data.reply.trim()) {
        throw new AiServiceError(
          getHumanReadableErrorMessage('invalid_response'),
          'invalid_response',
          { status: 502, stage: 'response', requestId: data?.requestId }
        );
      }
      return data;
    })();

    inFlightAssistantRequest = { key: requestKey, promise: requestPromise };
    try {
      return await requestPromise;
    } finally {
      if (inFlightAssistantRequest?.promise === requestPromise) {
        inFlightAssistantRequest = null;
      }
    }
  },

  async streamMessage(params: {
    message: string;
    history: SessionTurnMemory[];
    groundedContext: Record<string, unknown>;
    preferredLanguage: PreferredVoiceLanguage;
    entryCatalog?: EntryCatalog;
    accessToken?: string | null;
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
    signal?: AbortSignal;
    onDelta?: (partialReply: string, delta: string) => void;
  }): Promise<AssistantReplyResult> {
    return postOrStreamAiAssistant(
      {
        message: params.message,
        history: params.history.map(h => ({ role: h.role, text: h.text })),
        groundedContext: params.groundedContext,
        preferredLanguage: params.preferredLanguage,
        ...(params.entryCatalog ? { entryCatalog: params.entryCatalog } : {})
      },
      params.accessToken,
      {
        fetchImpl: params.fetchImpl,
        timeoutMs: params.timeoutMs ?? FRONTEND_ASSISTANT_TIMEOUT_MS,
        externalSignal: params.signal
      },
      params.onDelta
    );
  },

  async transcribeAudio(params: {
    audioBase64: string;
    mimeType: string;
    preferredLanguage: PreferredVoiceLanguage;
    accessToken?: string | null;
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
    signal?: AbortSignal;
  }): Promise<TranscribeResult> {
    const requestKey = `${params.preferredLanguage}:${params.mimeType}:${params.audioBase64.length}:${params.audioBase64.slice(0, 48)}`;
    if (inFlightTranscribeRequest && inFlightTranscribeRequest.key === requestKey) {
      return inFlightTranscribeRequest.promise;
    }

    const requestPromise = (async () => {
      const data = await postAiEndpoint<TranscribeResult>(
        '/api/ai/transcribe',
        {
          audioBase64: params.audioBase64,
          mimeType: params.mimeType,
          preferredLanguage: params.preferredLanguage
        },
        params.accessToken,
        {
          fetchImpl: params.fetchImpl,
          timeoutMs: params.timeoutMs ?? FRONTEND_TRANSCRIBE_TIMEOUT_MS,
          externalSignal: params.signal
        }
      );

      if (!data || typeof data.transcript !== 'string') {
        throw new AiServiceError(
          getHumanReadableErrorMessage('invalid_response'),
          'invalid_response',
          { status: 502, stage: 'response', requestId: data?.requestId }
        );
      }
      return data;
    })();

    inFlightTranscribeRequest = { key: requestKey, promise: requestPromise };
    try {
      return await requestPromise;
    } finally {
      if (inFlightTranscribeRequest?.promise === requestPromise) {
        inFlightTranscribeRequest = null;
      }
    }
  },

  async synthesizeSpeech(params: {
    text: string;
    languageHint?: 'ml' | 'en' | 'mixed';
    accessToken?: string | null;
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
    signal?: AbortSignal;
  }): Promise<SpeakResult> {
    const requestKey = `${params.languageHint || 'auto'}:${params.text.trim()}`;
    if (inFlightSpeakRequest && inFlightSpeakRequest.key === requestKey) {
      return inFlightSpeakRequest.promise;
    }

    const requestPromise = (async () => {
      const data = await postAiEndpoint<SpeakResult>(
        '/api/ai/speak',
        {
          text: params.text,
          languageHint: params.languageHint
        },
        params.accessToken,
        {
          fetchImpl: params.fetchImpl,
          timeoutMs: params.timeoutMs ?? FRONTEND_SPEAK_TIMEOUT_MS,
          externalSignal: params.signal
        }
      );

      if (!data || typeof data.audioBase64 !== 'string' || !data.audioBase64.trim()) {
        throw new AiServiceError(
          getHumanReadableErrorMessage('invalid_response'),
          'invalid_response',
          { status: 502, stage: 'response', requestId: data?.requestId }
        );
      }
      return data;
    })();

    inFlightSpeakRequest = { key: requestKey, promise: requestPromise };
    try {
      return await requestPromise;
    } finally {
      if (inFlightSpeakRequest?.promise === requestPromise) {
        inFlightSpeakRequest = null;
      }
    }
  }
};
