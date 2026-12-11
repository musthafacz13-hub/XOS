/**
 * Cloudflare Turnstile CAPTCHA widget.
 * Enabled when VITE_TURNSTILE_SITE_KEY is configured in frontend environment variables.
 * Exposes loading, ready, verified, expired, and error states, binds the auth action,
 * supports retry/reset without full-page reload, and never accesses secret keys.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, CheckCircle2, Loader2, RotateCcw } from 'lucide-react';

export type TurnstileAuthAction =
  | 'login'
  | 'signup'
  | 'magic_link'
  | 'forgot_password'
  | 'resend_verification'
  | 'reset_password';

export type TurnstileStatus = 'loading' | 'ready' | 'verified' | 'expired' | 'error';

interface TurnstileWidgetOptions {
  sitekey: string;
  action?: string;
  theme?: 'light' | 'dark' | 'auto';
  size?: 'normal' | 'compact' | 'flexible';
  callback?: (token: string) => void;
  'expired-callback'?: () => void;
  'error-callback'?: () => void;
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

function loadTurnstileScript(): Promise<TurnstileApi | null> {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return Promise.resolve(null);
  }
  if (window.turnstile) {
    return Promise.resolve(window.turnstile);
  }
  if (turnstileLoadPromise) {
    return turnstileLoadPromise;
  }

  turnstileLoadPromise = new Promise<TurnstileApi | null>((resolve) => {
    const existing = document.querySelector<HTMLScriptElement>(
      'script[src^="https://challenges.cloudflare.com/turnstile/v0/api.js"]'
    );

    const resolveWhenReady = () => {
      resolve(window.turnstile ?? null);
    };

    if (existing) {
      if (window.turnstile) {
        resolve(window.turnstile);
        return;
      }
      existing.addEventListener('load', resolveWhenReady, { once: true });
      existing.addEventListener(
        'error',
        () => {
          turnstileLoadPromise = null;
          resolve(null);
        },
        { once: true }
      );
      return;
    }

    const script = document.createElement('script');
    script.src = TURNSTILE_SCRIPT_SRC;
    script.async = true;
    script.defer = true;
    script.addEventListener('load', resolveWhenReady, { once: true });
    script.addEventListener(
      'error',
      () => {
        turnstileLoadPromise = null;
        resolve(null);
      },
      { once: true }
    );
    document.head.appendChild(script);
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
  const [status, setStatus] = useState<TurnstileStatus>('loading');
  const [reloadAttempt, setReloadAttempt] = useState(0);

  onTokenChangeRef.current = onTokenChange;
  onStatusChangeRef.current = onStatusChange;

  const updateState = useCallback((nextStatus: TurnstileStatus, token: string | null) => {
    setStatus(nextStatus);
    onStatusChangeRef.current?.(nextStatus);
    onTokenChangeRef.current(token);
  }, []);

  useEffect(() => {
    if (!siteKey) return;

    let active = true;
    let renderedId: string | null = null;
    updateState('loading', null);

    loadTurnstileScript().then((api) => {
      if (!active) return;
      if (!api || !containerRef.current) {
        updateState('error', null);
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
          callback: (token: string) => {
            if (!active) return;
            const cleanToken = typeof token === 'string' ? token.trim() : '';
            if (cleanToken) {
              updateState('verified', cleanToken);
            } else {
              updateState('error', null);
            }
          },
          'expired-callback': () => {
            if (active) {
              updateState('expired', null);
            }
          },
          'error-callback': () => {
            if (active) {
              updateState('error', null);
            }
          },
          'timeout-callback': () => {
            if (active) {
              updateState('expired', null);
            }
          }
        });
        widgetIdRef.current = renderedId;
        if (active) {
          setStatus(prev => (prev === 'loading' ? 'ready' : prev));
          onStatusChangeRef.current?.('ready');
        }
      } catch {
        if (active) {
          updateState('error', null);
        }
      }
    });

    return () => {
      active = false;
      onTokenChangeRef.current(null);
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
  }, [siteKey, action, reloadAttempt, updateState]);

  useEffect(() => {
    if (!siteKey || resetSignal <= 0) return;
    updateState('ready', null);
    if (widgetIdRef.current && typeof window !== 'undefined' && window.turnstile) {
      try {
        window.turnstile.reset(widgetIdRef.current);
      } catch {
        setReloadAttempt(prev => prev + 1);
      }
    }
  }, [siteKey, resetSignal, updateState]);

  const handleManualRetry = () => {
    updateState('loading', null);
    if (widgetIdRef.current && typeof window !== 'undefined' && window.turnstile) {
      try {
        window.turnstile.reset(widgetIdRef.current);
        setStatus('ready');
        onStatusChangeRef.current?.('ready');
        return;
      } catch {
        // Fall through to clean re-mount when widget cannot reset in place
      }
    }
    turnstileLoadPromise = null;
    setReloadAttempt(prev => prev + 1);
  };

  if (!siteKey) {
    return null;
  }

  return (
    <div
      className={`pt-1 space-y-1.5 ${disabled ? 'opacity-60 pointer-events-none' : ''}`}
      aria-label="Security verification"
      data-turnstile-status={status}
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
          className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-[#fef2f2] border border-[#c92a2a]/20 text-[11px] text-[#991b1b]"
        >
          <span className="flex items-center gap-1.5 text-left">
            <AlertCircle className="w-3.5 h-3.5 text-[#c92a2a] shrink-0" />
            <span>
              {status === 'expired'
                ? 'Security check expired. Please verify again.'
                : 'Security verification failed. Please retry.'}
            </span>
          </span>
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
      )}
    </div>
  );
};
