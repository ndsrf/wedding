import { useEffect, useRef } from 'react';

const CHANGE_APPROVED = 'nupcibot:change-approved';

/** Tells open pages that a change proposed by NupciBot was just applied. */
export function announceChangeApproved(): void {
  window.dispatchEvent(new Event(CHANGE_APPROVED));
}

/** For pages that fetch their own data, which router.refresh() does not reach. */
export function useChangeApproved(reload: () => void): void {
  const latest = useRef(reload);
  useEffect(() => {
    latest.current = reload;
  });
  useEffect(() => {
    const listener = () => latest.current();
    window.addEventListener(CHANGE_APPROVED, listener);
    return () => window.removeEventListener(CHANGE_APPROVED, listener);
  }, []);
}
