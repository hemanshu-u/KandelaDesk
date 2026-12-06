import { Component, type ErrorInfo, type ReactNode } from 'react';

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  error: Error | null;
  componentStack: string;
  copied: boolean;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  override state: ErrorBoundaryState = {
    error: null,
    componentStack: '',
    copied: false,
  };

  static getDerivedStateFromError(error: Error): Partial<ErrorBoundaryState> {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[KandelaDesk][UI ErrorBoundary]', error, info);
    this.setState({ componentStack: info.componentStack ?? '' });
    if (typeof window !== 'undefined') {
      void window.kandelaDesktop?.reportRendererCrash?.({
        source: 'renderer-boundary',
        message: error.message || 'React ErrorBoundary caught unexpected error',
        stack: error.stack,
        componentStack: info.componentStack ?? undefined,
        url: window.location.href,
      });
    }
  }

  private handleCopyDetails = async (): Promise<void> => {
    const { error, componentStack } = this.state;
    if (!error) return;
    const details = [
      `KandelaDesk UI Error`,
      `Time (UTC): ${new Date().toISOString()}`,
      `Message: ${error.message}`,
      `Stack:\n${error.stack ?? 'N/A'}`,
      componentStack ? `Component Stack:\n${componentStack}` : '',
    ]
      .filter(Boolean)
      .join('\n\n');

    try {
      await navigator.clipboard.writeText(details);
      this.setState({ copied: true });
      setTimeout(() => this.setState({ copied: false }), 2500);
    } catch {
      this.setState({ copied: false });
    }
  };

  override render(): ReactNode {
    const { error, componentStack, copied } = this.state;
    if (!error) {
      return this.props.children;
    }

    return (
      <div className="center-screen">
        <div className="splash-card" role="alert">
          <h2 className="page-title">Something went wrong in the UI</h2>
          <p className="page-subtitle">
            KandelaDesk encountered an unexpected interface error. Your backend data is safe.
          </p>
          <pre className="error-details mono">
            {error.message}
            {componentStack ? `\n${componentStack}` : ''}
          </pre>
          <div className="actions-row" style={{ marginTop: 16 }}>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => void this.handleCopyDetails()}
            >
              {copied ? 'Copied error details' : 'Copy error details'}
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => window.location.reload()}
            >
              Reload Window
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => void window.kandelaDesktop?.openLogsFolder?.()}
            >
              Open Logs
            </button>
          </div>
        </div>
      </div>
    );
  }
}
