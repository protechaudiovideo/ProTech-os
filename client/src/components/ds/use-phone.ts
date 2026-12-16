// useIsPhone: true below md (768px), where the phone layout applies (bottom tab bar, bottom sheets, the + button).
// Read synchronously on the first render so a sheet that opens straight away does not flash as a dialog.
import { useEffect, useState } from 'react';

export const PHONE_QUERY = '(max-width: 767px)';

export function useIsPhone() {
  const [phone, setPhone] = useState(() => typeof window !== 'undefined' && window.matchMedia(PHONE_QUERY).matches);
  useEffect(() => {
    const mql = window.matchMedia(PHONE_QUERY);
    const on = () => setPhone(mql.matches);
    on();
    mql.addEventListener('change', on);
    return () => mql.removeEventListener('change', on);
  }, []);
  return phone;
}
