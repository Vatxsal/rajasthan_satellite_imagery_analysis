"use client";

import dynamic from "next/dynamic";
import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { Activity, Bookmark, Layers, PanelLeftClose, PenTool, Radar, Ruler, SlidersHorizontal, Sprout, X } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import FiltersPanel from "@/components/filters/FiltersPanel";
import LayersPanel from "@/components/layers/LayersPanel";
import { useFormFactor } from "@/lib/hooks/useMediaQuery";
import { clampLeftPanelWidth, LEFT_PANEL_MIN, LEFT_PANEL_WIDE, LEFT_PANEL_DEFAULT } from "@/lib/layout/panelResize";
import PanelResizeHandle from "@/components/ui/PanelResizeHandle";
import { useCompareStore } from "@/store/useCompareStore";
import { useCan } from "@/store/useSession";
import { useAppStore, type SidebarTabId } from "@/store/useAppStore";
import { usePreferencesStore } from "@/store/usePreferencesStore";
import Button from "@/components/ui/Button";
import BottomSheet from "@/components/ui/BottomSheet";
import { cn } from "@/components/ui/cn";

// Heavier tabs load only when first opened (mobile perf budget).
const FieldsPanel = dynamic(() => import("@/components/fields/FieldsPanel"), {
  ssr: false,
  loading: () => <PanelLoading />,
});
const MeasurePanel = dynamic(() => import("@/components/filters/MeasurePanel"), {
  ssr: false,
  loading: () => <PanelLoading />,
});
const DrawPanel = dynamic(() => import("@/components/draw/DrawPanel"), {
  ssr: false,
  loading: () => <PanelLoading />,
});
const SavedQueriesPanel = dynamic(() => import("@/components/filters/SavedQueriesPanel"), {
  ssr: false,
  loading: () => <PanelLoading />,
});
const MonitoringPanel = dynamic(() => import("@/components/monitoring/MonitoringPanel"), {
  ssr: false,
  loading: () => <PanelLoading />,
});
const StatusPanel = dynamic(() => import("@/components/system/StatusPanel"), {
  ssr: false,
  loading: () => <PanelLoading />,
});

const TITLES: Record<SidebarTabId, string> = {
  filters: "Search & filters",
  layers: "Layers",
  monitoring: "Urban monitoring",
  distance: "Measure",
  draw: "Draw & analyze",
  queries: "Saved queries",
  fields: "Fields & crops",
  status: "System status",
};

const TAB_ITEMS: { id: SidebarTabId; label: string; Icon: LucideIcon; ssoOnly?: boolean }[] = [
  { id: "filters", label: "Filters", Icon: SlidersHorizontal },
  { id: "layers", label: "Layers", Icon: Layers },
  { id: "monitoring", label: "Monitoring", Icon: Radar, ssoOnly: true },
  { id: "fields", label: "Fields", Icon: Sprout },
  { id: "distance", label: "Measure", Icon: Ruler },
  { id: "draw", label: "Draw", Icon: PenTool },
  { id: "queries", label: "Saved", Icon: Bookmark },
  { id: "status", label: "Status", Icon: Activity, ssoOnly: true },
];

function PanelLoading() {
  return (
    <p role="status" className="p-4 text-xs text-muted">
      Loading…
    </p>
  );
}

function TabBody() {
  const tab = useAppStore((s) => s.sidebarTab);
  switch (tab) {
    case "layers":
      return <LayersPanel />;
    case "monitoring":
      return <MonitoringPanel />;
    case "fields":
      return <FieldsPanel />;
    case "distance":
      return <MeasurePanel />;
    case "draw":
      return <DrawPanel />;
    case "queries":
      return <SavedQueriesPanel />;
    case "status":
      return <StatusPanel />;
    default:
      return <FiltersPanel />;
  }
}

function isTypingTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  const tag = el.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable;
}

function PanelTabs() {
  const pathname = usePathname();
  const urban = Boolean(pathname?.startsWith("/urban"));
  const tab = useAppStore((s) => s.sidebarTab);
  const setSidebarTab = useAppStore((s) => s.setSidebarTab);
  const canStatus = useCan("system.status");
  const canMonitor = useCan("monitor.view");
  const items = TAB_ITEMS.filter((item) => {
    if (item.id === "monitoring") return urban && canMonitor;
    return !item.ssoOnly || canStatus;
  });
  return (
    <div
      role="tablist"
      aria-label="Panel sections"
      className="flex gap-1 border-b border-border px-2 pb-2 pt-1 max-lg:overflow-x-auto"
    >
      {items.map(({ id, label, Icon }) => {
        const active = tab === id;
        return (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => setSidebarTab(id)}
            className={cn(
              "flex min-h-11 min-w-0 flex-1 items-center justify-center gap-1.5 rounded border px-1 py-1.5 text-xs transition-colors duration-150",
              "max-lg:flex-none max-lg:shrink-0 max-lg:whitespace-nowrap",
              active
                ? "border-border bg-accent-soft font-medium text-accent"
                : "border-transparent text-muted hover:text-text",
            )}
          >
            <Icon size={14} strokeWidth={1.8} className="shrink-0" />
            <span className="truncate">{label}</span>
          </button>
        );
      })}
    </div>
  );
}

function PanelHeader({ onClose, closeLabel, extra }: { onClose: () => void; closeLabel: string; extra?: React.ReactNode }) {
  const tab = useAppStore((s) => s.sidebarTab);
  return (
    <header className="flex shrink-0 items-center justify-between gap-2 px-3 pb-1 pt-1">
      <h2 className="min-w-0 flex-1 truncate text-sm font-semibold text-text">{TITLES[tab]}</h2>
      {extra}
      <Button variant="ghost" size="icon" aria-label={closeLabel} onClick={onClose}>
        <X size={16} />
      </Button>
    </header>
  );
}

function usePanelWidth(factor: "desktop" | "tablet" | "phone") {
  const tab = useAppStore((s) => s.sidebarTab);
  const widths = useAppStore((s) => s.leftPanelWidths);
  const setWidth = useAppStore((s) => s.setLeftPanelWidth);
  const hydrate = useAppStore((s) => s.hydratePanelWidths);
  const drawerOpen = useCompareStore((s) => s.drawerOpen);
  const drawerWidth = useCompareStore((s) => s.panelWidth);
  const storedWidths = usePreferencesStore((s) => s.values.layout.panelWidths);
  const [viewport, setViewport] = useState(1280);

  useEffect(() => {
    hydrate();
    const onResize = () => setViewport(window.innerWidth);
    onResize();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [hydrate, storedWidths]);

  const right = drawerOpen ? drawerWidth : 0;
  const max = Math.max(
    LEFT_PANEL_MIN,
    Math.min(
      factor === "tablet" ? viewport * 0.6 : Math.min(640, viewport * 0.55),
      viewport - Math.min(360, right) - 360,
    ),
  );
  const width = clampLeftPanelWidth(widths[tab], {
    viewport,
    tablet: factor === "tablet",
    rightDrawer: right,
    collapsed: false,
  });

  useEffect(() => {
    if (factor !== "phone" && width !== widths[tab]) setWidth(tab, width);
  }, [factor, width, widths, tab, setWidth]);
  useEffect(() => {
    if (factor !== "phone") document.documentElement.style.setProperty("--left-panel-w", `${width}px`);
  }, [factor, width]);

  return { tab, width, max, setWidth, viewport };
}

function WideButton({ tab, width, max, setWidth }: { tab: SidebarTabId; width: number; max: number; setWidth: (tab: SidebarTabId, value: number) => void }) {
  const wide = width >= LEFT_PANEL_WIDE - 1;
  return (
    <Button
      variant="ghost"
      size="sm"
      className="h-6 px-1.5 text-[10px]"
      aria-pressed={wide}
      onClick={() => setWidth(tab, wide ? LEFT_PANEL_DEFAULT : Math.min(max, LEFT_PANEL_WIDE))}
      title={wide ? "Return to the previous panel width" : "Widen panel to 560 px"}
    >
      {wide ? "Normal" : "Wide"}
    </Button>
  );
}

export default function Panel() {
  const factor = useFormFactor();
  if (factor === "desktop") return <DesktopPanel />;
  if (factor === "tablet") return <TabletPanelDrawer />;
  return <PhonePanelSheet />;
}

function DesktopPanel() {
  const collapsed = useAppStore((s) => s.sidebarCollapsed);
  const setSidebarCollapsed = useAppStore((s) => s.setSidebarCollapsed);
  const tab = useAppStore((s) => s.sidebarTab);
  const panel = usePanelWidth("desktop");

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (isTypingTarget(event.target)) return;
      if (event.key === "[") {
        event.preventDefault();
        setSidebarCollapsed(!useAppStore.getState().sidebarCollapsed);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [setSidebarCollapsed]);

  return (
    <aside
      aria-hidden={collapsed}
      style={{ width: collapsed ? 0 : "var(--left-panel-w, 400px)" }}
      className={cn(
        "relative hidden h-full shrink-0 border-r border-border bg-surface transition-[width] duration-150 ease-out lg:block",
        collapsed ? "overflow-hidden border-r-0" : "",
      )}
    >
      <div className="flex h-full min-w-0 flex-col">
        <header className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-border px-3">
          <h2 className="min-w-0 flex-1 truncate text-sm font-semibold text-text">{TITLES[tab]}</h2>
          <div className="flex shrink-0 items-center gap-1.5">
            <WideButton tab={tab} width={panel.width} max={panel.max} setWidth={panel.setWidth} />
            <kbd className="mono-nums hidden rounded-sm border border-border bg-surface-2 px-1.5 py-0.5 text-[11px] text-muted xl:block">
              [
            </kbd>
            <Button variant="ghost" size="icon" aria-label="Collapse panel" onClick={() => setSidebarCollapsed(true)}>
              <PanelLeftClose size={16} />
            </Button>
          </div>
        </header>
        <div className="panel-scroll min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain">
          <TabBody />
        </div>
      </div>
      {!collapsed && (
        <PanelResizeHandle
          value={panel.width}
          min={LEFT_PANEL_MIN}
          max={panel.max}
          defaultValue={LEFT_PANEL_DEFAULT}
          edge="right"
          onCommit={(value) => panel.setWidth(tab, value)}
        />
      )}
    </aside>
  );
}

function TabletPanelDrawer() {
  const open = useAppStore((s) => s.sidebarOpen);
  const close = () => useAppStore.setState({ sidebarOpen: false });
  const tab = useAppStore((s) => s.sidebarTab);
  const panel = usePanelWidth("tablet");

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open]);

  return (
    <aside
      aria-hidden={!open}
      style={{ width: open ? "var(--left-panel-w, 400px)" : undefined }}
      className={cn(
        "fixed bottom-0 left-0 top-12 z-40 flex flex-col border-r border-border bg-surface shadow-float transition-[transform,visibility] duration-150 ease-out",
        open ? "translate-x-0" : "invisible -translate-x-full",
      )}
    >
      <PanelHeader
        onClose={close}
        closeLabel="Close panel"
        extra={<WideButton tab={tab} width={panel.width} max={panel.max} setWidth={panel.setWidth} />}
      />
      <PanelTabs />
      <div className="panel-scroll min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain">
        <TabBody />
      </div>
      {open && (
        <PanelResizeHandle
          value={panel.width}
          min={LEFT_PANEL_MIN}
          max={panel.max}
          defaultValue={LEFT_PANEL_DEFAULT}
          edge="right"
          onCommit={(value) => panel.setWidth(tab, value)}
        />
      )}
    </aside>
  );
}

/** Phone (<768px): snap-point bottom sheet owned by the bottom tab bar. */
function PhonePanelSheet() {
  const open = useAppStore((s) => s.sidebarOpen);
  const panelSnapReset = useAppStore((s) => s.panelSnapReset);
  const close = () => useAppStore.setState({ sidebarOpen: false });

  return (
    <BottomSheet
      open={open}
      onClose={close}
      sheetKey="panel"
      label="Panel"
      collapsedSnapNonce={panelSnapReset}
    >
      <PanelHeader onClose={close} closeLabel="Close panel" />
      <PanelTabs />
      <div className="panel-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <TabBody />
      </div>
    </BottomSheet>
  );
}
