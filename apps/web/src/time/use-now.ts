import { useEffect, useState } from 'react';

const MINUTE_IN_MS = 60 * 1000;

/** What time it is, for a page that stays open: "in 6 days" has to become "in 5 days". */
export function useNow(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => {
      setNow(new Date());
    }, MINUTE_IN_MS);
    return () => {
      clearInterval(timer);
    };
  }, []);
  return now;
}
