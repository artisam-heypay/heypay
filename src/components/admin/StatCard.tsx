export function StatCard({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="tonal-card rounded-lg p-stack-lg">
      <span className="text-body-md font-medium text-on-surface-variant">{label}</span>
      <p className="mt-1 font-display text-headline-lg font-bold tabular-nums text-on-surface">
        {value}
      </p>
      {sub ? <p className="mt-1 font-mono text-mono-data text-on-surface-variant">{sub}</p> : null}
    </div>
  );
}
