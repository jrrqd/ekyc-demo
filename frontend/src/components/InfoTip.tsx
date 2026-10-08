import type { ReactNode } from 'react';
import type { Provenance } from '../types';

/**
 * Hover-revealed explanation of where a score comes from.
 *
 * Hover-only by design (desktop-first scope), but the trigger is also
 * focusable so keyboard and screen-reader users can reach the tooltip via
 * :focus-visible.
 */
export function InfoTip({
  label,
  body,
  className,
  id,
}: {
  label: ReactNode;
  body: ReactNode;
  className?: string;
  id?: string;
}) {
  return (
    <span className={`info-tip${className ? ` ${className}` : ''}`}>
      <span className="info-tip__target" tabIndex={0} aria-describedby={id}>
        {label}
      </span>
      <span className="info-tip__bubble" role="tooltip" id={id}>
        {body}
      </span>
    </span>
  );
}

export function ProvenanceBody({ provenance, notes }: { provenance: Provenance; notes?: string }) {
  return (
    <>
      <p className="pt">
        <span className="pt-label">{provenance.label}</span>
      </p>
      <p className="pt">{provenance.source}</p>
      <p className="pt">{provenance.method}</p>
      {provenance.weight > 0 ? (
        <p className="pt">Weight {(provenance.weight * 100).toFixed(0)}%</p>
      ) : null}
      {notes ? <p className="pt">{notes}</p> : null}
    </>
  );
}