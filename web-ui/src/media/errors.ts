export type MediaErrorCode =
  | 'network'
  | 'auth'
  | 'not_found'
  | 'too_large'
  | 'quota'
  | 'rate'
  | 'corrupt'
  | 'size'
  | 'canceled'
  | 'server'
  /** the per-day budget of big files is used up */
  | 'daily'
  /** too many big uploads at once */
  | 'busy'
  /** the server disk has no room right now */
  | 'storage'
  /** a big file past its 24 h storage time */
  | 'expired'
  /** this browser cannot save a file that large */
  | 'unsupported';

export class MediaError extends Error {
  constructor(
    readonly code: MediaErrorCode,
    readonly retryable = false,
  ) {
    super(code);
  }
}
