import type { Duration } from '../types';

export function DurationSelect({ value, onChange }: { value: Duration; onChange: (d: Duration) => void }) {
  return (
    <select
      id="duration"
      value={value}
      onChange={(e) => onChange(Number(e.target.value) as Duration)}
    >
      <option value={5}>5 seconds (minimum viable)</option>
      <option value={15}>15 seconds (default)</option>
      <option value={30}>30 seconds (strongest)</option>
    </select>
  );
}
