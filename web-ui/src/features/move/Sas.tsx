import { formatSas } from '../../crypto/move';
import { mv } from './strings';

/** The six digits and the two buttons. Both phones show this; the human compares. Nothing is sent until "The codes match" is tapped. */
export function SasCompare({ sas, matchDisabled, onMatch, onDiffer }: { sas: string; matchDisabled?: boolean; onMatch: () => void; onDiffer: () => void }) {
  return (
    <>
      <h1 class="big-msg">{mv('cmpTitle')}</h1>
      <p>{mv('cmpBody')}</p>
      <p class="move-sas" dir="ltr" role="status" aria-label={formatSas(sas)}>
        {formatSas(sas)}
      </p>
      <div class="stack">
        <button type="button" class="btn primary" disabled={matchDisabled} onClick={onMatch}>
          {mv('match')}
        </button>
        <button type="button" class="btn secondary danger-text" onClick={onDiffer}>
          {mv('differ')}
        </button>
      </div>
    </>
  );
}
