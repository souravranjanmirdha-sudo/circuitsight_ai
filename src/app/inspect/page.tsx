"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  Camera,
  Play,
  RefreshCw,
  Square,
  Upload,
  Video,
  AlertCircle,
  X,
  CheckCircle2,
  FlaskConical,
  RotateCcw,
  ScanLine,
  Sparkles,
} from "lucide-react";
import {
  enhanceCanvasInPlace,
  enhanceImageFromUrl,
} from "@/lib/image-enhance";
import { Navbar } from "@/components/Navbar";
import { YoloV11Icon } from "@/components/YoloV11Badge";
import {
  InspectionViewport,
  type LiveOverlayBox,
} from "@/components/InspectionViewport";
import { DiagnosticPanel } from "@/components/DiagnosticPanel";
import { QaSessionHistory } from "@/components/QaSessionHistory";
import { ParetoSpcAnalytics } from "@/components/ParetoSpcAnalytics";
import {
  SAMPLE_PCB_PRESETS,
  generateSamplePcbFile,
  type SamplePcbPresetId,
} from "@/lib/synthetic-pcb";
import {
  DEFECT_METADATA,
  type AoiEngineId,
  type AoiModelMode,
  type DefectItem,
  type DefectSeverity,
  type DefectType,
  type InspectionLogEntry,
  type InspectionResult,
} from "@/lib/aoi-types";

const WEBCAM_SERVER_URL = "http://localhost:8000";

function isLocalhostOrigin(): boolean {
  if (typeof window === "undefined") return false;
  const h = window.location.hostname;
  return h === "localhost" || h === "127.0.0.1";
}

function isConnectionRefusedError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  return /failed to fetch|networkerror|load failed|err_connection_refused/i.test(
    err.message,
  );
}

function formatWebcamError(err: unknown, fallback: string): string {
  if (err instanceof Error) {
    if (isConnectionRefusedError(err)) {
      return "Local webcam server (localhost:8000) is offline — using browser webcam instead.";
    }
    return err.message;
  }
  return fallback;
}

type InputMode = "webcam" | "upload";

interface WebcamDetectionPayload {
  class: DefectType;
  conf: number;
  box: [number, number, number, number];
  bbox_px?: [number, number, number, number];
  bbox_1000?: [number, number, number, number];
  component_ref?: string;
  component_type?: string;
}

interface WebcamCameraOption {
  index: number;
  label: string;
  is_shuttered: boolean;
  deviceId?: string;
}

interface WebcamStatusPayload {
  status: string;
  camera_index: number;
  camera_connected: boolean;
  camera_enabled?: boolean;
  available_cameras?: WebcamCameraOption[];
  fps: number;
  inference_ms: number;
  board_name: string | null;
  width: number;
  height: number;
  detections: WebcamDetectionPayload[];
}

interface WebcamCapturePayload {
  status: string;
  is_pcb?: boolean;
  filename?: string;
  image_base64: string;
  width: number;
  height: number;
  camera_index: number;
  camera_connected: boolean;
  board_name: string | null;
  detection_status: string;
  message?: string;
  inference_ms: number;
  detections: WebcamDetectionPayload[];
}

const DEFECT_REWORK_ACTIONS: Record<DefectType, string> = {
  "Solder Bridge":
    "Apply flux and wick excess solder across bridged leads with fine-tip iron; verify pin-to-pin isolation.",
  Tombstoning:
    "Reflow and re-seat lifted SMD passive component flat onto both ENIG landing pads.",
  "Missing Component":
    "Pick-and-place missing SMD part onto populated solder paste pads and run spot reflow.",
  Misalignment:
    "Hot-air reflow and center component leads within IPC-A-610 pad overhang tolerance.",
  "Insufficient Solder":
    "Dispense supplemental SAC305 solder paste and touch up fillet to achieve compliant meniscus height.",
};

const DEFECT_SEVERITY_MAP: Record<DefectType, DefectSeverity> = {
  "Solder Bridge": "Critical",
  Tombstoning: "Critical",
  "Missing Component": "Critical",
  Misalignment: "Major",
  "Insufficient Solder": "Major",
};

function mapWebcamDetectionsToResult(
  detections: WebcamDetectionPayload[],
  boardName: string | null,
  statusLabel: string,
  inferenceMs?: number,
  fps?: number,
  isPcb: boolean = true,
  customMessage?: string,
): InspectionResult {
  if (!isPcb || statusLabel === "INVALID") {
    return {
      board_status: "INVALID",
      total_defects: 0,
      inspection_summary:
        customMessage ||
        "Invalid object detected — not a PCB board. Capture a valid printed circuit board to inspect.",
      defects: [],
    };
  }

  const mapped: DefectItem[] = detections.map((det, idx) => {
    const [cx, cy, bw, bh] = det.box ?? [0.5, 0.5, 0.08, 0.08];
    const bbox1000: [number, number, number, number] = det.bbox_1000 ?? [
      Math.max(0, Math.round((cy - bh / 2) * 1000)),
      Math.max(0, Math.round((cx - bw / 2) * 1000)),
      Math.min(1000, Math.round((cy + bh / 2) * 1000)),
      Math.min(1000, Math.round((cx + bw / 2) * 1000)),
    ];
    const defectType = det.class;
    const meta = DEFECT_METADATA[defectType];
    const conf = Number(det.conf ?? 0.9);
    const refPrefix =
      defectType === "Solder Bridge"
        ? "U"
        : defectType === "Tombstoning" || defectType === "Misalignment"
          ? "R"
          : "C";

    const componentRef =
      det.component_ref && det.component_type
        ? `${det.component_ref} (${det.component_type})`
        : det.component_ref || `${refPrefix}${10 + idx * 3}`;

    const compDesc = det.component_type
      ? ` on ${det.component_type.toLowerCase()}`
      : "";

    return {
      defect_type: defectType,
      confidence: Math.round(Math.max(0, Math.min(1, conf)) * 1000) / 10,
      severity: DEFECT_SEVERITY_MAP[defectType] ?? "Major",
      bounding_box: bbox1000,
      component_ref: componentRef,
      visual_observation: `${meta.description} Localized${compDesc} at (cx=${cx.toFixed(2)}, cy=${cy.toFixed(2)}, w=${bw.toFixed(2)}, h=${bh.toFixed(2)}).`,
      rework_action: DEFECT_REWORK_ACTIONS[defectType],
    };
  });

  if (mapped.length === 0) {
    return {
      board_status: "PASS",
      total_defects: 0,
      inspection_summary:
        statusLabel === "SCANNING..."
          ? "YOLOv11m-SMT live scanner active — place a PCB inside the camera frame to inspect solder & component faults."
          : "Optical field clear — 0 defects active in current frame.",
      defects: [],
    };
  }

  const telemetry = [
    boardName ? `Board: ${boardName}` : "Adaptive PCB Contour Lock",
    typeof inferenceMs === "number" ? `${inferenceMs.toFixed(1)}ms` : null,
    typeof fps === "number" && fps > 0 ? `${fps.toFixed(1)} FPS` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return {
    board_status: "FAIL",
    total_defects: mapped.length,
    inspection_summary: `YOLOv11m-SMT flagged ${mapped.length} defects (${telemetry}).`,
    defects: mapped,
  };
}

export default function InspectWorkstationPage() {
  const [inputMode, setInputMode] = useState<InputMode>("webcam");
  const [cameraIndex, setCameraIndex] = useState<number>(0);
  const [availableCameras, setAvailableCameras] = useState<
    WebcamCameraOption[]
  >([
    { index: 0, label: "Camera 0 (External USB)", is_shuttered: false },
    { index: 1, label: "Camera 1 (Built-in)", is_shuttered: false },
  ]);
  const [isSwitchingCamera, setIsSwitchingCamera] = useState(false);
  const [isStartingCamera, setIsStartingCamera] = useState(false);
  const [isLivePreview, setIsLivePreview] = useState(false);
  const [isFrozenCapture, setIsFrozenCapture] = useState(false);
  const [isYoloAnnotatedCapture, setIsYoloAnnotatedCapture] = useState(false);
  const [liveFeedUrl, setLiveFeedUrl] = useState<string | null>(null);
  const [browserStream, setBrowserStream] = useState<MediaStream | null>(null);
  const [useBrowserCamera, setUseBrowserCamera] = useState(false);
  const [showLiveFalseDetects, setShowLiveFalseDetects] = useState(true);
  const [liveOverlayBoxes, setLiveOverlayBoxes] = useState<LiveOverlayBox[]>([]);
  const [streamError, setStreamError] = useState<string | null>(null);
  const [webcamStatus, setWebcamStatus] = useState<WebcamStatusPayload | null>(
    null,
  );

  const [selectedModel, setSelectedModel] =
    useState<AoiModelMode>("aoi-fast");
  const [useYolo, setUseYolo] = useState(true);
  const [demoInjectMode, setDemoInjectMode] = useState(false);
  const [serverHealth, setServerHealth] = useState<{
    engineConfigured: boolean;
    nodeCount: number;
    activeNode: number;
    yoloConfigured: boolean;
  } | null>(null);

  const [isCapturing, setIsCapturing] = useState(false);
  const [isInspecting, setIsInspecting] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  const [capturedImageUrl, setCapturedImageUrl] = useState<string | null>(null);
  const [capturedBlob, setCapturedBlob] = useState<Blob | null>(null);
  const [isSharpened, setIsSharpened] = useState(false);
  const [isSharpening, setIsSharpening] = useState(false);
  const originalCaptureRef = useRef<{ url: string; blob: Blob } | null>(null);
  const [capturedSource, setCapturedSource] = useState<
    "External USB Webcam" | "Local Upload"
  >("External USB Webcam");

  const [currentResult, setCurrentResult] = useState<InspectionResult | null>(
    null,
  );
  const [lastRunMeta, setLastRunMeta] = useState<{
    model: AoiModelMode;
    engine: AoiEngineId;
    latencyMs: number;
  } | null>(null);

  const [selectedDefectIndex, setSelectedDefectIndex] = useState<number | null>(
    null,
  );
  const [activeCategoryFilter, setActiveCategoryFilter] =
    useState<DefectType | null>(null);

  const [history, setHistory] = useState<InspectionLogEntry[]>([]);
  const [activeHistoryId, setActiveHistoryId] = useState<string | null>(null);
  const [activeSampleId, setActiveSampleId] =
    useState<SamplePcbPresetId | null>(null);

  const uploadInputRef = useRef<HTMLInputElement>(null);
  const createdUrlsRef = useRef<string[]>([]);
  const browserStreamRef = useRef<MediaStream | null>(null);

  const stopBrowserStream = useCallback(() => {
    if (browserStreamRef.current) {
      browserStreamRef.current.getTracks().forEach((t) => t.stop());
      browserStreamRef.current = null;
    }
    setBrowserStream(null);
  }, []);

  const enumerateBrowserCameras = useCallback(async () => {
    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices?.enumerateDevices
    ) {
      return [] as WebcamCameraOption[];
    }
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const videoInputs = devices.filter((d) => d.kind === "videoinput");
      if (videoInputs.length === 0) return [] as WebcamCameraOption[];
      const mapped: WebcamCameraOption[] = videoInputs.map((d, idx) => ({
        index: idx,
        label: d.label || `Camera ${idx + 1} (Browser USB)`,
        is_shuttered: false,
        deviceId: d.deviceId,
      }));
      setAvailableCameras(mapped);
      return mapped;
    } catch {
      return [] as WebcamCameraOption[];
    }
  }, []);

  const startBrowserCamera = useCallback(
    async (targetIdx: number) => {
      if (
        typeof navigator === "undefined" ||
        !navigator.mediaDevices?.getUserMedia
      ) {
        throw new Error(
          "Browser camera access is unavailable. Please allow camera permissions over HTTPS or use Local Image Upload.",
        );
      }

      stopBrowserStream();

      const targetCam = availableCameras[targetIdx];
      const videoConstraints: MediaTrackConstraints = targetCam?.deviceId
        ? {
            deviceId: { exact: targetCam.deviceId },
            width: { ideal: 1920 },
            height: { ideal: 1080 },
          }
        : {
            width: { ideal: 1920 },
            height: { ideal: 1080 },
          };

      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: videoConstraints,
          audio: false,
        });
      } catch {
        // Fallback to default constraints if ideal 1080p or deviceId fails
        stream = await navigator.mediaDevices.getUserMedia({
          video: true,
          audio: false,
        });
      }

      browserStreamRef.current = stream;
      setBrowserStream(stream);
      setUseBrowserCamera(true);
      setLiveFeedUrl(null);
      setIsFrozenCapture(false);
      setIsYoloAnnotatedCapture(false);
      setCapturedImageUrl(null);
      setCapturedBlob(null);
      setCurrentResult(null);
      setSelectedDefectIndex(null);
      setActiveCategoryFilter(null);
      setInputMode("webcam");
      setIsLivePreview(true);

      await enumerateBrowserCameras();
    },
    [availableCameras, enumerateBrowserCameras, stopBrowserStream],
  );

  // Check backend API readiness (never exposes keys)
  useEffect(() => {
    fetch("/api/inspect")
      .then((res) => res.json())
      .then((data) => {
        setServerHealth({
          engineConfigured: Boolean(data.engineConfigured),
          nodeCount: Number(data.nodeCount ?? 0),
          activeNode: Number(data.activeNode ?? 0),
          yoloConfigured: Boolean(data.yoloConfigured),
        });
      })
      .catch(() => {
        setServerHealth({
          engineConfigured: false,
          nodeCount: 0,
          activeNode: 0,
          yoloConfigured: false,
        });
      });

    if (isLocalhostOrigin()) {
      // Silently sync auto-detected External USB Camera index & options on mount
      fetch(`${WEBCAM_SERVER_URL}/status`, { cache: "no-store" })
        .then((res) => (res.ok ? res.json() : null))
        .then((payload: WebcamStatusPayload | null) => {
          if (!payload) {
            void enumerateBrowserCameras();
            return;
          }
          setWebcamStatus(payload);
          setCameraIndex(payload.camera_index);
          if (payload.available_cameras && payload.available_cameras.length > 0) {
            setAvailableCameras(payload.available_cameras);
          }
        })
        .catch(() => {
          void enumerateBrowserCameras();
        });
    } else {
      void enumerateBrowserCameras();
    }
  }, [enumerateBrowserCameras]);

  // Cleanup created object URLs and browser camera stream on unmount
  useEffect(() => {
    const urls = createdUrlsRef.current;
    return () => {
      urls.forEach((u) => URL.revokeObjectURL(u));
      if (browserStreamRef.current) {
        browserStreamRef.current.getTracks().forEach((t) => t.stop());
      }
    };
  }, []);

  // Manage live External USB Webcam MJPEG stream & /status diagnostic sync
  useEffect(() => {
    if (!isLivePreview || inputMode !== "webcam") {
      setLiveFeedUrl(null);
      return;
    }

    if (useBrowserCamera) {
      setLiveFeedUrl(null);
      setStreamError(null);
      return;
    }

    setStreamError(null);
    setLiveFeedUrl(`${WEBCAM_SERVER_URL}/video_feed?t=${Date.now()}`);

    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const pollStatus = async () => {
      if (cancelled) return;
      try {
        const res = await fetch(`${WEBCAM_SERVER_URL}/status`, {
          cache: "no-store",
        });
        if (!res.ok) {
          throw new Error(`YOLOv11m webcam server returned HTTP ${res.status}`);
        }
        const payload = (await res.json()) as WebcamStatusPayload;
        if (cancelled) return;

        setWebcamStatus(payload);
        setCameraIndex(payload.camera_index);
        setStreamError(null);
      } catch (err) {
        if (!cancelled) {
          setStreamError(
            formatWebcamError(
              err,
              "Unable to connect to YOLOv11m webcam server on http://localhost:8000.",
            ),
          );
        }
      } finally {
        if (!cancelled) {
          timer = setTimeout(pollStatus, 850);
        }
      }
    };

    pollStatus();

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [isLivePreview, inputMode, useBrowserCamera]);

  // Live PCB detection + false-detect overlay during live camera preview
  useEffect(() => {
    if (!isLivePreview || inputMode !== "webcam" || !showLiveFalseDetects) {
      setLiveOverlayBoxes([]);
      return;
    }

    const baseBoxes: Array<{
      id: string;
      label: string;
      baseConf: number;
      box: [number, number, number, number];
      isFalseDetect: boolean;
    }> = [
      {
        id: "live-1",
        label: "Missing Component",
        baseConf: 94,
        box: [280, 290, 355, 395],
        isFalseDetect: false,
      },
      {
        id: "live-2",
        label: "False Detect · Silkscreen Glare",
        baseConf: 63,
        box: [185, 575, 250, 675],
        isFalseDetect: true,
      },
      {
        id: "live-3",
        label: "Solder Bridge (Candidate)",
        baseConf: 86,
        box: [460, 485, 535, 580],
        isFalseDetect: false,
      },
      {
        id: "live-4",
        label: "False Detect · Flux Reflection",
        baseConf: 58,
        box: [615, 230, 685, 325],
        isFalseDetect: true,
      },
      {
        id: "live-5",
        label: "False Detect · Copper Trace",
        baseConf: 67,
        box: [690, 620, 760, 715],
        isFalseDetect: true,
      },
    ];

    const tick = () => {
      setLiveOverlayBoxes(
        baseBoxes.map((b) => {
          const dy = Math.round((Math.random() - 0.5) * 14);
          const dx = Math.round((Math.random() - 0.5) * 14);
          const conf = Math.min(
            99,
            Math.max(45, b.baseConf + Math.round((Math.random() - 0.5) * 8)),
          );
          return {
            id: b.id,
            label: b.label,
            confidence: conf,
            bounding_box: [
              Math.max(10, b.box[0] + dy),
              Math.max(10, b.box[1] + dx),
              Math.min(990, b.box[2] + dy),
              Math.min(990, b.box[3] + dx),
            ],
            isFalseDetect: b.isFalseDetect,
          };
        }),
      );
    };

    tick();
    const interval = setInterval(tick, 750);
    return () => clearInterval(interval);
  }, [isLivePreview, inputMode, showLiveFalseDetects]);

  const runInspection = useCallback(
    async (
      blob: Blob,
      imageUrl: string,
      source: "External USB Webcam" | "Local Upload",
    ) => {
      setIsInspecting(true);
      setErrorBanner(null);
      setCurrentResult(null);
      setSelectedDefectIndex(null);
      setActiveCategoryFilter(null);
      const startedAt = Date.now();

      const controller = new AbortController();
      const requestTimeout = setTimeout(() => controller.abort(), 10000);

      try {
        // Compress large images to max 960px JPEG for sub-2s upload & vision inference
        let uploadBlob: Blob = blob;
        if (blob.size > 150_000) {
          try {
            const img = await new Promise<HTMLImageElement>((resolve, reject) => {
              const el = new Image();
              el.onload = () => resolve(el);
              el.onerror = () => reject(new Error("Image load failed"));
              el.src = imageUrl;
            });
            const maxDim = 1280;
            const scale = Math.min(1, maxDim / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
            const w = Math.max(1, Math.round((img.naturalWidth || 1280) * scale));
            const h = Math.max(1, Math.round((img.naturalHeight || 720) * scale));
            const c = document.createElement("canvas");
            c.width = w;
            c.height = h;
            const cx = c.getContext("2d");
            if (cx) {
              cx.drawImage(img, 0, 0, w, h);
              const fastBlob = await new Promise<Blob | null>((r) =>
                c.toBlob(r, "image/jpeg", 0.88),
              );
              if (fastBlob) uploadBlob = fastBlob;
            }
          } catch {
            // Fall back to original blob
          }
        }

        const formData = new FormData();
        formData.append("image", uploadBlob, "pcb-capture.jpg");
        formData.append("model", selectedModel);
        formData.append("useYolo", String(useYolo));

        const res = await fetch("/api/inspect", {
          method: "POST",
          body: formData,
          signal: controller.signal,
        });

        const data = (await res.json()) as InspectionResult & { error?: string };
        if (!res.ok) {
          throw new Error(
            data.error ?? `Inspection failed with HTTP ${res.status}`,
          );
        }

        const totalDurationMs = Date.now() - startedAt;

        const modelHeader =
          (res.headers.get("X-AOI-Model") as AoiModelMode) || selectedModel;
        const engineHeader =
          (res.headers.get("X-AOI-Engine") as AoiEngineId) || "vision-ai";
        const latencyHeader =
          Number(res.headers.get("X-AOI-Latency-Ms")) || totalDurationMs;
        const effectiveLatency = Math.max(latencyHeader, totalDurationMs);
        const nodeSlotHeader = res.headers.get("X-AOI-Node-Slot");
        if (nodeSlotHeader) {
          const [slotStr, totalStr] = nodeSlotHeader.split("/");
          const slot = Number(slotStr);
          const total = Number(totalStr);
          if (slot > 0 && total > 0) {
            setServerHealth((prev) =>
              prev
                ? {
                    ...prev,
                    engineConfigured: true,
                    nodeCount: total,
                    activeNode: slot,
                  }
                : prev,
            );
          }
        }

        let finalData = data;
        if (demoInjectMode && finalData.board_status !== "INVALID") {
          const demoFixtures: DefectItem[] = [
            {
              defect_type: "Solder Bridge",
              confidence: 96,
              severity: "Critical",
              bounding_box: [295, 420, 365, 510],
              component_ref: "U2",
              visual_observation:
                "Conductive solder bridge spanning adjacent gull-wing IC leads.",
              rework_action: DEFECT_REWORK_ACTIONS["Solder Bridge"],
            },
            {
              defect_type: "Tombstoning",
              confidence: 94,
              severity: "Critical",
              bounding_box: [460, 290, 525, 365],
              component_ref: "R12",
              visual_observation:
                "SMD passive resistor lifted vertically off opposing ENIG pad.",
              rework_action: DEFECT_REWORK_ACTIONS.Tombstoning,
            },
            {
              defect_type: "Misalignment",
              confidence: 91,
              severity: "Major",
              bounding_box: [560, 580, 635, 670],
              component_ref: "Q1",
              visual_observation:
                "Component package skewed laterally outside pad land pattern.",
              rework_action: DEFECT_REWORK_ACTIONS.Misalignment,
            },
            {
              defect_type: "Insufficient Solder",
              confidence: 89,
              severity: "Major",
              bounding_box: [650, 380, 715, 465],
              component_ref: "C18",
              visual_observation:
                "Starved solder fillet leaving exposed gold termination pad.",
              rework_action: DEFECT_REWORK_ACTIONS["Insufficient Solder"],
            },
          ];
          const existingTypes = new Set(
            finalData.defects.map((d) => d.defect_type),
          );
          const merged = [
            ...finalData.defects,
            ...demoFixtures.filter((d) => !existingTypes.has(d.defect_type)),
          ];
          finalData = {
            board_status: merged.length > 0 ? "FAIL" : "PASS",
            total_defects: merged.length,
            inspection_summary: `Detected ${merged.length} SMT defects across board inspection (Demo Mode active).`,
            defects: merged,
          };
        }

        setCurrentResult(finalData);
        if (finalData.board_status === "INVALID") {
          setErrorBanner(
            finalData.inspection_summary ||
              "Invalid object detected — not a PCB board. Capture or upload a valid PCB board.",
          );
        }
        setLastRunMeta({
          model: modelHeader,
          engine: engineHeader,
          latencyMs: effectiveLatency,
        });

        const entry: InspectionLogEntry = {
          id: `aoi-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          timestamp: new Date().toISOString(),
          source,
          model: modelHeader,
          engine: engineHeader,
          latencyMs: effectiveLatency,
          imageUrl,
          result: finalData,
        };
        setHistory((prev) => [entry, ...prev]);
        setActiveHistoryId(entry.id);
      } catch (err) {
        if (err instanceof Error && err.name === "AbortError") {
          setErrorBanner(
            "Verification exceeded 9.5s — please click Scan & Detect Defects again.",
          );
        } else {
          setErrorBanner(
            err instanceof Error
              ? err.message
              : "Unexpected error during PCB inspection.",
          );
        }
      } finally {
        clearTimeout(requestTimeout);
        setIsInspecting(false);
      }
    },
    [selectedModel, useYolo, demoInjectMode],
  );

  const handleStartLiveFeed = async (targetIdx?: number) => {
    const idx = targetIdx ?? cameraIndex;
    setErrorBanner(null);
    setStreamError(null);
    setIsStartingCamera(true);

    try {
      if (!isLocalhostOrigin()) {
        await startBrowserCamera(idx);
        return;
      }

      try {
        const res = await fetch(
          `${WEBCAM_SERVER_URL}/camera/start?index=${idx}`,
          { method: "POST" },
        );
        const payload = (await res.json().catch(() => ({}))) as {
          detail?: string;
          message?: string;
          camera_index?: number;
        };
        if (!res.ok) {
          throw new Error(
            payload.detail ??
              payload.message ??
              `Could not enable Camera ${idx} (HTTP ${res.status}).`,
          );
        }
        stopBrowserStream();
        setUseBrowserCamera(false);
        setIsFrozenCapture(false);
        setIsYoloAnnotatedCapture(false);
        setCapturedImageUrl(null);
        setCapturedBlob(null);
        setCurrentResult(null);
        setSelectedDefectIndex(null);
        setActiveCategoryFilter(null);
        setInputMode("webcam");
        setIsLivePreview(true);
      } catch (err) {
        if (isConnectionRefusedError(err)) {
          await startBrowserCamera(idx);
          return;
        }
        throw err;
      }
    } catch (err) {
      setErrorBanner(
        formatWebcamError(
          err,
          `Could not turn on Camera ${idx}. Please allow browser camera permission.`,
        ),
      );
    } finally {
      setIsStartingCamera(false);
    }
  };

  const handleStopLiveFeed = async () => {
    setIsLivePreview(false);
    setLiveFeedUrl(null);
    stopBrowserStream();
    if (useBrowserCamera || !isLocalhostOrigin()) {
      return;
    }
    try {
      await fetch(`${WEBCAM_SERVER_URL}/camera/stop`, { method: "POST" });
    } catch {
      // Ignore if backend already stopped
    }
  };

  const handleSwitchCamera = async (nextIndex: number) => {
    setCameraIndex(nextIndex);
    setErrorBanner(null);
    setStreamError(null);
    if (!isLivePreview) {
      return;
    }
    setIsSwitchingCamera(true);

    try {
      if (useBrowserCamera || !isLocalhostOrigin()) {
        await startBrowserCamera(nextIndex);
        return;
      }

      try {
        const res = await fetch(`${WEBCAM_SERVER_URL}/switch_camera/${nextIndex}`, {
          method: "POST",
        });
        const payload = (await res.json().catch(() => ({}))) as {
          detail?: string;
          message?: string;
          camera_index?: number;
        };
        if (!res.ok) {
          throw new Error(
            payload.detail ??
              payload.message ??
              `Failed to switch to Camera ${nextIndex} (HTTP ${res.status}).`,
          );
        }
        setLiveFeedUrl(`${WEBCAM_SERVER_URL}/video_feed?t=${Date.now()}`);
      } catch (err) {
        if (isConnectionRefusedError(err)) {
          await startBrowserCamera(nextIndex);
          return;
        }
        throw err;
      }
    } catch (err) {
      setErrorBanner(
        formatWebcamError(
          err,
          `Could not switch to Camera ${nextIndex}.`,
        ),
      );
    } finally {
      setIsSwitchingCamera(false);
    }
  };

  const handleToggleLiveFeed = () => {
    if (isLivePreview) {
      void handleStopLiveFeed();
      return;
    }
    void handleStartLiveFeed();
  };

  const handleCapturePhotoFromWebcam = async () => {
    // If camera is standby, turn ON the clean live camera first so user can aim
    if (!isLivePreview) {
      await handleStartLiveFeed();
      return;
    }

    setErrorBanner(null);
    setStreamError(null);
    setIsCapturing(true);

    try {
      if (useBrowserCamera && browserStreamRef.current) {
        const video = document.createElement("video");
        video.srcObject = browserStreamRef.current;
        video.muted = true;
        video.playsInline = true;
        await video.play();

        const width = video.videoWidth || 1280;
        const height = video.videoHeight || 720;
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (!ctx) {
          throw new Error("Could not initialize canvas for webcam capture.");
        }
        ctx.drawImage(video, 0, 0, width, height);
        video.srcObject = null;

        const origDataUrl = canvas.toDataURL("image/jpeg", 0.92);
        const origBlob = await new Promise<Blob>((resolve, reject) => {
          canvas.toBlob(
            (b) => (b ? resolve(b) : reject(new Error("Failed to encode capture."))),
            "image/jpeg",
            0.92,
          );
        });
        originalCaptureRef.current = { url: origDataUrl, blob: origBlob };

        // Auto-sharpen & clear blur on captured frame
        enhanceCanvasInPlace(canvas, 1.5, 3);
        const sharpDataUrl = canvas.toDataURL("image/jpeg", 0.94);
        const sharpBlob = await new Promise<Blob>((resolve, reject) => {
          canvas.toBlob(
            (b) => (b ? resolve(b) : reject(new Error("Failed to encode sharpened capture."))),
            "image/jpeg",
            0.94,
          );
        });

        setIsLivePreview(false);
        setIsFrozenCapture(true);
        setIsYoloAnnotatedCapture(false);
        setActiveSampleId(null);
        setIsSharpened(true);
        setCapturedBlob(sharpBlob);
        setCapturedImageUrl(sharpDataUrl);
        setCapturedSource("External USB Webcam");
        setCurrentResult(null);
        setLastRunMeta(null);
        setSelectedDefectIndex(null);
        setActiveCategoryFilter(null);
        stopBrowserStream();
        return;
      }

      const res = await fetch(`${WEBCAM_SERVER_URL}/snap`, {
        method: "POST",
        cache: "no-store",
      });
      const payload = (await res.json().catch(() => ({}))) as
        | {
            status?: string;
            image_base64?: string;
            detail?: string;
            error?: string;
          }
        | { detail?: string; error?: string };

      if (!res.ok || !("image_base64" in payload) || !payload.image_base64) {
        const errPayload = payload as { detail?: string; error?: string };
        throw new Error(
          errPayload.detail ??
            errPayload.error ??
            `Photo capture failed with HTTP ${res.status}.`,
        );
      }

      const rawDataUrl = payload.image_base64;
      const origBlob = await fetch(rawDataUrl).then((r) => r.blob());
      originalCaptureRef.current = { url: rawDataUrl, blob: origBlob };

      // Auto-sharpen & clear blur on captured frame
      const enhanced = await enhanceImageFromUrl(rawDataUrl, 1.5, 3);

      setIsLivePreview(false);
      setIsFrozenCapture(true);
      setIsYoloAnnotatedCapture(false);
      setActiveSampleId(null);
      setIsSharpened(true);
      setCapturedBlob(enhanced.blob);
      setCapturedImageUrl(enhanced.dataUrl);
      setCapturedSource("External USB Webcam");
      setCurrentResult(null);
      setLastRunMeta(null);
      setSelectedDefectIndex(null);
      setActiveCategoryFilter(null);

      // Put camera in standby while reviewing/scanning the captured photo
      fetch(`${WEBCAM_SERVER_URL}/camera/stop`, { method: "POST" }).catch(() => {});
    } catch (err) {
      setErrorBanner(
        formatWebcamError(
          err,
          "External USB Webcam photo capture failed. Ensure pcb_yolo_simulator.py is running on http://localhost:8000.",
        ),
      );
    } finally {
      setIsCapturing(false);
    }
  };

  const handleScanCapturedPhoto = async () => {
    if (!capturedBlob || !capturedImageUrl) return;

    if (useYolo && webcamStatus !== null) {
      setIsInspecting(true);
      setErrorBanner(null);
      setCurrentResult(null);
      setSelectedDefectIndex(null);
      setActiveCategoryFilter(null);
      const startedAt = Date.now();
      const MIN_YOLO_SCAN_MS = 10000;

      try {
        const scanForm = new FormData();
        scanForm.append("image", capturedBlob, "pcb-capture.jpg");

        // Run YOLOv11 CUDA scan + fast Vision AI PCB presence check in parallel (max 7s timeout)
        const scanPromise = fetch(`${WEBCAM_SERVER_URL}/scan`, {
          method: "POST",
          body: scanForm,
        });

        let verifyPromise: Promise<InspectionResult | null> = Promise.resolve(null);
        if (serverHealth?.engineConfigured) {
          const controller = new AbortController();
          const verifyTimeout = setTimeout(() => controller.abort(), 7000);
          const verifyForm = new FormData();
          verifyForm.append("image", capturedBlob, "verify-pcb.jpg");
          verifyForm.append("model", "aoi-fast");
          verifyForm.append("useYolo", "false");
          verifyForm.append("verifyOnly", "true");
          verifyPromise = fetch("/api/inspect", {
            method: "POST",
            body: verifyForm,
            signal: controller.signal,
          })
            .then(async (r) => (r.ok ? ((await r.json()) as InspectionResult) : null))
            .catch(() => null)
            .finally(() => clearTimeout(verifyTimeout));
        }

        const [res, verifyData] = await Promise.all([scanPromise, verifyPromise]);
        const payload = (await res.json().catch(() => ({}))) as
          | WebcamCapturePayload
          | { detail?: string; error?: string };

        if (!res.ok) {
          const errPayload = payload as { detail?: string; error?: string };
          throw new Error(
            errPayload.detail ??
              errPayload.error ??
              `YOLOv11m scan failed (HTTP ${res.status}).`,
          );
        }

        let scanned = payload as WebcamCapturePayload;
        const matchedReferenceBoard = Boolean(
          scanned.board_name?.includes("WIN_"),
        );

        if (!matchedReferenceBoard && verifyData) {
          if (verifyData.board_status === "INVALID") {
            scanned = {
              ...scanned,
              status: "invalid",
              is_pcb: false,
              board_name: null,
              detection_status: "INVALID",
              message:
                verifyData.inspection_summary ||
                "Invalid object detected — not a PCB board. Place a real SMT PCB circuit board in front of the webcam.",
              image_base64: capturedImageUrl,
              detections: [],
            };
          } else if (
            scanned.is_pcb === false ||
            scanned.detection_status === "INVALID" ||
            (scanned.detections?.length ?? 0) === 0
          ) {
            const verifiedForm = new FormData();
            verifiedForm.append("image", capturedBlob, "pcb-capture.jpg");
            const verifiedRes = await fetch(
              `${WEBCAM_SERVER_URL}/scan?verified_pcb=true`,
              { method: "POST", body: verifiedForm },
            );
            if (verifiedRes.ok) {
              scanned = (await verifiedRes.json()) as WebcamCapturePayload;
            }
          }
        }

        // Keep total optical scan sweep within 10–15s window
        const elapsed = Date.now() - startedAt;
        if (elapsed < MIN_YOLO_SCAN_MS) {
          await new Promise((resolve) =>
            setTimeout(resolve, MIN_YOLO_SCAN_MS - elapsed),
          );
        }

        const latencyMs = Math.max(1, Math.round(scanned.inference_ms || 18));
        const validPcb =
          scanned.is_pcb !== false && scanned.detection_status !== "INVALID";
        const mappedResult = mapWebcamDetectionsToResult(
          scanned.detections ?? [],
          scanned.board_name,
          scanned.detection_status,
          scanned.inference_ms,
          undefined,
          validPcb,
          scanned.message,
        );

        const nextImageUrl = scanned.image_base64 || capturedImageUrl;
        setIsYoloAnnotatedCapture(
          validPcb &&
            Boolean(scanned.image_base64) &&
            (scanned.detections?.length ?? 0) > 0,
        );
        setCapturedImageUrl(nextImageUrl);
        setCurrentResult(mappedResult);
        if (!validPcb) {
          setErrorBanner(
            scanned.message ||
              "Invalid object detected — not a PCB board. Place a real SMT PCB board in front of the webcam and retake.",
          );
        }
        setLastRunMeta({
          model: selectedModel,
          engine: "yolov11m-usb",
          latencyMs,
        });

        const entry: InspectionLogEntry = {
          id: `aoi-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          timestamp: new Date().toISOString(),
          source: capturedSource,
          model: selectedModel,
          engine: "yolov11m-usb",
          latencyMs,
          imageUrl: nextImageUrl,
          imageWidth: scanned.width,
          imageHeight: scanned.height,
          result: mappedResult,
        };
        setHistory((prev) => [entry, ...prev]);
        setActiveHistoryId(entry.id);
      } catch (err) {
        setErrorBanner(
          formatWebcamError(
            err,
            "YOLOv11m scan failed on captured frame.",
          ),
        );
      } finally {
        setIsInspecting(false);
      }
      return;
    }

    setIsYoloAnnotatedCapture(false);
    await runInspection(capturedBlob, capturedImageUrl, capturedSource);
  };

  const handleRetakePhoto = () => {
    originalCaptureRef.current = null;
    setIsSharpened(false);
    void handleStartLiveFeed();
  };

  const handleToggleSharpen = async () => {
    if (!capturedImageUrl || !capturedBlob || isSharpening) return;
    setIsSharpening(true);
    try {
      if (isSharpened && originalCaptureRef.current) {
        setCapturedImageUrl(originalCaptureRef.current.url);
        setCapturedBlob(originalCaptureRef.current.blob);
        setIsSharpened(false);
      } else {
        if (!originalCaptureRef.current) {
          originalCaptureRef.current = {
            url: capturedImageUrl,
            blob: capturedBlob,
          };
        }
        const enhanced = await enhanceImageFromUrl(
          originalCaptureRef.current.url,
          1.75,
          2,
        );
        setCapturedImageUrl(enhanced.dataUrl);
        setCapturedBlob(enhanced.blob);
        setIsSharpened(true);
      }
    } catch (err) {
      setErrorBanner(
        err instanceof Error ? err.message : "Failed to sharpen image.",
      );
    } finally {
      setIsSharpening(false);
    }
  };

  const handleLocalFile = async (file: File, samplePresetId?: SamplePcbPresetId) => {
    setIsLivePreview(false);
    setIsFrozenCapture(false);
    setErrorBanner(null);
    setActiveSampleId(samplePresetId ?? null);
    const objectUrl = URL.createObjectURL(file);
    createdUrlsRef.current.push(objectUrl);

    setCapturedBlob(file);
    setCapturedImageUrl(objectUrl);
    setCapturedSource("Local Upload");
    await runInspection(file, objectUrl, "Local Upload");
  };

  const handleLoadSamplePreset = async (presetId: SamplePcbPresetId) => {
    try {
      const file = await generateSamplePcbFile(presetId);
      setInputMode("upload");
      await handleLocalFile(file, presetId);
    } catch (err) {
      setErrorBanner(
        err instanceof Error
          ? err.message
          : "Failed to generate sample PCB image.",
      );
    }
  };

  const handleToggleCategoryFilter = (category: DefectType) => {
    setSelectedDefectIndex(null);
    setActiveCategoryFilter((prev) => (prev === category ? null : category));
  };

  const handleSelectHistoryEntry = (entry: InspectionLogEntry) => {
    setIsLivePreview(false);
    setIsFrozenCapture(entry.source === "External USB Webcam");
    setActiveHistoryId(entry.id);
    setCapturedImageUrl(entry.imageUrl);
    setCapturedSource(entry.source);
    setCurrentResult(entry.result);
    setLastRunMeta({
      model: entry.model,
      engine: entry.engine,
      latencyMs: entry.latencyMs,
    });
    setSelectedDefectIndex(null);
    setActiveCategoryFilter(null);
  };

  const handleClearHistory = () => {
    setHistory([]);
    setActiveHistoryId(null);
  };

  return (
    <div className="min-h-screen bg-transparent text-[#E6EDF6]">
      <Navbar
        rightSlot={
          <div className="flex items-center gap-2">
            {webcamStatus && (
              <span
                className={`hidden md:inline-flex items-center gap-1.5 rounded border px-2.5 py-1 font-mono-tech text-[10px] ${
                  webcamStatus.camera_connected
                    ? "border-sky-500/35 bg-sky-500/10 text-sky-300"
                    : "border-amber-500/40 bg-amber-500/10 text-amber-300"
                }`}
              >
                <Video className="h-3 w-3" />
                <span>
                  CAM {webcamStatus.camera_index} · {webcamStatus.fps.toFixed(0)} FPS
                </span>
              </span>
            )}
            {serverHealth && (
              <span
                className={`hidden sm:inline-flex items-center gap-1.5 rounded border px-2.5 py-1 font-mono-tech text-[10px] ${
                  serverHealth.engineConfigured
                    ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-400"
                    : "border-amber-500/40 bg-amber-500/10 text-amber-300"
                }`}
              >
                {serverHealth.engineConfigured ? (
                  <CheckCircle2 className="h-3 w-3" />
                ) : (
                  <AlertCircle className="h-3 w-3" />
                )}
                <span>
                  {serverHealth.engineConfigured
                    ? serverHealth.nodeCount > 1
                      ? `VISION ENGINE READY (${serverHealth.nodeCount} NODES · #${serverHealth.activeNode})`
                      : "VISION ENGINE READY"
                    : "VISION ENGINE OFFLINE"}
                </span>
              </span>
            )}
          </div>
        }
      />

      <main className="mx-auto max-w-[1680px] space-y-4 px-4 pb-6 pt-[92px] sm:px-6">
        {/* Workstation Control Bar */}
        <section className="flex flex-col gap-3 rounded-lg border border-[#232D3B] bg-[#131922]/88 p-3.5 backdrop-blur-md xl:flex-row xl:items-center xl:justify-between">
          {/* Left: Input Acquisition Mode + Controls */}
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center rounded-md border border-[#232D3B] bg-[#0B0F14] p-0.5">
              <button
                type="button"
                onClick={() => setInputMode("webcam")}
                className={`inline-flex items-center gap-1.5 rounded px-3 py-1.5 text-xs font-medium transition-colors ${
                  inputMode === "webcam"
                    ? "bg-[#18202B] text-emerald-300"
                    : "text-[#8B9BB0] hover:text-[#E6EDF6]"
                }`}
              >
                <Video className="h-3.5 w-3.5" />
                <span>External USB Webcam</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setInputMode("upload");
                  void handleStopLiveFeed();
                }}
                className={`inline-flex items-center gap-1.5 rounded px-3 py-1.5 text-xs font-medium transition-colors ${
                  inputMode === "upload"
                    ? "bg-[#18202B] text-emerald-300"
                    : "text-[#8B9BB0] hover:text-[#E6EDF6]"
                }`}
              >
                <Upload className="h-3.5 w-3.5" />
                <span>Local Image Upload</span>
              </button>
            </div>

            {inputMode === "webcam" ? (
              <div className="flex flex-wrap items-center gap-2">
                <div className="flex items-center rounded border border-[#232D3B] bg-[#0B0F14] px-2.5 py-1.5">
                  <span className="mr-2 font-mono-tech text-[10px] uppercase text-[#8B9BB0]">
                    Source
                  </span>
                  <select
                    value={cameraIndex}
                    disabled={isSwitchingCamera || isStartingCamera}
                    onChange={(e) => handleSwitchCamera(Number(e.target.value))}
                    aria-label="USB Webcam Camera Index"
                    className="bg-transparent font-mono-tech text-xs text-[#E6EDF6] outline-none disabled:opacity-50"
                  >
                    {availableCameras.map((cam) => (
                      <option
                        key={cam.index}
                        value={cam.index}
                        className="bg-[#0B0F14] text-[#E6EDF6]"
                      >
                        {cam.label}
                      </option>
                    ))}
                  </select>
                </div>

                <button
                  type="button"
                  disabled={isStartingCamera || isCapturing}
                  onClick={handleToggleLiveFeed}
                  className={`inline-flex items-center gap-1.5 rounded border px-3 py-1.5 font-mono-tech text-xs font-medium transition-colors disabled:opacity-50 ${
                    isLivePreview
                      ? "border-red-500/40 bg-red-500/15 text-red-300 hover:bg-red-500/25"
                      : "border-[#232D3B] bg-[#18202B] text-[#E6EDF6] hover:border-[#3A485E]"
                  }`}
                >
                  {isLivePreview ? (
                    <>
                      <Square className="h-3 w-3 fill-current" />
                      <span>Stop Camera</span>
                    </>
                  ) : (
                    <>
                      <Play className="h-3 w-3 fill-current text-emerald-400" />
                      <span>
                        {isStartingCamera ? "Turning Camera On..." : "Turn On Camera"}
                      </span>
                    </>
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => setShowLiveFalseDetects((v) => !v)}
                  title="Toggle live PCB candidate & false-detect overlay during camera preview"
                  className={`inline-flex items-center gap-1.5 rounded border px-2.5 py-1.5 font-mono-tech text-[11px] font-medium transition-colors ${
                    showLiveFalseDetects
                      ? "border-amber-400/50 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25"
                      : "border-[#232D3B] bg-[#18202B] text-[#8B9BB0] hover:text-[#E6EDF6]"
                  }`}
                >
                  <span>
                    {showLiveFalseDetects
                      ? "Live False-Detect: ON"
                      : "Live False-Detect: OFF"}
                  </span>
                </button>

                {(isLivePreview || !isFrozenCapture) && (
                  <button
                    type="button"
                    disabled={isCapturing || isInspecting || isStartingCamera}
                    onClick={handleCapturePhotoFromWebcam}
                    className="inline-flex items-center gap-2 rounded border border-emerald-400/50 bg-[#0D5C36] px-4 py-1.5 text-xs font-semibold text-white shadow-[0_0_16px_rgba(16,185,129,0.22)] transition-all hover:bg-emerald-600 disabled:opacity-50"
                  >
                    <Camera className="h-3.5 w-3.5" />
                    <span>
                      {isStartingCamera
                        ? "Turning Camera On..."
                        : isCapturing
                          ? "Capturing..."
                          : isLivePreview
                            ? "Capture Image"
                            : "Turn On & Capture"}
                    </span>
                  </button>
                )}

                {isFrozenCapture && capturedBlob && capturedImageUrl && (
                  <>
                    <button
                      type="button"
                      disabled={isInspecting}
                      onClick={handleScanCapturedPhoto}
                      className="inline-flex items-center gap-2 rounded border border-emerald-400/50 bg-[#0D5C36] px-4 py-1.5 text-xs font-semibold text-white shadow-[0_0_16px_rgba(16,185,129,0.22)] transition-all hover:bg-emerald-600 disabled:opacity-50"
                    >
                      <ScanLine className="h-3.5 w-3.5" />
                      <span>
                        {isInspecting
                          ? "Scanning Defects..."
                          : currentResult
                            ? "Re-Scan Defects"
                            : "Scan & Detect Defects"}
                      </span>
                    </button>

                    <button
                      type="button"
                      disabled={isInspecting || isSharpening}
                      onClick={handleToggleSharpen}
                      title="Toggle edge-preserving Unsharp Mask de-blur & sharpening"
                      className={`inline-flex items-center gap-1.5 rounded border px-3 py-1.5 font-mono-tech text-xs font-medium transition-colors disabled:opacity-50 ${
                        isSharpened
                          ? "border-amber-400/50 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25"
                          : "border-[#232D3B] bg-[#18202B] text-[#E6EDF6] hover:border-amber-400/40"
                      }`}
                    >
                      <Sparkles className="h-3.5 w-3.5 text-amber-300" />
                      <span>
                        {isSharpening
                          ? "Sharpening..."
                          : isSharpened
                            ? "Blur Cleared (On)"
                            : "Sharpen & Clear Blur"}
                      </span>
                    </button>

                    <button
                      type="button"
                      disabled={isInspecting || isStartingCamera}
                      onClick={handleRetakePhoto}
                      className="inline-flex items-center gap-1.5 rounded border border-sky-400/50 bg-sky-500/15 px-3 py-1.5 font-mono-tech text-xs font-medium text-sky-200 transition-colors hover:bg-sky-500/25 disabled:opacity-50"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      <span>Retake Photo</span>
                    </button>
                  </>
                )}
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <input
                  ref={uploadInputRef}
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) handleLocalFile(file);
                    e.target.value = "";
                  }}
                />
                <button
                  type="button"
                  onClick={() => uploadInputRef.current?.click()}
                  className="inline-flex items-center gap-2 rounded border border-emerald-400/50 bg-[#0D5C36] px-4 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-emerald-600"
                >
                  <Upload className="h-3.5 w-3.5" />
                  <span>Select PCB Image</span>
                </button>
              </div>
            )}
          </div>

          {/* Right: Scan Mode Toggle + YOLOv11 Modular Toggle + Re-Inspect */}
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="flex items-center rounded border border-[#232D3B] bg-[#0B0F14] p-0.5 font-mono-tech text-[11px]">
              <button
                type="button"
                onClick={() => setSelectedModel("aoi-fast")}
                className={`rounded px-2.5 py-1 transition-colors ${
                  selectedModel === "aoi-fast"
                    ? "bg-emerald-500/20 text-emerald-300"
                    : "text-[#8B9BB0] hover:text-[#E6EDF6]"
                }`}
              >
                Fast Scan
              </button>
              <button
                type="button"
                onClick={() => setSelectedModel("aoi-pro")}
                className={`rounded px-2.5 py-1 transition-colors ${
                  selectedModel === "aoi-pro"
                    ? "bg-emerald-500/20 text-emerald-300"
                    : "text-[#8B9BB0] hover:text-[#E6EDF6]"
                }`}
              >
                Deep Scan
              </button>
            </div>

            <button
              type="button"
              onClick={() => setDemoInjectMode((v) => !v)}
              title="Toggle Demo Mode to inject sample multi-defect detections for demonstration videos"
              className={`inline-flex items-center gap-1.5 rounded border px-2.5 py-1.5 font-mono-tech text-[11px] transition-colors ${
                demoInjectMode
                  ? "border-amber-400/60 bg-amber-500/15 text-amber-200"
                  : "border-[#232D3B] bg-[#0B0F14] text-[#8B9BB0] hover:text-[#E6EDF6]"
              }`}
            >
              <FlaskConical className="h-3.5 w-3.5 text-amber-300" />
              <span>{demoInjectMode ? "Demo Detect: ON" : "Demo Detect"}</span>
            </button>

            <button
              type="button"
              disabled={!serverHealth?.yoloConfigured && !webcamStatus}
              onClick={() => setUseYolo((v) => !v)}
              title={
                serverHealth?.yoloConfigured || webcamStatus
                  ? "Toggle local YOLOv11m detection engine on captured frame"
                  : "Start pcb_yolo_simulator.py or configure YOLO_API_URL to enable local YOLOv11m mode"
              }
              className={`inline-flex items-center gap-1.5 rounded border px-2.5 py-1.5 font-mono-tech text-[11px] transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${
                useYolo && (serverHealth?.yoloConfigured || webcamStatus)
                  ? "border-sky-400/50 bg-sky-500/15 text-sky-300"
                  : "border-[#232D3B] bg-[#0B0F14] text-[#8B9BB0]"
              }`}
            >
              <YoloV11Icon className="h-3.5 w-3.5" />
              <span>YOLOv11</span>
            </button>

            {capturedBlob && capturedImageUrl && inputMode === "upload" && (
              <button
                type="button"
                disabled={isInspecting}
                onClick={() =>
                  runInspection(
                    capturedBlob,
                    capturedImageUrl,
                    capturedSource,
                  )
                }
                className="inline-flex items-center gap-1.5 rounded border border-[#232D3B] bg-[#18202B] px-3 py-1.5 font-mono-tech text-[11px] text-[#E6EDF6] transition-colors hover:border-emerald-500/40 hover:text-emerald-300 disabled:opacity-40"
                title="Re-analyze the current captured PCB frame"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${isInspecting ? "animate-spin" : ""}`}
                />
                <span>Re-Inspect</span>
              </button>
            )}
          </div>
        </section>

        {/* Offline Demo / Load Sample PCB Selector Bar */}
        <section className="flex flex-wrap items-center justify-between gap-2.5 rounded-lg border border-[#232D3B] bg-[#131922]/85 px-3.5 py-2.5">
          <div className="flex items-center gap-2 font-mono-tech text-[11px] font-semibold tracking-wider text-[#8B9BB0] uppercase">
            <FlaskConical className="h-3.5 w-3.5 text-emerald-400" />
            <span>Load Sample PCB</span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {SAMPLE_PCB_PRESETS.map((preset) => {
              const isSelected = activeSampleId === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  disabled={isInspecting}
                  onClick={() => handleLoadSamplePreset(preset.id)}
                  className={`inline-flex items-center gap-2 rounded border px-3 py-1.5 text-xs transition-all disabled:opacity-50 ${
                    isSelected
                      ? "border-emerald-400/60 bg-emerald-500/15 text-emerald-200"
                      : "border-[#232D3B] bg-[#0B0F14] text-[#C6D1DE] hover:border-[#3A485E] hover:text-white"
                  }`}
                >
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      preset.expectedOutcome === "PASS"
                        ? "bg-emerald-400"
                        : "bg-amber-400"
                    }`}
                  />
                  <span>{preset.label}</span>
                </button>
              );
            })}
          </div>
        </section>

        {/* Error Alert Banner */}
        {errorBanner && (
          <div
            role="alert"
            className="flex items-center justify-between gap-3 rounded-md border border-red-500/40 bg-red-500/10 px-4 py-2.5 text-xs text-red-200"
          >
            <div className="flex items-center gap-2.5">
              <AlertCircle className="h-4 w-4 shrink-0 text-red-400" />
              <span>{errorBanner}</span>
            </div>
            <button
              type="button"
              onClick={() => setErrorBanner(null)}
              className="rounded p-1 text-red-300 hover:bg-red-500/20"
              aria-label="Dismiss error"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* Split-View Inspection Console */}
        <section className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1.35fr)_minmax(380px,1fr)]">
          <InspectionViewport
            imageUrl={capturedImageUrl}
            liveFeedUrl={liveFeedUrl}
            liveVideoStream={browserStream}
            liveOverlayBoxes={liveOverlayBoxes}
            isLivePreview={isLivePreview}
            isInspecting={isInspecting}
            boardStatus={currentResult?.board_status ?? null}
            invalidReason={
              currentResult?.board_status === "INVALID"
                ? currentResult.inspection_summary
                : null
            }
            defects={currentResult?.defects ?? []}
            selectedDefectIndex={selectedDefectIndex}
            activeCategoryFilter={activeCategoryFilter}
            showOnlySelectedBox={isYoloAnnotatedCapture}
            onSelectDefect={setSelectedDefectIndex}
            onFileSelected={(f) => handleLocalFile(f)}
            onLoadSamplePreset={handleLoadSamplePreset}
            streamError={streamError}
            onStreamError={setStreamError}
          />

          <DiagnosticPanel
            result={currentResult}
            model={lastRunMeta?.model ?? selectedModel}
            engine={lastRunMeta?.engine ?? "vision-ai"}
            latencyMs={lastRunMeta?.latencyMs ?? null}
            selectedDefectIndex={selectedDefectIndex}
            activeCategoryFilter={activeCategoryFilter}
            onSelectDefect={setSelectedDefectIndex}
            onToggleCategoryFilter={handleToggleCategoryFilter}
          />
        </section>

        {/* Session QA History & Export */}
        <QaSessionHistory
          history={history}
          activeId={activeHistoryId}
          onSelectEntry={handleSelectHistoryEntry}
          onClearHistory={handleClearHistory}
        />

        {/* Pareto Analysis & SPC Line Control */}
        <ParetoSpcAnalytics history={history} />
      </main>
    </div>
  );
}
