import { useEffect, useRef } from 'preact/hooks';
import { isSeasonBg, seasonOf } from '../../engine/profilebg';
import './profilebg.css';

/**
 * The art of one seasonal profile background (`pf-<season>-<n>`, or the v1.12.0 `pf-<season>`): a CSS sky (painted at once) and a canvas with the scene, mounted from a
 * lazy chunk. `still`: the still frame only (picker tiles). Fills its positioned parent. The id is only ever matched against OUR table.
 */
export function SeasonArt({ id, still }: { id: string; still?: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const cv = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (!isSeasonBg(id)) return;
    let dead = false;
    let stop: (() => void) | undefined;
    import('./scene/mount')
      .then((m) => {
        if (!dead && host.current && cv.current) stop = m.mountSeason({ host: host.current, canvas: cv.current, id, still });
      })
      .catch((e: unknown) => {
        console.warn('profile background failed to load', e);
        cv.current?.setAttribute('data-fx', 'error');
      });
    return () => {
      dead = true;
      stop?.();
    };
  }, [id, still]);
  const sn = seasonOf(id);
  if (!sn) return null;
  const sk = `${sn.season}-${sn.n}`;
  return (
    <div ref={host} class="ph-sky" data-s={sk}>
      <canvas ref={cv} class="ph-cv" />
    </div>
  );
}
