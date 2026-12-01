import { EngineError } from '../../engine';
import { t } from '../../i18n';

/** Text for a failed restore (code or link). Generic on purpose for "not found": the server never says whether a code exists. */
export function restoreMessage(e: unknown, via: 'code' | 'link'): string {
  if (e instanceof EngineError) {
    switch (e.code) {
      case 'RECOVERY_CODE_INVALID': {
        const d = e.data ?? {};
        switch (d.reason) {
          case 'empty':
            return t('rec.err.empty');
          case 'length':
            return t('rec.err.length', { n: String(d.got ?? 0) });
          case 'chars':
            return t('rec.err.chars', { n: String(d.at ?? 1) });
          default:
            return t('rec.err.checksum');
        }
      }
      case 'RECOVERY_FAILED':
        return t(e.data?.code === 'bad_link' ? 'rec.err.clock' : 'rec.err.failed');
      case 'RECOVERY_NOT_FOUND':
        return t(via === 'link' ? 'rec.link.bad' : 'rec.err.notfound');
      case 'RECOVERY_THROTTLED':
        return t('rec.err.throttled');
      case 'OFFLINE':
        return t('on.err.network');
    }
  }
  return t('rec.err.failed');
}

/** Text for a failed create / replace / delete. */
export function createMessage(e: unknown): string {
  if (e instanceof EngineError) {
    if (e.code === 'OFFLINE') return t('rec.err.offline');
    if (e.code === 'RECOVERY_THROTTLED') return t('rec.err.throttled');
  }
  return t('rec.err.generic');
}
