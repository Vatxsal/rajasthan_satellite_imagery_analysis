import { create } from "zustand";
import type {
  AreaLevel,
  BBox,
  CompositeId,
  District,
  Ilr,
  Scene,
  Tehsil,
} from "@/lib/data";
import { dataAdapter } from "@/lib/data";
import { IN_FLIGHT, beginInFlight, abortInFlightAll } from "@/lib/inFlight";
import type { BasemapId } from "@/lib/map/constants";
import { rangeToDates } from "@/lib/prefs/range";
import { runHomeResetHooks } from "@/lib/homeReset";
import type { VhrScene } from "@/lib/vhr/types";
import {
  DOWNLOAD_FORMAT_LABELS,
  downloadScene,
  planDownload,
  type DownloadFormat,
  type DownloadPlan,
  type DownloadTarget,
} from "@/lib/downloads";
import { usePreferencesStore } from "@/store/usePreferencesStore";
import { DEFAULT_PANEL_WIDTHS, type PanelWidths } from "@/lib/layout/panelResize";

export interface AreaSelection {
  level: AreaLevel;
  id: string;
  name: string;
  /** Districts may be MultiPolygon (derived from dissolved tehsils). */
  geometry: GeoJSON.Polygon | GeoJSON.MultiPolygon;
  bbox: BBox;
}

export type SidebarTabId = "filters" | "layers" | "monitoring" | "distance" | "queries" | "fields" | "draw" | "status";

/** Which bottom sheet owns the phone viewport (exactly one at a time). */
export type SheetKey = "panel" | "results" | "compare" | "inspector";

export type AdminLayerId = "districts" | "tehsils" | "ilrs";

export type ToastTone = "info" | "success" | "error";

export interface ToastItem {
  id: number;
  tone: ToastTone;
  message: string;
  /** ms until auto-dismiss; null = stays until dismissed or updated. */
  duration: number | null;
  /** Optional inline action (e.g. Undo); clicking dismisses the toast first. */
  action?: { label: string; onClick: () => void };
}

/** Reduced-resolution download the user must confirm before it runs. */
export interface DownloadDialogState {
  scene: Scene;
  target: DownloadTarget;
  format: DownloadFormat;
  plan: DownloadPlan;
}

function toSelection(
  level: AreaLevel,
  area: {
    id: string;
    name: string;
    geometry: GeoJSON.Polygon | GeoJSON.MultiPolygon;
    bbox: BBox;
  },
): AreaSelection {
  return { level, id: area.id, name: area.name, geometry: area.geometry, bbox: area.bbox };
}

function isoDay(offsetDays: number): string {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return d.toISOString().slice(0, 10);
}

interface AppState {
  // layout ------------------------------------------------------------
  sidebarOpen: boolean;
  sidebarCollapsed: boolean;
  resultsOpen: boolean;
  /** Measured height of the docked results strip; map controls follow it. */
  stripHeightPx: number;
  setStripHeightPx: (value: number) => void;
  sidebarTab: SidebarTabId;
  toggleSidebar: () => void;
  setSidebarCollapsed: (value: boolean) => void;
  toggleResults: () => void;
  setResultsOpen: (value: boolean) => void;
  setSidebarTab: (tab: SidebarTabId) => void;
  leftPanelWidths: PanelWidths;
  setLeftPanelWidth: (tab: SidebarTabId, width: number) => void;
  hydratePanelWidths: () => void;
  /** Urban monitoring unlocks after a comparison, in always mode, or from a digest link. */
  monitoringUnlocked: boolean;
  setMonitoringUnlocked: (value: boolean) => void;
  monitoringEventId: string | null;
  setMonitoringEventId: (id: string | null) => void;
  monitoringNewEvents: number;
  setMonitoringNewEvents: (count: number) => void;
  monitoringMapVisible: { events: boolean; areas: boolean };
  setMonitoringMapLayer: (layer: "events" | "areas", visible: boolean) => void;
  monitoringColorMode: "class" | "status" | "confidence";
  setMonitoringColorMode: (mode: "class" | "status" | "confidence") => void;
  urbanSwipe: { eventId: string; areaId: string; areaGeometry: GeoJSON.Geometry; areaBbox: [number, number, number, number]; eventGeometry: GeoJSON.Geometry; dateA: string | null; dateB: string | null; composite: string } | null;
  setUrbanSwipe: (value: { eventId: string; areaId: string; areaGeometry: GeoJSON.Geometry; areaBbox: [number, number, number, number]; eventGeometry: GeoJSON.Geometry; dateA: string | null; dateB: string | null; composite: string } | null) => void;
  /**
   * Currently open bottom sheet + its measured pixel height. Written only by
   * the open sheet (closing clears only its own slot) so map chrome offsets
   * (`--sheet-h`, controls) always follow the one visible sheet.
   */
  sheet: { key: SheetKey | null; height: number };
  setSheetState: (key: SheetKey, height: number) => void;

  // area filters / selection -------------------------------------------
  districtId: string | null;
  tehsilId: string | null;
  ilrId: string | null;
  districtSel: AreaSelection | null;
  tehsilSel: AreaSelection | null;
  ilrSel: AreaSelection | null;
  setDistrict: (district: District | null) => void;
  setTehsil: (tehsil: Tehsil | null) => void;
  setIlr: (ilr: Ilr | null) => void;

  // search filters ------------------------------------------------------
  fromDate: string;
  toDate: string;
  maxCloudCover: number;
  composite: CompositeId;
  /** User edited a preference-backed filter this session (seed skips it). */
  filtersTouched: boolean;
  /** User picked a basemap this session (seed skips it). */
  basemapTouched: boolean;
  /** Viewport month of the available-dates calendar (null = anchor on scenes). */
  calendarMonth: { year: number; month: number } | null;
  setCalendarMonth: (value: { year: number; month: number } | null) => void;
  setFromDate: (value: string) => void;
  setToDate: (value: string) => void;
  setMaxCloudCover: (value: number) => void;
  setComposite: (value: CompositeId) => void;
  clearFilters: () => void;

  // map -----------------------------------------------------------------
  basemap: BasemapId;
  setBasemap: (value: BasemapId) => void;
  adminLayers: Record<AdminLayerId, boolean>;
  toggleAdminLayer: (layer: AdminLayerId) => void;
  imageryVisible: boolean;
  imageryOpacity: number;
  toggleImagery: () => void;
  setImageryOpacity: (value: number) => void;
  /** Layers tab: keep the active scene's tile footprint outline on the map. */
  sceneFootprintVisible: boolean;
  toggleSceneFootprint: () => void;
  /** Transient: scene card being hovered (shows that scene's footprint). */
  hoveredSceneId: string | null;
  setHoveredScene: (id: string | null) => void;
  measureActive: boolean;
  toggleMeasure: () => void;
  homeNonce: number;
  locateNonce: number;
  requestHome: () => void;
  requestLocate: () => void;
  /** Bumped by resetToHome so the phone filter sheet reopens at its collapsed snap. */
  panelSnapReset: number;
  /**
   * Full home reset: aborts in-flight requests, clears selection/results/
   * compare layers/dialogs (via registered cross-store hooks), reapplies the
   * user's preferred filter defaults, returns the map to the default
   * Rajasthan view, reopens the Filters panel and strips deep-link query/hash
   * parameters with `replaceUrl` (router.replace from the wordmark link,
   * history.replaceState otherwise — never a full reload). Session, theme and
   * basemap preference are kept. Idempotent when already home.
   */
  resetToHome: (opts?: { replaceUrl?: (url: string) => void }) => void;

  // results ---------------------------------------------------------------
  scenes: Scene[];
  searching: boolean;
  hasSearched: boolean;
  searchError: string | null;
  activeSceneId: string | null;
  runSearch: () => Promise<void>;
  setActiveScene: (id: string | null) => void;

  // live imagery overlay ---------------------------------------------------
  imageryLoading: boolean;
  imageryError: string | null;
  setImageryLoading: (value: boolean) => void;
  setImageryError: (message: string | null) => void;

  // high-resolution (NRSC Bhoonidhi) imagery -------------------------------
  /** Scenes overlapping the current bbox, as served by GET /api/vhr/scenes. */
  vhrScenes: VhrScene[];
  /** Selected scene id (tile source + attribution follow it). */
  vhrSceneId: string | null;
  vhrVisible: boolean;
  vhrOpacity: number;
  /** Swipe vs Sentinel-2 overlay active. */
  vhrSwipe: boolean;
  /** Sentinel-2 date shown on the left of the VHR swipe divider. */
  vhrSwipeDate: string | null;
  /** VHR swipe divider position, 0-100. */
  vhrDivider: number;
  setVhrScenes: (scenes: VhrScene[]) => void;
  setVhrScene: (id: string | null) => void;
  toggleVhr: () => void;
  setVhrOpacity: (value: number) => void;
  setVhrSwipe: (value: boolean) => void;
  setVhrSwipeDate: (value: string | null) => void;
  setVhrDivider: (value: number) => void;

  // toasts ------------------------------------------------------------------
  toasts: ToastItem[];
  pushToast: (toast: {
    tone: ToastTone;
    message: string;
    duration?: number | null;
    action?: { label: string; onClick: () => void };
  }) => number;
  updateToast: (
    id: number,
    patch: { tone?: ToastTone; message?: string; duration?: number | null },
  ) => void;
  dismissToast: (id: number) => void;

  // downloads ----------------------------------------------------------------
  /** Format currently being prepared/fetched (drives "Preparing…" states). */
  downloadBusy: DownloadFormat | null;
  /** Open reduced-resolution confirmation dialog, if any. */
  downloadDialog: DownloadDialogState | null;
  requestDownload: (scene: Scene, target: DownloadTarget, format: DownloadFormat) => void;
  confirmReducedDownload: () => void;
  cancelReducedDownload: () => void;
}

let toastSeq = 0;

export const useAppStore = create<AppState>((set, get) => {
  /** Shared download execution: progress toast → fetch → success/error toast. */
  const runDownload = async (args: DownloadDialogState) => {
    const { scene, target, format, plan } = args;
    set({ downloadBusy: format });
    const toastId = get().pushToast({
      tone: "info",
      message: `Preparing ${DOWNLOAD_FORMAT_LABELS[format]} download…`,
      duration: null,
    });
    const result = await downloadScene(scene, target, format, { size: plan.size });
    set({ downloadBusy: null });
    if (result.ok) {
      get().updateToast(toastId, {
        tone: "success",
        message: `Saved ${result.filename}`,
        duration: 5000,
      });
    } else {
      get().updateToast(toastId, { tone: "error", message: result.message, duration: null });
    }
  };

  // Preference-backed defaults applied at app start (and re-applied by
  // resetToHome / seedFromPreferences for fields the user hasn't touched).
  const initialPrefs = usePreferencesStore.getState().values;
  const initialRange = rangeToDates(initialPrefs.map.dateRange);

  return {
  sidebarOpen: false,
  sidebarCollapsed: false,
  resultsOpen: true,
  stripHeightPx: 148,
  setStripHeightPx: (value) => {
    if (get().stripHeightPx === value) return;
    set({ stripHeightPx: value });
  },
  sidebarTab: "filters",
  toggleSidebar: () => set((s) => ({ sidebarOpen: !s.sidebarOpen })),
  setSidebarCollapsed: (value) => set({ sidebarCollapsed: value }),
  toggleResults: () => set((s) => ({ resultsOpen: !s.resultsOpen })),
  setResultsOpen: (value) => set({ resultsOpen: value }),
  setSidebarTab: (tab) => set({ sidebarTab: tab, sidebarCollapsed: false, sidebarOpen: true }),
  leftPanelWidths: { ...DEFAULT_PANEL_WIDTHS },
  setLeftPanelWidth: (tab, width) => {
    const next = { ...get().leftPanelWidths, [tab]: Math.round(width) };
    set({ leftPanelWidths: next });
    usePreferencesStore.getState().setSection("layout", { panelWidths: next });
  },
  hydratePanelWidths: () => {
    const stored = usePreferencesStore.getState().values.layout.panelWidths;
    set((state) => {
      const merged = { ...state.leftPanelWidths };
      for (const key of Object.keys(merged) as SidebarTabId[]) {
        const value = stored[key];
        if (typeof value === "number" && value >= 320 && value <= 640) merged[key] = value;
      }
      return { leftPanelWidths: merged };
    });
  },
  monitoringUnlocked: false,
  setMonitoringUnlocked: (value) => set({ monitoringUnlocked: value }),
  monitoringEventId: null,
  setMonitoringEventId: (id) => set({ monitoringEventId: id }),
  monitoringNewEvents: 0,
  setMonitoringNewEvents: (count) => set({ monitoringNewEvents: count }),
  monitoringMapVisible: { events: true, areas: true },
  setMonitoringMapLayer: (layer, visible) =>
    set((s) => ({ monitoringMapVisible: { ...s.monitoringMapVisible, [layer]: visible } })),
  monitoringColorMode: "class",
  setMonitoringColorMode: (mode) => set({ monitoringColorMode: mode }),
  urbanSwipe: null,
  setUrbanSwipe: (value) => set({ urbanSwipe: value }),

  sheet: { key: null, height: 0 },
  setSheetState: (key, height) =>
    set((s) => {
      if (height > 0) return { sheet: { key, height } };
      // Closing: only clear the slot if this sheet still owns it.
      return s.sheet.key === key ? { sheet: { key: null, height: 0 } } : {};
    }),

  districtId: null,
  tehsilId: null,
  ilrId: null,
  districtSel: null,
  tehsilSel: null,
  ilrSel: null,
  setDistrict: (district) =>
    set({
      districtId: district?.id ?? null,
      tehsilId: null,
      ilrId: null,
      tehsilSel: null,
      ilrSel: null,
      districtSel: district ? toSelection("district", district) : null,
    }),
  setTehsil: (tehsil) =>
    set({
      tehsilId: tehsil?.id ?? null,
      ilrId: null,
      ilrSel: null,
      // Boundary-pending tehsils have no polygon and cannot be analysed.
      tehsilSel:
        tehsil && tehsil.geometry && tehsil.bbox
          ? toSelection("tehsil", { ...tehsil, geometry: tehsil.geometry, bbox: tehsil.bbox })
          : null,
    }),
  setIlr: (ilr) =>
    set({
      ilrId: ilr?.id ?? null,
      ilrSel: ilr ? toSelection("ilr", ilr) : null,
    }),

  fromDate: initialRange.from,
  toDate: initialRange.to,
  maxCloudCover: initialPrefs.map.maxCloudCover,
  composite: initialPrefs.map.composite,
  filtersTouched: false,
  basemapTouched: false,
  calendarMonth: null,
  setCalendarMonth: (value) => set({ calendarMonth: value }),
  setFromDate: (value) => set({ fromDate: value, filtersTouched: true }),
  setToDate: (value) => set({ toDate: value, filtersTouched: true }),
  setMaxCloudCover: (value) => set({ maxCloudCover: value, filtersTouched: true }),
  setComposite: (value) => set({ composite: value, filtersTouched: true }),
  clearFilters: () =>
    set({
      districtId: null,
      tehsilId: null,
      ilrId: null,
      districtSel: null,
      tehsilSel: null,
      ilrSel: null,
      fromDate: isoDay(-90),
      toDate: isoDay(0),
      maxCloudCover: 20,
      composite: "true-color",
      scenes: [],
      hasSearched: false,
      searchError: null,
      activeSceneId: null,
    }),

  basemap: initialPrefs.map.basemap,
  setBasemap: (value) => set({ basemap: value, basemapTouched: true }),
  adminLayers: { districts: true, tehsils: false, ilrs: false },
  toggleAdminLayer: (layer) =>
    set((s) => ({ adminLayers: { ...s.adminLayers, [layer]: !s.adminLayers[layer] } })),
  imageryVisible: false,
  /** Real (cdse) imagery defaults to fully opaque; mock placeholder is fine too. */
  imageryOpacity: 1,
  toggleImagery: () => set((s) => ({ imageryVisible: !s.imageryVisible })),
  setImageryOpacity: (value) => set({ imageryOpacity: value }),
  sceneFootprintVisible: false,
  toggleSceneFootprint: () =>
    set((s) => ({ sceneFootprintVisible: !s.sceneFootprintVisible })),
  hoveredSceneId: null,
  setHoveredScene: (id) => set({ hoveredSceneId: id }),
  measureActive: false,
  toggleMeasure: () => set((s) => ({ measureActive: !s.measureActive })),
  homeNonce: 0,
  locateNonce: 0,
  requestHome: () => set((s) => ({ homeNonce: s.homeNonce + 1 })),
  requestLocate: () => set((s) => ({ locateNonce: s.locateNonce + 1 })),
  panelSnapReset: 0,
  resetToHome: (opts) => {
    abortInFlightAll([IN_FLIGHT.search, IN_FLIGHT.summary, IN_FLIGHT.email]);
    runHomeResetHooks();
    const prefs = usePreferencesStore.getState().values;
    const range = rangeToDates(prefs.map.dateRange);
    set((s) => ({
      districtId: null,
      tehsilId: null,
      ilrId: null,
      districtSel: null,
      tehsilSel: null,
      ilrSel: null,
      scenes: [],
      activeSceneId: null,
      hoveredSceneId: null,
      hasSearched: false,
      searchError: null,
      searching: false,
      calendarMonth: null,
      resultsOpen: false,
      downloadDialog: null,
      fromDate: range.from,
      toDate: range.to,
      maxCloudCover: prefs.map.maxCloudCover,
      composite: prefs.map.composite,
      vhrVisible: false,
      vhrSwipe: false,
      vhrSceneId: null,
      vhrSwipeDate: null,
      vhrDivider: 50,
      sidebarTab: "filters",
      sidebarOpen: true,
      sidebarCollapsed: false,
      monitoringUnlocked: false,
      monitoringEventId: null,
      monitoringNewEvents: 0,
      panelSnapReset: s.panelSnapReset + 1,
    }));
    get().requestHome();
    const replace =
      opts?.replaceUrl ??
      ((url: string) => {
        if (typeof window !== "undefined") window.history.replaceState(null, "", url);
      });
    replace("/");
  },

  scenes: [],
  searching: false,
  hasSearched: false,
  searchError: null,
  activeSceneId: null,
  runSearch: async () => {
    const params = {
      districtId: get().districtId,
      tehsilId: get().tehsilId,
      ilrId: get().ilrId,
      fromDate: get().fromDate,
      toDate: get().toDate,
      maxCloudCover: get().maxCloudCover,
      composite: get().composite,
    };
    // Phone: the results sheet takes over from the filters sheet (one sheet
    // at a time); tablet/desktop keep their panel drawer/rail alongside.
    const phone = typeof window !== "undefined" && window.matchMedia("(max-width: 767px)").matches;
    set({
      searching: true,
      hasSearched: true,
      resultsOpen: true,
      activeSceneId: null,
      searchError: null,
      ...(phone ? { sidebarOpen: false } : {}),
    });
    const controller = beginInFlight(IN_FLIGHT.search);
    try {
      const scenes = await dataAdapter.searchScenes(params, { signal: controller.signal });
      // Superseded by a newer run or aborted by a home reset — the owner of
      // `searching` (the new run, or resetToHome) finishes the state.
      if (controller.signal.aborted) return;
      set({ scenes, searching: false, searchError: null });
    } catch (error) {
      if (controller.signal.aborted) return;
      const message =
        error instanceof Error && error.message
          ? error.message
          : "Search failed. Try again shortly.";
      set({ scenes: [], searching: false, searchError: message });
    }
  },
  setActiveScene: (id) => set({ activeSceneId: id }),

  imageryLoading: false,
  imageryError: null,
  setImageryLoading: (value) => set({ imageryLoading: value }),
  setImageryError: (message) => set({ imageryError: message }),

  vhrScenes: [],
  vhrSceneId: null,
  vhrVisible: false,
  vhrOpacity: 1,
  vhrSwipe: false,
  vhrSwipeDate: null,
  vhrDivider: 50,
  setVhrScenes: (scenes) =>
    set((s) => ({
      vhrScenes: scenes,
      // Keep the selection when it still exists; otherwise lead with the
      // newest scene (the route returns acquired_at.desc order).
      vhrSceneId:
        s.vhrSceneId && scenes.some((scene) => scene.id === s.vhrSceneId)
          ? s.vhrSceneId
          : scenes[0]?.id ?? null,
    })),
  setVhrScene: (id) => set({ vhrSceneId: id }),
  toggleVhr: () => set((s) => ({ vhrVisible: !s.vhrVisible })),
  setVhrOpacity: (value) => set({ vhrOpacity: value }),
  setVhrSwipe: (value) => set({ vhrSwipe: value }),
  setVhrSwipeDate: (value) => set({ vhrSwipeDate: value }),
  setVhrDivider: (value) => set({ vhrDivider: value }),

  toasts: [],
  pushToast: ({ tone, message, duration = 6000, action }) => {
    const id = ++toastSeq;
    set((s) => ({ toasts: [...s.toasts, { id, tone, message, duration, action }] }));
    return id;
  },
  updateToast: (id, patch) =>
    set((s) => ({
      toasts: s.toasts.map((toast) => (toast.id === id ? { ...toast, ...patch } : toast)),
    })),
  dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((toast) => toast.id !== id) })),

  downloadBusy: null,
  downloadDialog: null,
  requestDownload: (scene, target, format) => {
    if (get().downloadBusy || get().downloadDialog) return;
    const plan = planDownload(target);
    if (plan.reduced) {
      set({ downloadDialog: { scene, target, format, plan } });
      return;
    }
    void runDownload({ scene, target, format, plan });
  },
  confirmReducedDownload: () => {
    const dialog = get().downloadDialog;
    if (!dialog) return;
    set({ downloadDialog: null });
    void runDownload(dialog);
  },
  cancelReducedDownload: () => set({ downloadDialog: null }),
  };
});

/** Highest-priority active area selection (ILR > tehsil > district). */
export const selectActiveSelection = (s: AppState): AreaSelection | null =>
  s.ilrSel ?? s.tehsilSel ?? s.districtSel;

export const useActiveSelection = (): AreaSelection | null =>
  useAppStore(selectActiveSelection);

export const useActiveScene = (): Scene | null =>
  useAppStore((s) => s.scenes.find((scene) => scene.id === s.activeSceneId) ?? null);

/**
 * Re-apply preference-backed filter/basemap defaults for fields the user has
 * not overridden this session (called after the prefs subject changes on
 * login/logout so each account starts from its own saved defaults).
 */
export function seedFromPreferences(): void {
  const prefs = usePreferencesStore.getState().values;
  const range = rangeToDates(prefs.map.dateRange);
  useAppStore.setState((s) => ({
    ...(s.filtersTouched
      ? {}
      : {
          fromDate: range.from,
          toDate: range.to,
          maxCloudCover: prefs.map.maxCloudCover,
          composite: prefs.map.composite,
        }),
    ...(s.basemapTouched ? {} : { basemap: prefs.map.basemap }),
  }));
}
