let narrow = false;
const listeners = new Set<() => void>();

/** Stands for a window as narrow as a phone, because jsdom draws nothing and so has no width. */
export function setNarrow(value: boolean): void {
  narrow = value;
  window.matchMedia = (media) =>
    ({
      media,
      get matches() {
        return narrow;
      },
      addEventListener: (_type: string, listener: () => void) => listeners.add(listener),
      removeEventListener: (_type: string, listener: () => void) => listeners.delete(listener),
    }) as unknown as MediaQueryList;
  for (const listener of listeners) listener();
}
