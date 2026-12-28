export default function PayerLoading() {
  return (
    <div className="flex flex-col gap-stack-lg" aria-busy="true" aria-label="Loading">
      <div className="h-9 w-48 animate-pulse rounded-lg bg-surface-container-high" />
      <div className="grid grid-cols-1 gap-stack-lg lg:grid-cols-3">
        <div className="tonal-card h-48 animate-pulse rounded-xl" />
        <div className="tonal-card h-48 animate-pulse rounded-xl" />
        <div className="tonal-card h-48 animate-pulse rounded-xl" />
      </div>
      <div className="tonal-card h-56 animate-pulse rounded-xl" />
    </div>
  );
}
