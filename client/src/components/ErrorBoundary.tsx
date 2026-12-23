import { Component, type ErrorInfo, type ReactNode } from 'react'

interface ErrorBoundaryProps {
  children: ReactNode
}

interface ErrorBoundaryState {
  hasError: boolean
}

export default class ErrorBoundary extends Component<
  ErrorBoundaryProps,
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = { hasError: false }

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true }
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo): void {
    console.error('SplitRoom encountered an unexpected error.', error, errorInfo)
  }

  private reloadApp = (): void => {
    window.location.reload()
  }

  render(): ReactNode {
    if (this.state.hasError) {
      return (
        <main className="error-boundary">
          <section className="error-boundary-card" aria-labelledby="error-title">
            <p className="error-boundary-eyebrow">Something went wrong</p>
            <h1 id="error-title">SplitRoom could not load this view.</h1>
            <p>Your saved room data is unchanged. Reload the app to try again.</p>
            <button className="btn-primary" type="button" onClick={this.reloadApp}>
              Reload App
            </button>
          </section>
        </main>
      )
    }

    return this.props.children
  }
}
