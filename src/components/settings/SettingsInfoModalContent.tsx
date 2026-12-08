import React from 'react';
import { ExternalLink, ShieldCheck, Sparkles, Lock, Scale } from 'lucide-react';
import { XOSLogo } from '../common/XOSLogo';
import { SECONDARY_BUTTON_CLASS } from '../ui';
import type { SettingsInfoModalType } from './AboutLegalSupportSection';

interface SettingsInfoModalContentProps {
  modalType: SettingsInfoModalType;
}

const GITHUB_REPO_URL = 'https://github.com/musthafacz13-hub/XOS';

const ABOUT_CAPABILITIES = [
  {
    title: 'Cash Flow & Balances',
    detail:
      'Tracks Expenses, Income, Available Money, Savings Reserves, and Total Outflow across multi-currency ledgers.'
  },
  {
    title: 'Debt & Obligations',
    detail:
      'Separates Receivables and Payables with partial or full repayments synced to your cash ledger.'
  },
  {
    title: 'Attendance & Daily Salary',
    detail:
      'Logs Full Day, Half Day, Absent, and Holiday attendance with historical daily-rate snapshots and salary payouts.'
  },
  {
    title: 'Goals, Notes & PDF Reports',
    detail:
      'Manages goal reserves, rich workspace notes with atomic expense conversion, calculator tools, and local A4 PDF statements.'
  }
] as const;

const ABOUT_TECH_STACK = [
  { label: 'Frontend', value: 'React 19, TypeScript, Vite PWA, Tailwind CSS' },
  { label: 'Auth & Database', value: 'Supabase Auth (PKCE) & PostgreSQL Row-Level Security' },
  { label: 'AI Endpoints', value: 'Server-side Node.js / Vercel routes using Groq & Google Gemini' },
  { label: 'Charts & Exports', value: 'Recharts visualizations & client-side jsPDF generation' }
] as const;

export const SettingsInfoModalContent = ({
  modalType
}: SettingsInfoModalContentProps): React.JSX.Element => {
  if (modalType === 'about') {
    return (
      <div className="space-y-6 text-[13px] sm:text-[13.5px] text-[#6e6e73] leading-[1.65]">
        {/* Brand Overview */}
        <div className="flex items-start gap-3.5 pb-5 border-b border-black/[0.06]">
          <div className="w-11 h-11 rounded-2xl bg-[#f5f5f7] border border-black/[0.06] flex items-center justify-center shrink-0">
            <XOSLogo size="xs" alt="OVELIS logo" />
          </div>
          <div className="min-w-0 space-y-1">
            <h4 className="text-[15px] font-semibold text-[#1d1d1f] tracking-[-0.015em]">
              OVELIS (XOS)
            </h4>
            <p className="text-xs text-[#6e6e73] leading-relaxed">
              A private Personal Life Operating System designed to unify daily finances, work attendance, salary calculations, debt tracking, notes, and bilingual AI insights in one calm workspace.
            </p>
          </div>
        </div>

        {/* Core Modules */}
        <section className="space-y-3" aria-labelledby="about-modules-heading">
          <h4 id="about-modules-heading" className="text-[13px] font-semibold text-[#1d1d1f]">
            What OVELIS Includes
          </h4>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-3.5">
            {ABOUT_CAPABILITIES.map((cap) => (
              <div key={cap.title} className="space-y-0.5">
                <p className="text-[13px] font-medium text-[#1d1d1f]">{cap.title}</p>
                <p className="text-xs text-[#6e6e73] leading-relaxed">{cap.detail}</p>
              </div>
            ))}
          </div>
          <div className="pt-1 flex items-start gap-2.5 text-xs text-[#6e6e73]">
            <Sparkles className="w-4 h-4 text-[#0071e3] shrink-0 mt-0.5" aria-hidden="true" />
            <p className="leading-relaxed">
              <span className="font-medium text-[#1d1d1f]">OVELIS AI:</span> Supports English, Malayalam, and Manglish text or voice prompts, grounded over your signed-in workspace summary with confirmation-first editable transaction previews.
            </p>
          </div>
        </section>

        {/* Architecture & Developer */}
        <section
          className="pt-5 border-t border-black/[0.06] space-y-3"
          aria-labelledby="about-architecture-heading"
        >
          <h4 id="about-architecture-heading" className="text-[13px] font-semibold text-[#1d1d1f]">
            Developer &amp; Architecture
          </h4>
          <dl className="divide-y divide-black/[0.06] border-y border-black/[0.06] text-xs">
            <div className="py-2.5 flex flex-col sm:flex-row sm:items-baseline sm:justify-between gap-1">
              <dt className="font-medium text-[#1d1d1f] shrink-0">Developer</dt>
              <dd className="text-[#6e6e73] sm:text-right">Musthafa CZ</dd>
            </div>
            {ABOUT_TECH_STACK.map((row) => (
              <div
                key={row.label}
                className="py-2.5 flex flex-col sm:flex-row sm:items-baseline sm:justify-between gap-1 sm:gap-4"
              >
                <dt className="font-medium text-[#1d1d1f] shrink-0">{row.label}</dt>
                <dd className="text-[#6e6e73] sm:text-right">{row.value}</dd>
              </div>
            ))}
          </dl>
          <p className="text-xs text-[#86868b] leading-relaxed">
            Release version tags, formal corporate entity details, and a standalone license file are not declared in this workspace package configuration; inspect the public source repository for commit history.
          </p>
        </section>

        <div className="pt-1 flex flex-wrap items-center justify-between gap-3">
          <a
            href={GITHUB_REPO_URL}
            target="_blank"
            rel="noopener noreferrer"
            className={SECONDARY_BUTTON_CLASS}
          >
            <span>View GitHub Repository</span>
            <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
          </a>
        </div>
      </div>
    );
  }

  if (modalType === 'privacy') {
    return (
      <div className="space-y-5 text-[13px] sm:text-[13.5px] text-[#6e6e73] leading-[1.65]">
        <div className="pb-4 border-b border-black/[0.06] flex items-start gap-3">
          <ShieldCheck className="w-4 h-4 text-[#0071e3] shrink-0 mt-1" aria-hidden="true" />
          <p className="text-xs text-[#6e6e73] leading-relaxed">
            OVELIS is an individual open-source project maintained by Musthafa CZ. This notice describes the data flows verified directly in the OVELIS frontend, Supabase schema, and server API handlers.
          </p>
        </div>

        <section className="space-y-1.5">
          <h4 className="font-semibold text-[#1d1d1f]">1. Information We Process</h4>
          <p>
            OVELIS processes account credentials and records you explicitly create across your workspace:
          </p>
          <ul className="list-disc pl-5 space-y-1 text-xs sm:text-[13px]">
            <li>
              <span className="font-medium text-[#1d1d1f]">Account &amp; Profile:</span> Sign-in email address, optional display name, and OAuth profile avatar URL if you sign in with Google.
            </li>
            <li>
              <span className="font-medium text-[#1d1d1f]">Financial &amp; Work Records:</span> Expenses, income entries, custom categories/sources, debt records and repayments, savings reserves, goals, attendance status logs, daily salary rates, salary payouts, notes, and saved OVELIS AI conversations.
            </li>
            <li>
              <span className="font-medium text-[#1d1d1f]">AI &amp; Voice Inputs:</span> Text messages, recent conversation history, summarized workspace context, and temporary audio recordings captured only when you initiate microphone dictation.
            </li>
          </ul>
        </section>

        <section className="space-y-1.5">
          <h4 className="font-semibold text-[#1d1d1f]">2. Supabase Storage &amp; Access Isolation</h4>
          <p>
            Persistent user records are stored in your deployment&apos;s <span className="font-medium text-[#1d1d1f]">Supabase PostgreSQL</span> database and protected by <span className="font-medium text-[#1d1d1f]">Row-Level Security (RLS)</span> policies scoped to your authenticated user ID (<code className="font-mono text-[12px] text-[#1d1d1f]">auth.uid()</code>). Authentication uses Supabase PKCE sessions (<code className="font-mono text-[12px] text-[#1d1d1f]">flowType: &apos;pkce&apos;</code>); raw passwords are never stored in OVELIS application tables or client code.
          </p>
        </section>

        <section className="space-y-1.5">
          <h4 className="font-semibold text-[#1d1d1f]">3. Browser Storage, Sessions &amp; PWA Caching</h4>
          <p>
            OVELIS uses browser storage strictly for essential authentication continuity (<code className="font-mono text-[12px] text-[#1d1d1f]">xos_auth_session</code>), transient verification resend cooldown timers (<code className="font-mono text-[12px] text-[#1d1d1f]">xos_otp_cooldowns_v1</code>), and offline caching of static app assets when installed as a Progressive Web App. OVELIS does not use third-party advertising cookies, behavioral ad trackers, or marketing pixels.
          </p>
        </section>

        <section className="space-y-1.5">
          <h4 className="font-semibold text-[#1d1d1f]">4. Server-Side AI &amp; Voice Processing</h4>
          <p>
            Requests to <code className="font-mono text-[12px] text-[#1d1d1f]">/api/ai/assistant</code>, <code className="font-mono text-[12px] text-[#1d1d1f]">/api/ai/transcribe</code>, and <code className="font-mono text-[12px] text-[#1d1d1f]">/api/ai/speak</code> require an active Supabase user Bearer token, apply request validation and per-IP rate limits, and run strictly on the server so provider API keys are never exposed in client bundles.
          </p>
          <p>
            Prompts, summarized financial context, and on-demand voice audio are forwarded over HTTPS to configured inference providers (<span className="font-medium text-[#1d1d1f]">Groq</span> and/or <span className="font-medium text-[#1d1d1f]">Google Gemini</span>). Audio clips are not permanently archived in Supabase or browser storage, and OVELIS AI cannot commit financial writes without your explicit confirmation on a preview card.
          </p>
        </section>

        <section className="space-y-1.5">
          <h4 className="font-semibold text-[#1d1d1f]">5. Security Boundaries &amp; Third-Party Disclosures</h4>
          <p>
            OVELIS applies HTTPS transport, framing/content-type headers (<code className="font-mono text-[12px] text-[#1d1d1f]">X-Frame-Options: DENY</code>, <code className="font-mono text-[12px] text-[#1d1d1f]">nosniff</code>, <code className="font-mono text-[12px] text-[#1d1d1f]">no-store</code> on API and auth routes), and row-level SQL locking for linked financial operations. However, OVELIS does not claim independent third-party compliance certifications (such as SOC 2 or ISO 27001), and server-side provider log retention for Supabase, Groq, Google Gemini, Google OAuth, and hosting platforms (e.g., Vercel) is governed by those providers&apos; policies and deployment configuration.
          </p>
        </section>

        <section className="space-y-1.5">
          <h4 className="font-semibold text-[#1d1d1f]">6. Data Export, Reset &amp; Account Deletion</h4>
          <p>
            You can generate formatted multi-page PDF reports locally in your browser from Settings or Reports and delete individual records or saved AI chats at any time. Using <span className="font-medium text-[#1d1d1f]">Reset All App Data</span> permanently deletes your transactional records and restores default settings while preserving your login account and profile.
          </p>
          <p className="text-xs text-[#86868b] flex items-start gap-2 pt-0.5">
            <Lock className="w-3.5 h-3.5 shrink-0 mt-0.5" aria-hidden="true" />
            <span>
              Notice: There is currently no self-service authentication account deletion button inside the OVELIS interface; permanent removal of your underlying Supabase Auth user requires administrator action in the hosting Supabase project.
            </span>
          </p>
        </section>
      </div>
    );
  }

  if (modalType === 'terms') {
    return (
      <div className="space-y-5 text-[13px] sm:text-[13.5px] text-[#6e6e73] leading-[1.65]">
        <div className="pb-4 border-b border-black/[0.06] flex items-start gap-3">
          <Scale className="w-4 h-4 text-[#0071e3] shrink-0 mt-1" aria-hidden="true" />
          <p className="text-xs text-[#6e6e73] leading-relaxed">
            These Terms &amp; Conditions govern your use of the OVELIS web application and its server-assisted features. No corporate entity or third-party legal certification is implied.
          </p>
        </div>

        <section className="space-y-1.5">
          <h4 className="font-semibold text-[#1d1d1f]">1. Acceptance &amp; Intended Scope</h4>
          <p>
            By accessing or using OVELIS, you agree to use the application solely for lawful, personal productivity, budgeting, attendance, and record-keeping purposes.
          </p>
        </section>

        <section className="space-y-1.5">
          <h4 className="font-semibold text-[#1d1d1f]">2. Account &amp; Data Responsibility</h4>
          <p>
            You are responsible for safeguarding your login credentials, Magic Links, and connected OAuth sessions, and for all entries or resets executed while signed in. Sign out explicitly when using shared browsers or devices.
          </p>
        </section>

        <section className="space-y-1.5">
          <h4 className="font-semibold text-[#1d1d1f]">3. Acceptable Use</h4>
          <p>
            You agree not to attempt unauthorized access to other accounts, bypass Supabase Row-Level Security or API rate limits, send automated or abusive traffic to <code className="font-mono text-[12px] text-[#1d1d1f]">/api/ai/*</code> endpoints, or upload unlawful or harmful payloads.
          </p>
        </section>

        <section className="space-y-1.5">
          <h4 className="font-semibold text-[#1d1d1f]">4. Financial &amp; AI Calculation Disclaimers</h4>
          <p>
            OVELIS is a personal calculation and organization tool—not a licensed accounting, tax, payroll, investment, or legal service. Dashboard metrics (Available Money, Total Outflow, Savings Reserves, Debt balances, and Earned Salary) are computed directly from the entries and Daily Salary figures you supply.
          </p>
          <p>
            OVELIS AI responses and transaction suggestions rely on third-party language and speech models and may contain errors or omissions. You must verify every transaction preview before confirming a save and independently review any figures before using them for tax, payroll, or financial decisions.
          </p>
        </section>

        <section className="space-y-1.5">
          <h4 className="font-semibold text-[#1d1d1f]">5. Service Availability &amp; Limitations</h4>
          <p>
            Workspace reliability depends on external hosting, Supabase database/authentication services, and third-party AI model providers. Uninterrupted availability, fixed latency guarantees, and permanent offline retention beyond your browser and database state are not guaranteed. Back up important PDF statements before executing destructive resets.
          </p>
        </section>

        <section className="space-y-1.5">
          <h4 className="font-semibold text-[#1d1d1f]">6. Intellectual Property</h4>
          <p>
            The OVELIS source code is published publicly at{' '}
            <a
              href={GITHUB_REPO_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="text-[#0071e3] hover:underline font-medium"
            >
              github.com/musthafacz13-hub/XOS
            </a>
            . Because no standalone <code className="font-mono text-[12px] text-[#1d1d1f]">LICENSE</code> file or package license identifier is included in this local project snapshot, check the upstream repository before redistributing or reusing source code. You retain full ownership of the personal records and documents you create.
          </p>
        </section>

        <section className="space-y-1.5">
          <h4 className="font-semibold text-[#1d1d1f]">7. Disclaimer of Warranties &amp; Limitation of Liability</h4>
          <p>
            To the fullest extent permitted by law, OVELIS is provided &ldquo;as is&rdquo; and &ldquo;as available&rdquo; without express or implied warranties of merchantability, fitness for a particular purpose, accuracy, or non-infringement. Neither the developer nor contributors are liable for indirect, incidental, special, consequential, or data-loss damages arising from application usage, calculation reliance, AI outputs, or third-party service interruptions.
          </p>
        </section>
      </div>
    );
  }

  return (
    <div className="space-y-4 text-[13px] sm:text-[13.5px] text-[#6e6e73] leading-[1.65]">
      <div className="pb-3.5 border-b border-black/[0.06]">
        <h5 className="font-semibold text-[#1d1d1f]">
          How does OVELIS protect my financial and personal data?
        </h5>
        <p className="mt-1">
          OVELIS uses Supabase authentication and strict PostgreSQL Row-Level Security (RLS) policies. Your records are isolated to your account and never shared or exposed publicly.
        </p>
      </div>
      <div className="pb-3.5 border-b border-black/[0.06]">
        <h5 className="font-semibold text-[#1d1d1f]">
          How does OVELIS calculate my earned salary?
        </h5>
        <p className="mt-1">
          Set your Daily Salary in Finance Settings. Each Present Full Day earns 100%, Present Half Day earns 50%, and Absent or Holiday earns ₹0.
        </p>
      </div>
      <div className="pb-3.5 border-b border-black/[0.06]">
        <h5 className="font-semibold text-[#1d1d1f]">
          Can I export my data or install OVELIS as an app?
        </h5>
        <p className="mt-1">
          Yes. You can export formatted multi-page PDF reports from Settings or Reports, and install OVELIS as a Progressive Web App (PWA) on your desktop or mobile device.
        </p>
      </div>
      <div>
        <h5 className="font-semibold text-[#1d1d1f]">
          How do I reset my account data if needed?
        </h5>
        <p className="mt-1">
          You can permanently delete all transactional records (expenses, income, debts, attendance, goals, savings, notes, payouts, and AI chats) while preserving your login account and profile using the &ldquo;Reset All App Data&rdquo; option in Settings.
        </p>
      </div>
    </div>
  );
};
