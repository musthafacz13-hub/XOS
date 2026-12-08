import React from 'react';
import {
  ChevronRight,
  CircleHelp,
  FileText,
  Info,
  ShieldCheck,
  type LucideIcon
} from 'lucide-react';

export type SettingsInfoModalType = 'about' | 'privacy' | 'terms' | 'faq';

export interface AboutLegalSupportItem {
  id: SettingsInfoModalType;
  title: string;
  subtitle: string;
  modalTitle: string;
  modalSubtitle: string;
  icon: LucideIcon;
}

export const ABOUT_LEGAL_SUPPORT_ITEMS: readonly AboutLegalSupportItem[] = [
  {
    id: 'about',
    title: 'About OVELIS',
    subtitle: 'Developer details & open-source repository',
    modalTitle: 'About OVELIS',
    modalSubtitle: 'Personal workspace overview and open-source repository',
    icon: Info
  },
  {
    id: 'privacy',
    title: 'Privacy Policy',
    subtitle: 'RLS isolation, AI processing & data resets',
    modalTitle: 'Privacy Policy',
    modalSubtitle: 'How your account, database records, and AI requests are handled',
    icon: ShieldCheck
  },
  {
    id: 'terms',
    title: 'Terms & Conditions',
    subtitle: 'Usage rules, disclaimers & liability',
    modalTitle: 'Terms & Conditions',
    modalSubtitle: 'User responsibilities, financial disclaimers, and service terms',
    icon: FileText
  },
  {
    id: 'faq',
    title: 'FAQs',
    subtitle: 'Salary calculation, backups & resets',
    modalTitle: 'Frequently Asked Questions',
    modalSubtitle: 'Answers about security, salary, exports, and resets',
    icon: CircleHelp
  }
] as const;

interface AboutLegalSupportSectionProps {
  onSelect: (modal: SettingsInfoModalType) => void;
}

export const AboutLegalSupportSection = ({
  onSelect
}: AboutLegalSupportSectionProps): React.JSX.Element => {
  return (
    <section
      aria-labelledby="settings-info-heading"
      className="grid grid-cols-1 md:grid-cols-12 gap-5 md:gap-10 py-7 border-t border-black/[0.06]"
    >
      <div className="md:col-span-4 space-y-1">
        <h3
          id="settings-info-heading"
          className="text-[15px] font-semibold text-[#1d1d1f] tracking-[-0.01em]"
        >
          About, Legal &amp; Support
        </h3>
        <p className="text-xs text-[#6e6e73] leading-relaxed">
          App details, data privacy, legal terms, and help.
        </p>
      </div>

      <div className="md:col-span-8">
        <div className="rounded-2xl bg-white border border-black/[0.08] overflow-hidden">
          <ul className="m-0 p-0 list-none" role="list">
            {ABOUT_LEGAL_SUPPORT_ITEMS.map((item, idx) => {
              const Icon = item.icon;
              return (
                <li key={item.id}>
                  {idx > 0 && (
                    <div
                      className="h-px bg-black/[0.06] ml-[60px] sm:ml-[64px]"
                      aria-hidden="true"
                    />
                  )}
                  <button
                    type="button"
                    onClick={() => onSelect(item.id)}
                    aria-haspopup="dialog"
                    data-support-item={item.id}
                    className="group w-full min-h-[56px] sm:min-h-[52px] px-4 py-2.5 sm:py-3 flex items-center justify-between gap-3 text-left bg-white hover:bg-[#f5f5f7]/65 active:bg-[#ebebef] transition-colors duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#0071e3]"
                  >
                    <span className="min-w-0 flex-1 flex items-center gap-3">
                      <span
                        className="w-8 h-8 sm:w-9 sm:h-9 rounded-[10px] bg-[#f5f5f7] text-[#0071e3] group-hover:bg-[#e8f2ff] group-focus-visible:bg-[#e8f2ff] group-active:scale-[0.95] flex items-center justify-center shrink-0 transition-all duration-150"
                        aria-hidden="true"
                      >
                        <Icon className="w-[17px] h-[17px]" strokeWidth={1.85} />
                      </span>
                      <span className="min-w-0 flex-1 flex flex-col justify-center">
                        <span className="text-[14px] font-medium text-[#1d1d1f] tracking-[-0.01em] leading-snug truncate">
                          {item.title}
                        </span>
                        <span className="text-xs text-[#6e6e73] leading-snug truncate mt-0.5">
                          {item.subtitle}
                        </span>
                      </span>
                    </span>

                    <ChevronRight
                      className="w-4 h-4 text-[#86868b] group-hover:text-[#0071e3] group-hover:translate-x-0.5 group-focus-visible:text-[#0071e3] transition-all duration-150 shrink-0"
                      strokeWidth={2}
                      aria-hidden="true"
                    />
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      </div>
    </section>
  );
};
