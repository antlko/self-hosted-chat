const W = 100;
const H = 28;

/** A sparkline drawn with plain SVG (no chart library). `values` are evenly spaced, the Y axis starts at 0. */
export function Spark({ values, label, tone = 'accent' }: { values: number[]; label: string; tone?: 'accent' | 'ok' | 'warn' }) {
  if (values.length < 2) {
    return (
      <svg class="ad-spark" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={label}>
        <line class="ad-spark-empty" x1="0" y1={H - 1} x2={W} y2={H - 1} />
      </svg>
    );
  }
  const max = Math.max(...values, 1e-9);
  const step = W / (values.length - 1);
  const pts = values.map((v, i) => `${(i * step).toFixed(2)},${(H - 2 - (v / max) * (H - 5)).toFixed(2)}`);
  const line = `M${pts.join('L')}`;
  return (
    <svg class={`ad-spark ${tone}`} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={label}>
      <path class="ad-spark-fill" d={`${line}L${W},${H}L0,${H}Z`} />
      <path class="ad-spark-line" d={line} />
    </svg>
  );
}
