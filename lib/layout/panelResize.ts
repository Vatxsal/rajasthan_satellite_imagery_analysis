import type { SidebarTabId } from "@/store/useAppStore";

export const LEFT_PANEL_MIN = 320;
export const LEFT_PANEL_DEFAULT = 400;
export const LEFT_PANEL_MAX = 640;
export const LEFT_PANEL_WIDE = 560;
export const RIGHT_PANEL_RESERVE = 360;

export type PanelWidths = Record<SidebarTabId, number>;

export const DEFAULT_PANEL_WIDTHS: PanelWidths = {
  filters: LEFT_PANEL_DEFAULT,
  layers: LEFT_PANEL_DEFAULT,
  monitoring: LEFT_PANEL_DEFAULT,
  fields: LEFT_PANEL_DEFAULT,
  distance: LEFT_PANEL_DEFAULT,
  draw: LEFT_PANEL_DEFAULT,
  queries: LEFT_PANEL_DEFAULT,
  status: LEFT_PANEL_DEFAULT,
};

export function clampLeftPanelWidth(
  value: number,
  opts: { viewport: number; tablet: boolean; rightDrawer: number; collapsed: boolean },
): number {
  if (!Number.isFinite(value)) return LEFT_PANEL_DEFAULT;
  const maxByViewport = opts.tablet
    ? opts.viewport * 0.6
    : Math.min(LEFT_PANEL_MAX, opts.viewport * 0.55);
  const reserve = opts.collapsed ? 0 : Math.min(360, opts.rightDrawer);
  const maxByMap = opts.viewport - reserve - 360;
  const max = Math.max(LEFT_PANEL_MIN, Math.min(maxByViewport, maxByMap));
  return Math.round(Math.max(LEFT_PANEL_MIN, Math.min(max, value)));
}
