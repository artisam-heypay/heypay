export default function AdminLoading() {
  return (
    <div className="flex flex-col gap-stack-lg" aria-busy="true" aria-label="Loading">
      <div className="h-9 w-48 animate-pulse rounded-lg bg-surface-container-high" />
      <div className="grid grid-cols-1 gap-stack-lg sm:grid-cols-3">
        <div className="tonal-card h-32 animate-pulse rounded-lg" />
        <div className="tonal-card h-32 animate-pulse rounded-lg" />
        <div className="tonal-card h-32 animate-pulse rounded-lg" />
      </div>
      <div className="tonal-card h-64 animate-pulse rounded-lg" />
    </div>
  );
}
