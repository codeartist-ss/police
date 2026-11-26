export type HardSignal = 'otp_context_mismatch' | 'replay' | 'sig_invalid' | 'payload_mismatch' | 'honey_touch';
export type SoftSignal = 'new_device' | 'network_change' | 'fast_commit';
export type Signal = HardSignal | SoftSignal;
export type SessionClass = 'real' | 'limited' | 'shadow';
export type Outcome = 'real' | 'limited' | 'forbidden' | 'shadow';

export interface RouteInput { sessionClass: SessionClass; proven: boolean; hard: HardSignal[]; soft: SoftSignal[] }
export interface Decision { outcome: Outcome; signals: Signal[] }

/** Pure routing at a commit point. `proven` = trusted device AND a valid signature on this request. */
export function route(i: RouteInput): Decision {
  const signals = [...new Set<Signal>([...i.hard, ...i.soft])];
  if (i.sessionClass === 'shadow') return { outcome: 'shadow', signals };
  if (i.hard.length >= 1 && signals.length >= 2 && !i.proven) return { outcome: 'shadow', signals };
  if (i.hard.length >= 1) return { outcome: 'forbidden', signals };
  if (!i.proven) return { outcome: 'limited', signals };
  return { outcome: 'real', signals };
}
