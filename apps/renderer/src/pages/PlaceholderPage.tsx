interface PlaceholderPageProps {
  title: string;
  phaseLabel: string;
  summary: string;
}

export function PlaceholderPage({ title, phaseLabel, summary }: PlaceholderPageProps) {
  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">{title}</h1>
          <p className="page-subtitle">{summary}</p>
        </div>
        <span className="badge badge-warn">{phaseLabel}</span>
      </div>

      <div className="card">
        <h2 className="card-title">Phase 0 Shell Placeholder</h2>
        <p className="page-subtitle">
          This area is reserved for {phaseLabel}. Phase 0 establishes only the desktop shell,
          sidecar process management, storage layers, and typed contracts.
        </p>
      </div>
    </div>
  );
}
