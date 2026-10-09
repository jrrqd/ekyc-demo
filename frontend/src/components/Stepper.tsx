const STEPS = [
  'Consent',
  'ID',
  'Details',
  'Face',
  'Confirm',
  'Review',
] as const;

export function Stepper({ current }: { current: number }) {
  return (
    <ol className="stepper" aria-label="Verification progress">
      {STEPS.map((label, i) => {
        const state = i < current ? 'done' : i === current ? 'current' : 'todo';
        return (
          <li key={label} className={`stepper-item ${state}`}>
            <span className="stepper-dot" aria-hidden="true">
              {i < current ? '✓' : i + 1}
            </span>
            <span className="stepper-label">{label}</span>
          </li>
        );
      })}
    </ol>
  );
}
