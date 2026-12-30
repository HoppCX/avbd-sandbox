// Colours that have to exist outside the stylesheet: plot series and lab variants, which are drawn on canvases and in 3D.
import type { ThemeName } from '../render/types.ts';

/**
 * One set for both themes, because a lab variant's bodies, sub-caption and curve must match whatever the theme.
 * The order matters: neighbours stay distinguishable under protanopia, deuteranopia and tritanopia, and every colour keeps at
 * least 3:1 contrast with both panel surfaces (tests/unit/ui-palette.test.ts). The first is meant for AVBD.
 */
export const SERIES_COLORS = ['#dd4a2b', '#3a7dc2', '#b08012', '#8c60b5', '#2b926d'] as const;

export interface PlotInks {
  /** The panel the plot sits on. The same values as --slip, --ink, --ink-2 and --rule in styles/tokens.css. */
  surface: string;
  ink: string;
  muted: string;
  rule: string;
}

export const PLOT_INKS: Readonly<Record<ThemeName, PlotInks>> = {
  day: { surface: '#fafbfc', ink: '#16181b', muted: '#555b63', rule: '#d8dce0' },
  night: { surface: '#14161a', ink: '#ecebe6', muted: '#a8a8a3', rule: '#2a2d33' },
};

const rgb = (hex: string): [number, number, number] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as [number, number, number];
/** --accent of styles/tokens.css, sRGB in 0..1: for the marks that the tools draw into the scene. */
export const ACCENTS: Readonly<Record<ThemeName, [number, number, number]>> = { day: rgb('#c4361a'), night: rgb('#ff6a3d') };
