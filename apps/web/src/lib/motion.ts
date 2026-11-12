/**
 * Motion helpers. Everything here is skipped when the person has asked their
 * system to reduce motion; the CSS in index.css does the same for transitions.
 */

export const EASE_OUT = 'cubic-bezier(0.2, 0.7, 0.2, 1)';

export const reducedMotion = () => typeof window !== 'undefined' && Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);

/**
 * Fade an element in with a slight rise. Uses the Web Animations API, so the
 * element is animated in place rather than re-mounted: nothing reloads.
 */
export function enter(el: Element | null | undefined, { distance = 6, duration = 220 } = {}) {
  if (!el || reducedMotion() || typeof (el as HTMLElement).animate !== 'function') return;
  (el as HTMLElement).animate(
    [
      { opacity: 0, transform: `translateY(${distance}px)` },
      { opacity: 1, transform: 'translateY(0)' },
    ],
    { duration, easing: EASE_OUT },
  );
}
