import { signal } from '@preact/signals';
import { path } from './router';

/**
 * The side menu (drawer) of the chat list. History convention (same idea as ui/overlays.tsx): opening pushes ONE history entry
 * (`dr: 1`), so the browser/device Back button closes it; every other way of closing pops that entry again (Escape, scrim) or
 * REPLACES it with the destination (picking "Settings"), so no stale entry is ever left behind.
 */
export const drawerOpen = signal(false);
/** Settings reads this once on mount: where to scroll/focus (the profile card opens Settings at the name field). */
export const settingsTarget = signal<'name' | null>(null);
/** Whether closing should give the focus back to the hamburger (false when a screen took over). */
export let restoreFocus = true;

type HState = { depth?: number; dr?: number } | null;
const hs = (): HState => history.state as HState;

export function openDrawer(): void {
  if (drawerOpen.peek()) return;
  restoreFocus = true;
  history.pushState({ ...(hs() ?? {}), depth: (hs()?.depth ?? 0) + 1, dr: 1 }, '');
  drawerOpen.value = true;
}

/** Closes without navigating (Escape, scrim): pops our history entry; the popstate handler flips the signal. */
export function closeDrawer(): void {
  if (!drawerOpen.peek()) return;
  if (hs()?.dr) history.back();
  else drawerOpen.value = false;
}

/** Picks a menu destination: the drawer's history entry becomes the destination (back from there returns to the list). */
export function closeDrawerTo(to: string): void {
  restoreFocus = false;
  if (drawerOpen.peek() && hs()?.dr) {
    history.replaceState({ depth: hs()?.depth ?? 1 }, '', to);
    path.value = to;
    drawerOpen.value = false;
  } else {
    drawerOpen.value = false;
    if (to !== path.value) {
      history.pushState({ depth: (hs()?.depth ?? 0) + 1 }, '', to);
      path.value = to;
    }
  }
}

/** Wires popstate (Back closes, Forward re-opens) and drops a `dr` flag left over from a reload. Returns the cleanup. */
export function initDrawer(): () => void {
  if (hs()?.dr && !drawerOpen.peek()) history.replaceState({ ...hs(), dr: undefined }, '');
  const onPop = () => {
    const open = !!hs()?.dr;
    if (open !== drawerOpen.peek()) {
      if (open) restoreFocus = true;
      drawerOpen.value = open;
    }
  };
  addEventListener('popstate', onPop);
  return () => removeEventListener('popstate', onPop);
}
