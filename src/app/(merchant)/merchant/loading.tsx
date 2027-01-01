export default function MerchantLoading() {
  return (
    <div className="flex flex-col gap-stack-lg" aria-busy="true" aria-label="Loading">
      <div className="h-9 w-48 animate-pulse rounded-lg bg-surface-container-high" />
      <div className="grid grid-cols-1 gap-stack-lg md:grid-cols-2">
        <div className="tonal-card h-40 animate-pulse rounded-xl" />
        <div className="tonal-card h-40 animate-pulse rounded-xl" />
      </div>
      <div className="tonal-card h-64 animate-pulse rounded-xl" />
    </div>
  );
}
