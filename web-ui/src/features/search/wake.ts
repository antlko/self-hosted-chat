/** The index starts late on its own (features/search/index.ts); the search UI calls wakeSearch() on first focus/open to start it at once. */
let starter: (() => void) | null = null;
export const setSearchStarter = (fn: (() => void) | null): void => {
  starter = fn;
};
export const wakeSearch = (): void => starter?.();
