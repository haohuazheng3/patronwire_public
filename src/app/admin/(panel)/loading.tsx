/** Admin only (never on a public route): panes shaped like a panel while its queries run. */
export default function AdminLoading() {
  return (
    <div className="space-y-4" aria-busy="true" aria-label="Loading">
      <div className="pane p-5">
        <div className="skeleton h-4 w-40" />
        <div className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {Array.from({ length: 6 }, (_, i) => (
            <div key={i} className="pane-2 p-4">
              <div className="skeleton h-3 w-24" />
              <div className="skeleton mt-3 h-5 w-32" />
              <div className="skeleton mt-2 h-3 w-full" />
            </div>
          ))}
        </div>
      </div>
      <div className="pane p-5">
        <div className="skeleton h-4 w-56" />
        <div className="mt-4 space-y-2">
          {Array.from({ length: 8 }, (_, i) => (
            <div key={i} className="skeleton h-7 w-full" />
          ))}
        </div>
      </div>
    </div>
  );
}
