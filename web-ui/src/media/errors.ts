export type MediaErrorCode = 'network' | 'auth' | 'not_found' | 'too_large' | 'quota' | 'rate' | 'corrupt' | 'size' | 'canceled' | 'server';

export class MediaError extends Error {
  constructor(
    readonly code: MediaErrorCode,
    readonly retryable = false,
  ) {
    super(code);
  }
}
