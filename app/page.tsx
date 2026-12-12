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
import ToastStack from "@/components/ui/ToastStack";
import { useIsDesktop } from "@/lib/hooks/useMediaQuery";
import { useAppStore } from "@/store/useAppStore";

export default function Page() {
  const isDesktop = useIsDesktop();
  const monitoringEvent = useAppStore((s) => s.monitoringEventId);
  const sidebarTab = useAppStore((s) => s.sidebarTab);
  const showCompareDrawer = !(monitoringEvent && sidebarTab === "monitoring");

  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-bg text-text">
      <TopBar />
      <div className="flex min-h-0 flex-1">
        <Rail />
        <Panel />
        <main className="relative min-h-0 min-w-0 flex-1">
          <MapCanvas />
          <CompareMapController />
          <MonitoringMapController />
          <VhrSwipeOverlay />
          <FieldsMapController />
          <DrawMapController />
          {isDesktop && <SceneStrip />}
        </main>
        {/* Desktop: resizable right-hand results panel (map keeps the majority of the viewport). */}
        {isDesktop && showCompareDrawer && <CompareDrawer />}
      </div>
      {/* Phone: bottom sheet / tablet: right-edge drawer. */}
      {!isDesktop && showCompareDrawer && <CompareDrawer />}
      {/* Results outside the desktop docked strip: phone sheet / tablet drawer. */}
      <ResultsSurface />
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
    </div>
  );
}
