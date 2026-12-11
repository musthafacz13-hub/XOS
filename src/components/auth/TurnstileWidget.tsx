/**
 * Cloudflare Turnstile CAPTCHA widget.
 * Enabled when VITE_TURNSTILE_SITE_KEY is configured in frontend environment variables.
 * Exposes loading, ready, verified, expired, and error states, classifies Cloudflare
 * Turnstile errors (e.g. 110200 unauthorized hostname, 110100 invalid site key,
 * embedded iframe blocks, network failures), supports clean script/widget retry without
 * reloading the page, and never accesses secret keys.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, CheckCircle2, ExternalLink, Loader2, RotateCcw } from 'lucide-react';

export type TurnstileAuthAction =
  | 'login'
  | 'signup'
  | 'magic_link'
  | 'forgot_password'
  | 'resend_verification'
  | 'reset_password';

export type TurnstileStatus = 'loading' | 'ready' | 'verified' | 'expired' | 'error';

export type TurnstileErrorKind =
  | 'none'
  | 'unauthorized_domain'
  | 'invalid_sitekey'
  | 'iframe_blocked'
  | 'network'
  | 'timeout'
  | 'expired'
  | 'challenge_failed';

interface TurnstileWidgetOptions {
  sitekey: string;
  action?: string;
  theme?: 'light' | 'dark' | 'auto';
  size?: 'normal' | 'compact' | 'flexible';
  'response-field'?: boolean;
  'refresh-expired'?: 'auto' | 'manual' | 'never';
  callback?: (token: string) => void;
  'expired-callback'?: () => void;
  'error-callback'?: (errorCode?: string | number) => void;
  'timeout-callback'?: () => void;
}

interface TurnstileApi {
  render: (container: HTMLElement, options: TurnstileWidgetOptions) => string;
  reset: (widgetId?: string) => void;
  remove: (widgetId?: string) => void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

const TURNSTILE_SCRIPT_SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
const TURNSTILE_SCRIPT_SELECTOR = 'script[src^="https://challenges.cloudflare.com/turnstile/v0/api.js"]';
const TURNSTILE_LOAD_TIMEOUT_MS = 12000;

let turnstileLoadPromise: Promise<TurnstileApi | null> | null = null;

export function getTurnstileSiteKey(): string {
  const viteEnv = (import.meta as { env?: Record<string, string | undefined> }).env;
  const raw =
    viteEnv?.VITE_TURNSTILE_SITE_KEY ??
    (typeof process !== 'undefined' ? process.env?.VITE_TURNSTILE_SITE_KEY : undefined) ??
    '';
  return typeof raw === 'string' ? raw.trim() : '';
}

export function isTurnstileEnabled(): boolean {
  return getTurnstileSiteKey().length > 0;
}

export function classifyTurnstileError(
  rawCode?: string | number | null,
  context?: { hostname?: string; isEmbedded?: boolean; scriptLoadFailed?: boolean }
): { kind: TurnstileErrorKind; code: string | null; message: string } {
  if (context?.scriptLoadFailed) {
    return {
      kind: 'network',
      code: null,
      message: 'Unable to load security verification. Check your connection or browser shields and retry.'
    };
  }

  const code = rawCode !== undefined && rawCode !== null ? String(rawCode).trim() : '';
  const hostname = (context?.hostname || '').trim();
  const isEmbedded = Boolean(context?.isEmbedded);

  if (code === '110200') {
    return {
      kind: 'unauthorized_domain',
      code,
      message: hostname
        ? `Security verification is not authorized for ${hostname}. Add this dedicated hostname to your Cloudflare Turnstile widget allowlist.`
        : 'Security verification is not authorized for this domain.'
    };
  }

  if (code === '110100') {
    return {
      kind: 'invalid_sitekey',
      code,
      message: 'Security verification site key is invalid. Please check your Turnstile site key configuration.'
    };
  }

  if (code === '110600' || code === '110620') {
    return {
      kind: 'timeout',
      code,
      message: 'Security verification timed out. Please retry.'
    };
  }

  if (code.startsWith('300') || code.startsWith('600')) {
    return {
      kind: isEmbedded ? 'iframe_blocked' : 'challenge_failed',
      code,
      message: isEmbedded
        ? 'Embedded preview blocked security verification. Retry or open this preview in a new tab.'
        : 'Security verification failed. Please retry.'
    };
  }

  if (isEmbedded && !code) {
    return {
      kind: 'iframe_blocked',
      code: null,
      message: 'Security verification failed in embedded preview. Retry or open this preview in a new tab.'
    };
  }

  return {
    kind: 'challenge_failed',
    code: code || null,
    message: 'Security verification failed. Please retry.'
  };
}

function removeStaleTurnstileScripts(): void {
  if (typeof document === 'undefined') return;
  const scripts = document.querySelectorAll<HTMLScriptElement>(TURNSTILE_SCRIPT_SELECTOR);
  scripts.forEach((el) => {
    if (el.dataset.turnstileState === 'error' || !window.turnstile) {
      el.remove();
    }
  });
}

function loadTurnstileScript(forceReload = false): Promise<TurnstileApi | null> {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return Promise.resolve(null);
  }
  if (window.turnstile && !forceReload) {
    return Promise.resolve(window.turnstile);
  }
  if (forceReload) {
    turnstileLoadPromise = null;
    removeStaleTurnstileScripts();
  }
  if (turnstileLoadPromise) {
    return turnstileLoadPromise;
  }

  turnstileLoadPromise = new Promise<TurnstileApi | null>((resolve) => {
    const existing = document.querySelector<HTMLScriptElement>(TURNSTILE_SCRIPT_SELECTOR);
    if (
      existing &&
      (existing.dataset.turnstileState === 'error' ||
        (existing.dataset.turnstileState === 'loaded' && !window.turnstile))
    ) {
      existing.remove();
    }

    const activeExisting = document.querySelector<HTMLScriptElement>(TURNSTILE_SCRIPT_SELECTOR);
    if (activeExisting && window.turnstile) {
      resolve(window.turnstile);
      return;
    }

    const script = activeExisting ?? document.createElement('script');
    let settled = false;

    const finish = (api: TurnstileApi | null, failed = false) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeoutId);
      if (failed) {
        script.dataset.turnstileState = 'error';
        turnstileLoadPromise = null;
      } else if (api) {
        script.dataset.turnstileState = 'loaded';
      } else {
        script.dataset.turnstileState = 'error';
        turnstileLoadPromise = null;
      }
      resolve(api);
    };

    const timeoutId = window.setTimeout(() => {
      finish(null, true);
    }, TURNSTILE_LOAD_TIMEOUT_MS);

    script.addEventListener(
      'load',
      () => {
        finish(window.turnstile ?? null, !window.turnstile);
      },
      { once: true }
    );
    script.addEventListener(
      'error',
      () => {
        finish(null, true);
      },
      { once: true }
    );

    if (!activeExisting) {
      script.src = TURNSTILE_SCRIPT_SRC;
      script.async = true;
      script.defer = true;
      script.dataset.turnstileState = 'loading';
      document.head.appendChild(script);
    }
  });

  return turnstileLoadPromise;
}

interface TurnstileWidgetProps {
  action?: TurnstileAuthAction;
  onTokenChange: (token: string | null) => void;
  onStatusChange?: (status: TurnstileStatus) => void;
  resetSignal: number;
  disabled?: boolean;
}

export const TurnstileWidget: React.FC<TurnstileWidgetProps> = ({
  action,
  onTokenChange,
  onStatusChange,
  resetSignal,
  disabled = false
}) => {
  const siteKey = getTurnstileSiteKey();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const widgetIdRef = useRef<string | null>(null);
  const onTokenChangeRef = useRef(onTokenChange);
  const onStatusChangeRef = useRef(onStatusChange);
  const forceReloadScriptRef = useRef(false);
  const lastEmittedTokenRef = useRef<string | null>(null);

  const [status, setStatus] = useState<TurnstileStatus>('loading');
  const [errorMessage, setErrorMessage] = useState<string>('Security verification failed. Please retry.');
  const [errorKind, setErrorKind] = useState<TurnstileErrorKind>('none');
  const [reloadAttempt, setReloadAttempt] = useState(0);

  onTokenChangeRef.current = onTokenChange;
  onStatusChangeRef.current = onStatusChange;

  const isEmbeddedInFrame =
    typeof window !== 'undefined' &&
    (() => {
      try {
        return window.self !== window.top;
      } catch {
        return true;
      }
    })();

  const updateState = useCallback(
    (
      nextStatus: TurnstileStatus,
      token: string | null,
      detail?: { kind?: TurnstileErrorKind; message?: string }
    ) => {
      setStatus(nextStatus);
      if (detail?.kind) {
        setErrorKind(detail.kind);
      } else if (nextStatus !== 'error') {
        setErrorKind(nextStatus === 'expired' ? 'expired' : 'none');
      }
      if (detail?.message) {
        setErrorMessage(detail.message);
      }
      if (lastEmittedTokenRef.current !== token) {
        lastEmittedTokenRef.current = token;
        onTokenChangeRef.current(token);
      }
      onStatusChangeRef.current?.(nextStatus);
    },
    []
  );

  useEffect(() => {
    if (!siteKey) return;

    let active = true;
    let renderedId: string | null = null;
    let callbackSettled = false;
    const shouldForceReload = forceReloadScriptRef.current;
    forceReloadScriptRef.current = false;

    updateState('loading', null, { kind: 'none' });

    loadTurnstileScript(shouldForceReload).then((api) => {
      if (!active) return;
      if (!api || !containerRef.current) {
        const classified = classifyTurnstileError(null, {
          hostname: typeof window !== 'undefined' ? window.location.hostname : '',
          isEmbedded: isEmbeddedInFrame,
          scriptLoadFailed: true
        });
        updateState('error', null, { kind: classified.kind, message: classified.message });
        return;
      }

      const prefersDark =
        typeof document !== 'undefined' && document.documentElement.classList.contains('dark');

      try {
        renderedId = api.render(containerRef.current, {
          sitekey: siteKey,
          ...(action ? { action } : {}),
          theme: prefersDark ? 'dark' : 'light',
          size: 'flexible',
          'response-field': false,
          'refresh-expired': 'auto',
          callback: (token: string) => {
            if (!active) return;
            callbackSettled = true;
            const cleanToken = typeof token === 'string' ? token.trim() : '';
            if (cleanToken) {
              updateState('verified', cleanToken, { kind: 'none' });
            } else {
              updateState('error', null, {
                kind: 'challenge_failed',
                message: 'Security verification failed. Please retry.'
              });
            }
          },
          'expired-callback': () => {
            if (!active) return;
            callbackSettled = true;
            updateState('expired', null, {
              kind: 'expired',
              message: 'Security check expired. Please verify again.'
            });
          },
          'error-callback': (errorCode?: string | number) => {
            if (!active) return;
            callbackSettled = true;
            const classified = classifyTurnstileError(errorCode, {
              hostname: typeof window !== 'undefined' ? window.location.hostname : '',
              isEmbedded: isEmbeddedInFrame
            });
            updateState('error', null, { kind: classified.kind, message: classified.message });
          },
          'timeout-callback': () => {
            if (!active) return;
            callbackSettled = true;
            updateState('expired', null, {
              kind: 'timeout',
              message: 'Security check timed out. Please verify again.'
            });
          }
        });
        widgetIdRef.current = renderedId;
        if (active && !callbackSettled) {
          setStatus(prev => (prev === 'loading' ? 'ready' : prev));
          onStatusChangeRef.current?.('ready');
        }
      } catch {
        if (active) {
          const classified = classifyTurnstileError(null, {
            hostname: typeof window !== 'undefined' ? window.location.hostname : '',
            isEmbedded: isEmbeddedInFrame
          });
          updateState('error', null, { kind: classified.kind, message: classified.message });
        }
      }
    });

    return () => {
      active = false;
      if (lastEmittedTokenRef.current !== null) {
        lastEmittedTokenRef.current = null;
        onTokenChangeRef.current(null);
      }
      const idToRemove = widgetIdRef.current ?? renderedId;
      widgetIdRef.current = null;
      if (idToRemove && typeof window !== 'undefined' && window.turnstile) {
        try {
          window.turnstile.remove(idToRemove);
        } catch {
          // Ignore teardown errors if DOM node is already detached
        }
      }
    };
  }, [siteKey, action, reloadAttempt, isEmbeddedInFrame, updateState]);

  useEffect(() => {
    if (!siteKey || resetSignal <= 0) return;
    if (widgetIdRef.current && typeof window !== 'undefined' && window.turnstile) {
      updateState('ready', null, { kind: 'none' });
      try {
        window.turnstile.reset(widgetIdRef.current);
        return;
      } catch {
        // Fall through to full re-mount if reset fails
      }
    }
    if (typeof window === 'undefined' || !window.turnstile) {
      forceReloadScriptRef.current = true;
    }
    updateState('loading', null, { kind: 'none' });
    setReloadAttempt(prev => prev + 1);
  }, [siteKey, resetSignal, updateState]);

  const handleManualRetry = () => {
    if (disabled) return;
    updateState('loading', null, { kind: 'none' });

    if (
      status !== 'error' &&
      widgetIdRef.current &&
      typeof window !== 'undefined' &&
      window.turnstile
    ) {
      try {
        window.turnstile.reset(widgetIdRef.current);
        setStatus('ready');
        onStatusChangeRef.current?.('ready');
        return;
      } catch {
        // Fall through to clean re-mount when widget cannot reset in place
      }
    }

    if (typeof window === 'undefined' || !window.turnstile || errorKind === 'network') {
      forceReloadScriptRef.current = true;
    }
    setReloadAttempt(prev => prev + 1);
  };

  if (!siteKey) {
    return null;
  }

  const currentHref = typeof window !== 'undefined' ? window.location.href : '';

  return (
    <div
      className={`pt-1 space-y-1.5 ${disabled ? 'opacity-60 pointer-events-none' : ''}`}
      aria-label="Security verification"
      data-turnstile-status={status}
      data-turnstile-error-kind={errorKind}
    >
      <div
        ref={containerRef}
        className="min-h-[65px] w-full flex items-center justify-center rounded-xl"
      />

      {status === 'loading' && (
        <p className="flex items-center justify-center gap-1.5 text-[11px] text-[#6e6e73]" role="status">
          <Loader2 className="w-3 h-3 animate-spin" />
          <span>Loading security verification...</span>
        </p>
      )}

      {status === 'verified' && (
        <p className="flex items-center justify-center gap-1.5 text-[11px] text-[#1f7a4c] font-medium" role="status">
          <CheckCircle2 className="w-3.5 h-3.5" />
          <span>Security verification completed</span>
        </p>
      )}

      {(status === 'expired' || status === 'error') && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl bg-[#fef2f2] border border-[#c92a2a]/20 text-[11px] text-[#991b1b]"
        >
          <span className="flex items-start gap-1.5 text-left flex-1 min-w-[180px]">
            <AlertCircle className="w-3.5 h-3.5 text-[#c92a2a] mt-0.5 shrink-0" />
            <span className="leading-snug">
              {status === 'expired'
                ? errorKind === 'timeout'
                  ? errorMessage
                  : 'Security check expired. Please verify again.'
                : errorMessage}
            </span>
          </span>
          <div className="flex items-center gap-2.5 shrink-0">
            {isEmbeddedInFrame && currentHref && status === 'error' && (
              <a
                href={currentHref}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 font-semibold text-[#1d1d1f] hover:underline"
              >
                <ExternalLink className="w-3 h-3" />
                <span>Open tab</span>
              </a>
            )}
            <button
              type="button"
              onClick={handleManualRetry}
              disabled={disabled}
              className="inline-flex items-center gap-1 font-semibold text-[#0071e3] hover:text-[#0077ed] shrink-0 cursor-pointer disabled:opacity-50"
            >
              <RotateCcw className="w-3 h-3" />
              <span>Retry</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
