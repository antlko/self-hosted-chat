/**
 * Event sources that trigger immediate reconnects. Injected so Node tests can drive them;
 * `browserEnv()` wires the real window/document events.
 */
import type { Unsubscribe } from '../engine/util';

export interface EnvSources {
  onOnline(cb: () => void): Unsubscribe;
  onVisibility(cb: (visible: boolean) => void): Unsubscribe;
  onPageShow(cb: () => void): Unsubscribe;
  isVisible(): boolean;
}

export function browserEnv(): EnvSources {
  const w = globalThis as unknown as Window;
  const d = globalThis.document;
  const listen = (target: EventTarget | undefined, name: string, cb: () => void): Unsubscribe => {
    if (!target) return () => undefined;
    target.addEventListener(name, cb);
    return () => target.removeEventListener(name, cb);
  };
  return {
    onOnline: (cb) => listen(w, 'online', cb),
    onVisibility: (cb) => listen(d, 'visibilitychange', () => cb(d.visibilityState === 'visible')),
    onPageShow: (cb) => listen(w, 'pageshow', cb),
    isVisible: () => (d ? d.visibilityState === 'visible' : true),
  };
}

/** Test / headless environment: events are fired by hand. */
export class ManualEnv implements EnvSources {
  private visible = true;
  private readonly online = new Set<() => void>();
  private readonly vis = new Set<(v: boolean) => void>();
  private readonly show = new Set<() => void>();
  onOnline(cb: () => void): Unsubscribe {
    this.online.add(cb);
    return () => this.online.delete(cb);
  }
  onVisibility(cb: (v: boolean) => void): Unsubscribe {
    this.vis.add(cb);
    return () => this.vis.delete(cb);
  }
  onPageShow(cb: () => void): Unsubscribe {
    this.show.add(cb);
    return () => this.show.delete(cb);
  }
  isVisible(): boolean {
    return this.visible;
  }
  fireOnline(): void {
    for (const cb of [...this.online]) cb();
  }
  setVisible(v: boolean): void {
    this.visible = v;
    for (const cb of [...this.vis]) cb(v);
  }
  firePageShow(): void {
    for (const cb of [...this.show]) cb();
  }
}
