/** Minimal service-worker typings (the project compiles with the DOM lib, which lacks the worker-only globals). */
export interface ExtendableEventLike extends Event {
  waitUntil(p: Promise<unknown>): void;
}
export interface FetchEventLike extends ExtendableEventLike {
  request: Request;
  respondWith(r: Response | Promise<Response>): void;
}
export interface PushEventLike extends ExtendableEventLike {
  data: { text(): string } | null;
}
export interface NotificationEventLike extends ExtendableEventLike {
  notification: { close(): void; data?: unknown; tag?: string };
}
export interface ClientLike {
  url: string;
  focus?: () => Promise<unknown>;
  postMessage(m: unknown): void;
}
export interface SwScope {
  skipWaiting(): Promise<void>;
  clients: { claim(): Promise<void>; matchAll(o: { type: 'window'; includeUncontrolled: boolean }): Promise<ClientLike[]>; openWindow(u: string): Promise<unknown> };
  registration: {
    scope: string;
    showNotification(title: string, o?: Record<string, unknown>): Promise<void>;
    getNotifications(o?: { tag?: string }): Promise<{ close(): void; data?: unknown }[]>;
    pushManager: { subscribe(o: { userVisibleOnly: boolean; applicationServerKey: BufferSource | string }): Promise<{ toJSON(): unknown }> };
  };
  location: Location;
  addEventListener(type: string, fn: (e: never) => void): void;
}
