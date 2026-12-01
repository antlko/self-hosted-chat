import { cleanup } from '@testing-library/preact';
import { afterEach } from 'vitest';

// Newer Node versions (>= 24.5) ship a real process-wide `navigator.locks`. Engines created without an explicit lock provider would then
// share it and block each other ("another tab is moving this device"). The unit tests model a browser without Web Locks and pass their own
// providers (MemoryLocks) where they need locking, so hide it for every test file; results no longer depend on the Node minor version.
Object.defineProperty(globalThis.navigator, 'locks', { value: undefined, configurable: true, writable: true });

afterEach(() => cleanup());
