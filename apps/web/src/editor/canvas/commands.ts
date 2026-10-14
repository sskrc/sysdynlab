import type { Box, Pt } from './geometry';

export interface CanvasCommands {
  fit(): void;
  zoomIn(): void;
  zoomOut(): void;
  zoomTo(zoom: number): void;
  /** diagram coordinates of the center of the visible area */
  viewCenter(): Pt;
  reveal(elementId: string): void;
  svg(): SVGSVGElement | null;
  contentBounds(): Box | null;
}

/** Imperative handle of the mounted diagram canvas (set by DiagramCanvas). */
export const canvasCommands: { current: CanvasCommands | null } = { current: null };
