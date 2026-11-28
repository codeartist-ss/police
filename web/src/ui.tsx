import { useEffect, useRef, useState } from 'react';

export const reducedMotion = () => typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
export const rs = (n: number) => 'Rs. ' + Math.round(n).toLocaleString('en-US');
export const clock = (ts: number) => new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

/** Counts a number up (or down) to its target. Instant under prefers-reduced-motion. */
export function useCountUp(target: number, ms = 800) {
  const [v, setV] = useState(target);
  const cur = useRef(target);
  useEffect(() => {
    if (reducedMotion() || cur.current === target) { cur.current = target; setV(target); return; }
    const from = cur.current, start = performance.now();
    let raf = 0;
    const tick = (t: number) => {
      const p = Math.min(1, (t - start) / ms), e = 1 - Math.pow(1 - p, 3);
      cur.current = Math.round(from + (target - from) * e); setV(cur.current);
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target, ms]);
  return v;
}

/** iOS-style segmented control. The thumb slides with a transform. */
export function Segmented({ options, value, onChange, label, dark = false, disabled = false }: { options: { id: string; label: string }[]; value: string; onChange: (id: string) => void; label: string; dark?: boolean; disabled?: boolean }) {
  const i = Math.max(0, options.findIndex((o) => o.id === value));
  return (
    <div className={'seg' + (dark ? ' dark' : '')} role="tablist" aria-label={label} style={{ ['--n' as any]: options.length, ['--i' as any]: i }}>
      <span className="seg-thumb" aria-hidden="true" />
      {options.map((o) => <button key={o.id} role="tab" aria-selected={o.id === value} disabled={disabled} className={o.id === value ? 'on' : ''} onClick={() => onChange(o.id)}>{o.label}</button>)}
    </div>
  );
}

export const P = { check: 'M5 12.5l4.5 4.5L19 7.5', x: 'M6 6l12 12M18 6L6 18', lock: 'M7 11V8a5 5 0 0110 0v3M5 11h14v9H5z', shield: 'M12 3l7 2.5V11c0 4.5-3 8-7 10-4-2-7-5.5-7-10V5.5z', ban: 'M12 21a9 9 0 100-18 9 9 0 000 18zM5.6 5.6l12.8 12.8', arrow: 'M5 12h14M13 6l6 6-6 6' };
export const Icon = ({ d, size = 20 }: { d: string; size?: number }) => <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>;
/** A checkmark that draws itself. */
export const DrawCheck = ({ size = 56 }: { size?: number }) => <svg className="draw" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={P.check} pathLength={30} /></svg>;
