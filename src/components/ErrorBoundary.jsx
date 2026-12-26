import { Component } from 'react';
import { AlertTriangle } from 'lucide-react';
import { I18nContext } from '../i18n.jsx';
import { reportError } from '../lib/errorReporter.js';

/** Keeps a rendering failure in one panel from blanking the whole map. */
export default class ErrorBoundary extends Component {
  static contextType = I18nContext;
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    reportError(error, { componentStack: info?.componentStack ?? '' });
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="flex h-full items-center justify-center p-6">
        <div className="max-w-sm border-l-2 border-rose-500/60 pl-4 text-left">
          <AlertTriangle className="mb-2 text-rose-400" size={20} />
          <p className="text-sm text-foreground">{this.context.copy.error.panel}</p>
          <p className="mt-1 font-mono text-[11px] text-muted-foreground">{this.state.error.message}</p>
          <button
            type="button"
            onClick={() => this.setState({ error: null })}
            className="mt-3 rounded-md border border-border px-3 py-1.5 text-xs text-foreground transition hover:bg-muted/50"
          >
            {this.context.copy.error.retry}
          </button>
        </div>
      </div>
    );
  }
}
