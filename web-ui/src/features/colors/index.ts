/**
 * Colour palette feature, initial-bundle part: one-time clean-up of the local store of the removed per-chat colour / chat-list colour (ADR-016,
 * update 2026-12-15). The old IndexedDB `chatcolor` held sealed preferences nobody reads any more; it is deleted once on this device.
 */
import { lsGet, lsSet } from '../../app/storage';
import './colors.css';

if (lsGet('cc.legacyDropped') !== '1' && typeof indexedDB !== 'undefined') {
  try {
    const r = indexedDB.deleteDatabase('chatcolor');
    r.onsuccess = () => lsSet('cc.legacyDropped', '1');
    r.onerror = r.onblocked = () => undefined;
  } catch {
    /* no IndexedDB: nothing to drop */
  }
}
