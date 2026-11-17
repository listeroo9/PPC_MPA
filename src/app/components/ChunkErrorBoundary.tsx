import { Component, type ErrorInfo, type ReactNode } from "react";

import { applyUpdate, isChunkLoadError, markUpdateRequired } from "../lib/serviceWorker";
import { InlineAlert } from "./ds/InlineAlert";
import { Button } from "./ui/button";

interface Props {
  children: ReactNode;
  /** Changing it (the route path) clears a previous failure so other pages keep working. */
  resetKey?: string;
}

/**
 * Catches ONLY lazy-chunk load failures (an old tab asking for a page file that a newer deployment removed). It shows an inline message with an
 * explicit Reload button and raises the update prompt. It never reloads by itself, so the shell, any open form on the surrounding page and the
 * session stay exactly as they were. Every other error is rethrown to the normal router error handling.
 */
export class ChunkErrorBoundary extends Component<Props, { error: unknown; resetKey?: string }> {
  state: { error: unknown; resetKey?: string } = { error: null, resetKey: this.props.resetKey };

  static getDerivedStateFromError(error: unknown) {
    return { error };
  }

  static getDerivedStateFromProps(props: Props, state: { error: unknown; resetKey?: string }) {
    return props.resetKey !== state.resetKey ? { error: null, resetKey: props.resetKey } : null;
  }

  componentDidCatch(error: unknown, _info: ErrorInfo) {
    if (isChunkLoadError(error)) markUpdateRequired("chunk");
  }

  render() {
    const { error } = this.state;
    if (error === null || error === undefined) return this.props.children;
    if (!isChunkLoadError(error)) throw error;
    return (
      <InlineAlert tone="warning" role="alert" data-testid="chunk-error">
        <p className="font-medium">This page could not be loaded because a newer version of the system is available.</p>
        <p className="text-fg-secondary">Reloading loads the latest version. Nothing reloads automatically; copy any unsaved work first.</p>
        <Button type="button" size="sm" onClick={() => applyUpdate()}>Reload</Button>
      </InlineAlert>
    );
  }
}
