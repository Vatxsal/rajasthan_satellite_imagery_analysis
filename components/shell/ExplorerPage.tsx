"use client";

import MapCanvas from "@/components/map/MapCanvas";
import Panel from "@/components/shell/Panel";
import Rail from "@/components/shell/Rail";
import TopBar from "@/components/shell/TopBar";
import BottomTabBar from "@/components/shell/BottomTabBar";
import SceneStrip from "@/components/scenes/SceneStrip";
import ResultsSurface from "@/components/scenes/ResultsSurface";
import CompareDrawer from "@/components/compare/CompareDrawer";
import CompareMapController from "@/components/compare/CompareMapController";
import VhrSwipeOverlay from "@/components/map/VhrSwipeOverlay";
import FieldsMapController from "@/components/fields/FieldsMapController";
import DrawMapController from "@/components/draw/DrawMapController";
import DownloadDialog from "@/components/scenes/DownloadDialog";
import SaveQueryDialog from "@/components/filters/SaveQueryDialog";
import ShareLinkLoader from "@/components/ShareLinkLoader";
import MonitoringUnlockSync from "@/components/MonitoringUnlockSync";
import MonitoringMapController from "@/components/monitoring/MonitoringMapController";
import UrbanProgressPanel from "@/components/urban/UrbanProgressPanel";
import UrbanEventSwipe from "@/components/urban/UrbanEventSwipe";
import ToastStack from "@/components/ui/ToastStack";
import { useIsDesktop } from "@/lib/hooks/useMediaQuery";
import { useAppStore } from "@/store/useAppStore";
import { useCompareStore } from "@/store/useCompareStore";

export default function ExplorerPage({ urban = false }: { urban?: boolean }) {
  const isDesktop = useIsDesktop();
  const monitoringEvent = useAppStore((s) => s.monitoringEventId);
  const sidebarTab = useAppStore((s) => s.sidebarTab);
  const showCompareDrawer = !(monitoringEvent && sidebarTab === "monitoring");
  const hasArea = useAppStore((s) => Boolean(s.districtSel || s.tehsilSel || s.ilrSel));
  const sceneCount = useAppStore((s) => s.scenes.length);
  const hasResult = useCompareStore((s) => Boolean(s.result));
  const urbanStep = hasResult ? 4 : sceneCount > 0 ? 3 : hasArea ? 2 : 1;

  return (
    <div data-mode={urban ? "urban" : "main"} className="flex h-dvh flex-col overflow-hidden bg-bg text-text">
      <TopBar />
      <div className="flex min-h-0 flex-1">
        <Rail />
        <Panel />
        <main className="relative min-h-0 min-w-0 flex-1">
          <MapCanvas />
          {urban && (
            <div className="pointer-events-none absolute left-1/2 top-3 z-20 -translate-x-1/2 rounded border border-border bg-surface/95 px-2 py-1 text-[10px] shadow-float">
              <ol className="flex items-center gap-2">
                {["Find a place", "Draw", "Results"].map((label, index) => (
                  <li key={label} className="flex items-center gap-1">
                    <span className={index + 1 <= urbanStep ? "font-semibold text-accent" : "text-muted"}>{index + 1}. {label}</span>
                    {index < 2 && <span className="text-border">›</span>}
                  </li>
                ))}
              </ol>
            </div>
          )}
          <CompareMapController />
          <MonitoringMapController />
          {urban && <UrbanEventSwipe />}
          {!urban && <VhrSwipeOverlay />}
          {!urban && <FieldsMapController />}
          <DrawMapController />
          {isDesktop && !urban && <SceneStrip />}
        </main>
        {/* Desktop: resizable right-hand results panel (map keeps the majority of the viewport). */}
        {!urban && isDesktop && showCompareDrawer && <CompareDrawer />}
      </div>
      {/* Phone: bottom sheet / tablet: right-edge drawer. */}
      {!urban && !isDesktop && showCompareDrawer && <CompareDrawer />}
      {/* Results outside the desktop docked strip: phone sheet / tablet drawer. */}
      {!urban && <ResultsSurface />}
      {/* Phone-only bottom navigation — last of the z-40 layer so it stays
          tappable through sheet backdrops (sheets themselves are z-50). */}
      <BottomTabBar />
      <ToastStack />
      <DownloadDialog />
      {/* Saved-query save/edit dialog (opened from Filters or the Saved tab). */}
      <SaveQueryDialog />
      {/* Renders null: reopens an emailed report from ?a=&l=&A=&B=… links. */}
      <ShareLinkLoader />
      <MonitoringUnlockSync />
      {urban && <UrbanProgressPanel />}
    </div>
  );
}
