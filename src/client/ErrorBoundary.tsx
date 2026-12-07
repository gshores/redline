import { Component, type ReactNode } from "react";

// Anyone can write anything into the shared deck. If something still gets
// past the checks and breaks drawing the editor, say so and offer a reload
// rather than leave a blank page. App puts one inside itself too, so the
// connection outlives a crash in the editor: edits not yet sent stay, and
// leaving still warns about them.
export class ErrorBoundary extends Component<
  { children: ReactNode },
  { error: Error | null }
> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="crashed" role="alert">
        <h1>Something went wrong showing this deck.</h1>
        <p>Reloading usually fixes it.</p>
        <pre>{this.state.error.message}</pre>
        <button onClick={() => location.reload()}>Reload</button>
      </div>
    );
  }
}
