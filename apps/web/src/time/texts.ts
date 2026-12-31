/** Days and times in words, for every screen. */
export const texts = {
  today: 'today',
  yesterday: 'yesterday',
  tomorrow: 'tomorrow',
  inDays: (days: number) => `in ${String(days)} days`,
  /** The day was before today, and what is due has not happened yet. */
  dueNow: 'due now',
  atTime: (day: string, time: string) => `${day}, ${time}`,
  days: (days: number) => (days === 1 ? '1 day' : `${String(days)} days`),
  months: (months: number) => `${String(months)} months`,
} as const;
