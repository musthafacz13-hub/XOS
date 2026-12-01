import React from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { MOTION_EASINGS } from '../../utils/motion';

export type OvelisAiLogoSize = 'xs' | 'sm' | 'md' | 'lg';

export interface OvelisAiLogoProps {
  size?: OvelisAiLogoSize;
  active?: boolean;
  className?: string;
  decorative?: boolean;
}

const SIZE_CLASSES: Record<OvelisAiLogoSize, { box: string; px: number }> = {
  xs: { box: 'w-6 h-6 rounded-lg p-1', px: 24 },
  sm: { box: 'w-8 h-8 rounded-xl p-1.5', px: 32 },
  md: { box: 'w-10 h-10 rounded-xl p-1.5', px: 40 },
  lg: { box: 'w-14 h-14 rounded-2xl p-2.5', px: 56 }
};

/**
 * Original Muse-inspired OVELIS AI emblem.
 * Features open calligraphic cradle arcs in dark ink (#1d1d1f) framing an ascending
 * sky-blue harmonic wave (#0071e3) and poised Muse crest node (#2997ff) on a white surface.
 * Remains completely still at rest; animates smoothly over 0.5s on reveal, hover, or active responses.
 */
export const OvelisAiLogo: React.FC<OvelisAiLogoProps> = React.memo(({
  size = 'sm',
  active = false,
  className = '',
  decorative = true
}) => {
  const prefersReducedMotion = useReducedMotion();
  const { box, px } = SIZE_CLASSES[size];
  const subtleTransition = {
    duration: prefersReducedMotion ? 0 : 0.5,
    ease: MOTION_EASINGS.soft
  };

  return (
    <motion.div
      data-testid="ovelis-ai-logo"
      initial={prefersReducedMotion ? false : { opacity: 0, y: 2, rotate: -6, scale: 0.96 }}
      animate={
        prefersReducedMotion
          ? { opacity: 1, y: 0, rotate: 0, scale: 1 }
          : {
              opacity: 1,
              y: active ? -1 : 0,
              rotate: active ? 6 : 0,
              scale: active ? 1.03 : 1
            }
      }
      whileHover={prefersReducedMotion ? undefined : { y: -1.5, rotate: 6 }}
      transition={subtleTransition}
      className={`bg-white flex items-center justify-center shrink-0 select-none transition-[border-color,box-shadow] duration-500 ease-[cubic-bezier(0.22,1,0.36,1)] ${
        active
          ? 'border border-[#0071e3]/35 shadow-[0_2px_10px_rgba(0,113,227,0.10)]'
          : 'border border-black/[0.08] shadow-2xs'
      } ${box} ${className}`}
      {...(decorative ? { 'aria-hidden': true } : { role: 'img', 'aria-label': 'OVELIS AI Logo' })}
    >
      <svg
        width={px}
        height={px}
        viewBox="0 0 32 32"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        className="w-full h-full overflow-visible"
      >
        {/* Calligraphic Muse cradle arcs (open negative space) */}
        <motion.path
          d="M9.4 6.8C5.4 10.6 5.4 18.8 10.1 23.6"
          stroke="#1d1d1f"
          strokeWidth="2.1"
          strokeLinecap="round"
          animate={prefersReducedMotion ? undefined : { rotate: active ? -4 : 0 }}
          style={{ originX: '16px', originY: '16px' }}
          transition={subtleTransition}
        />
        <motion.path
          d="M22.6 8.4C26.5 12.2 26.5 20.4 21.9 24.4"
          stroke="#1d1d1f"
          strokeWidth="2.1"
          strokeLinecap="round"
          animate={prefersReducedMotion ? undefined : { rotate: active ? 4 : 0 }}
          style={{ originX: '16px', originY: '16px' }}
          transition={subtleTransition}
        />

        {/* Lower tonal counterweight arc */}
        <path
          d="M12.6 25.1C15.6 26.1 18.8 25.4 21.1 23.5"
          stroke="#2997FF"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeOpacity="0.85"
        />

        {/* Ascending Muse harmonic wave */}
        <motion.path
          d="M8.8 20.1C11.9 14.3 15.2 12.1 18.2 14.1C20.2 15.4 21.9 13.7 23.4 10.1"
          stroke="#0071E3"
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
          animate={
            prefersReducedMotion
              ? undefined
              : active
                ? { y: [0, -1, 0], opacity: [0.85, 1, 0.85] }
                : { y: 0, opacity: 1 }
          }
          transition={
            active && !prefersReducedMotion
              ? { duration: 2.2, repeat: Infinity, ease: 'easeInOut' }
              : subtleTransition
          }
        />

        {/* Poised floating Muse crest node */}
        <motion.circle
          cx="15.8"
          cy="7.3"
          r="2.15"
          fill="#2997FF"
          animate={
            prefersReducedMotion
              ? undefined
              : active
                ? { y: [0, -1.3, 0], scale: [1, 1.12, 1] }
                : { y: 0, scale: 1 }
          }
          style={{ originX: '15.8px', originY: '7.3px' }}
          transition={
            active && !prefersReducedMotion
              ? { duration: 2.2, repeat: Infinity, ease: 'easeInOut' }
              : subtleTransition
          }
        />
      </svg>
    </motion.div>
  );
});

export const JarvisLogo = OvelisAiLogo;
