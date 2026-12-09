/**
 * Force update (FORCE_UPDATE=on on the server, docs/decisions/ADR-010-force-update.md). Pure helpers shared by the worker and the page.
 * The server prepends `self.__FORCE_UPDATE__=true;` to /sw.js; a worker that finds the marker and took over from ANOTHER build tells
 * every open window so; a page of the older build then goes through its normal safe reload (never during a call, recording, upload).
 */
export const FORCE_UPDATE_MSG = 'force-update';

/** The worker announces only when the flag is on and it replaced a different build (a first install or the same build again says nothing). */
export function shouldAnnounce(flag: unknown, prev: unknown, build: string): boolean {
  return flag === true && typeof prev === 'string' && prev !== '' && prev !== build;
}

/** A page reacts only to a message that names a build other than its own. */
export function isForceUpdate(data: unknown, ownBuild: string): boolean {
  const d = data as { type?: unknown; build?: unknown } | null;
  return !!d && d.type === FORCE_UPDATE_MSG && typeof d.build === 'string' && d.build !== '' && d.build !== ownBuild;
}
