import { useEffect, useState } from 'react';

// Include large iPads with an attached pointer. Short landscape phones keep
// their existing editor layout, and narrowing a mouse-only window keeps its rail.
const query = '(any-pointer: coarse) and (min-width: 768px) and (max-width: 1440px) and (min-height: 541px)';

export function useTouchTablet() {
  const [tablet, setTablet] = useState(() => typeof window !== 'undefined' && window.matchMedia(query).matches);
  useEffect(() => {
    const media = window.matchMedia(query);
    const update = () => setTablet(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  return tablet;
}
