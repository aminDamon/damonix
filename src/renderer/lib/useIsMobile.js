import { useEffect, useState } from 'react';

// One shared breakpoint for the whole renderer: below Tailwind's `md` (768px) the app uses the
// single-column mobile shell (chat OR office, bottom tab bar, drawers). Keep in sync with the
// `@media (max-width: 767px)` block in styles/index.css.
export const MOBILE_QUERY = '(max-width: 767px)';

export function useIsMobile() {
  const get = () => (typeof window !== 'undefined' && window.matchMedia ? window.matchMedia(MOBILE_QUERY).matches : false);
  const [mobile, setMobile] = useState(get);
  useEffect(() => {
    if (!window.matchMedia) return undefined;
    const mq = window.matchMedia(MOBILE_QUERY);
    const on = () => setMobile(mq.matches);
    on();
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return mobile;
}
