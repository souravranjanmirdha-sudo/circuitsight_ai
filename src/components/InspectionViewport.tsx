"use client";

import { useEffect, useRef, useState } from "react";
import {
  ZoomIn,
  ZoomOut,
  Maximize2,
  Eye,
  EyeOff,
  UploadCloud,
  Radio,
  Sparkles,
  AlertTriangle,
  ScanLine,
  Check,
} from "lucide-react";
import {
  getSeverityColor,
  type DefectItem,
  type DefectType,
} from "@/lib/aoi-types";
import {
  SAMPLE_PCB_PRESETS,
  type SamplePcbPresetId,
} from "@/lib/synthetic-pcb";

export interface LiveOverlayBox {
  id: string;
  label: string;
  confidence: number;
  bounding_box: [number, number, number, number];
  isFalseDetect?: boolean;
}

interface InspectionViewportProps {
  imageUrl: string | null;
  liveFeedUrl: string | null;
  liveVideoStream?: MediaStream | null;
  liveOverlayBoxes?: LiveOverlayBox[];
  isLivePreview: boolean;
  isInspecting: boolean;
  boardStatus?: "PASS" | "FAIL" | "INVALID" | null;
  invalidReason?: string | null;
  defects: DefectItem[];
  selectedDefectIndex: number | null;
  activeCategoryFilter: DefectType | null;
  showOnlySelectedBox?: boolean;
  onSelectDefect: (index: number | null) => void;
  onFileSelected: (file: File) => void;
  onLoadSamplePreset: (presetId: SamplePcbPresetId) => void;
  streamError: string | null;
  onStreamError: (msg: string) => void;
}

export function InspectionViewport({
  imageUrl,
  liveFeedUrl,
  liveVideoStream = null,
  liveOverlayBoxes = [],
  isLivePreview,
  isInspecting,
  boardStatus = null,
  invalidReason = null,
  defects,
  selectedDefectIndex,
  activeCategoryFilter,
  showOnlySelectedBox = false,
  onSelectDefect,
  onFileSelected,
  onLoadSamplePreset,
  streamError,
  onStreamError,
}: InspectionViewportProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const videoEl = videoRef.current;
    if (!videoEl) return;
    if (isLivePreview && liveVideoStream) {
      videoEl.srcObject = liveVideoStream;
    } else {
      videoEl.srcObject = null;
    }
  }, [isLivePreview, liveVideoStream]);

  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [isPanning, setIsPanning] = useState(false);
  const [showBoxes, setShowBoxes] = useState(true);
  const [isDragOver, setIsDragOver] = useState(false);
  const [naturalDims, setNaturalDims] = useState<{ w: number; h: number } | null>(
    null,
  );
  const [scanElapsedMs, setScanElapsedMs] = useState(0);
  const dragStartRef = useRef<{ x: number; y: number; panX: number; panY: number }>({
    x: 0,
    y: 0,
    panX: 0,
    panY: 0,
  });

  useEffect(() => {
    if (!isInspecting) {
      setScanElapsedMs(0);
      return;
    }
    const started = Date.now();
    const timer = setInterval(() => {
      setScanElapsedMs(Date.now() - started);
    }, 100);
    return () => clearInterval(timer);
  }, [isInspecting]);

  const activeMediaUrl = isLivePreview ? liveFeedUrl : imageUrl;
  const hasActiveMedia = Boolean(
    activeMediaUrl || (isLivePreview && liveVideoStream),
  );

  const handleZoomDelta = (delta: number) => {
    setZoom((prev) => {
      const next = Math.min(5, Math.max(0.75, Number((prev + delta).toFixed(2))));
      if (next <= 1) setPan({ x: 0, y: 0 });
      return next;
    });
  };

  const handleResetView = () => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };

  const handleWheel = (e: React.WheelEvent) => {
    if (!hasActiveMedia) return;
    e.preventDefault();
    const delta = e.deltaY < 0 ? 0.2 : -0.2;
    handleZoomDelta(delta);
  };

  const handlePointerDown = (e: React.PointerEvent) => {
    if (!hasActiveMedia) return;
    if ((e.target as HTMLElement).closest("[data-defect-box='true']")) return;
    setIsPanning(true);
    dragStartRef.current = {
      x: e.clientX,
      y: e.clientY,
      panX: pan.x,
      panY: pan.y,
    };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (!isPanning) return;
    setPan({
      x: dragStartRef.current.panX + (e.clientX - dragStartRef.current.x),
      y: dragStartRef.current.panY + (e.clientY - dragStartRef.current.y),
    });
  };

  const handlePointerUp = (e: React.PointerEvent) => {
    setIsPanning(false);
    if ((e.currentTarget as HTMLElement).hasPointerCapture(e.pointerId)) {
      (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragOver(false);
    const file = e.dataTransfer.files?.[0];
    if (file && file.type.startsWith("image/")) {
      handleResetView();
      onFileSelected(file);
    }
  };

  const visibleDefects = defects
    .map((d, idx) => ({ defect: d, originalIndex: idx }))
    .filter(
      ({ defect, originalIndex }) =>
        (!activeCategoryFilter || defect.defect_type === activeCategoryFilter) &&
        (!showOnlySelectedBox || selectedDefectIndex === originalIndex),
    );

  return (
    <div className="flex h-full min-h-[460px] flex-col rounded-lg border border-[#232D3B] bg-[#131922] overflow-hidden">
      {/* Viewport Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#232D3B] bg-[#0F141C] px-3.5 py-2">
        <div className="flex items-center gap-2.5">
          {isLivePreview ? (
            <span className="inline-flex items-center gap-1.5 rounded border border-red-500/40 bg-red-500/15 px-2 py-0.5 font-mono-tech text-[10px] font-semibold tracking-wider text-red-400">
              <Radio className="h-3 w-3 animate-pulse" />
              LIVE STREAM
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 rounded border border-[#232D3B] bg-[#18202B] px-2 py-0.5 font-mono-tech text-[10px] font-semibold tracking-wider text-[#8B9BB0]">
              INSPECTION CANVAS
            </span>
          )}
          {naturalDims && (
            <span className="font-mono-tech text-[11px] text-[#8B9BB0]">
              {naturalDims.w}×{naturalDims.h}px
            </span>
          )}
          {!isLivePreview && defects.length > 0 && (
            <span className="font-mono-tech text-[11px] text-amber-400">
              {visibleDefects.length} OVERLAY
              {visibleDefects.length === 1 ? "" : "S"}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setShowBoxes((v) => !v)}
            disabled={isLivePreview || defects.length === 0}
            className={`inline-flex items-center gap-1.5 rounded border px-2.5 py-1 font-mono-tech text-[11px] transition-colors disabled:opacity-40 ${
              showBoxes
                ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                : "border-[#232D3B] bg-[#18202B] text-[#8B9BB0]"
            }`}
            title="Toggle defect bounding boxes"
          >
            {showBoxes ? (
              <Eye className="h-3.5 w-3.5" />
            ) : (
              <EyeOff className="h-3.5 w-3.5" />
            )}
            <span>BOXES</span>
          </button>

          <div className="flex items-center rounded border border-[#232D3B] bg-[#18202B]">
            <button
              type="button"
              onClick={() => handleZoomDelta(-0.25)}
              disabled={!activeMediaUrl}
              className="px-2 py-1 text-[#8B9BB0] hover:text-[#E6EDF6] disabled:opacity-40"
              aria-label="Zoom out"
            >
              <ZoomOut className="h-3.5 w-3.5" />
            </button>
            <span className="min-w-[46px] text-center font-mono-tech text-[11px] text-[#E6EDF6]">
              {Math.round(zoom * 100)}%
            </span>
            <button
              type="button"
              onClick={() => handleZoomDelta(0.25)}
              disabled={!activeMediaUrl}
              className="px-2 py-1 text-[#8B9BB0] hover:text-[#E6EDF6] disabled:opacity-40"
              aria-label="Zoom in"
            >
              <ZoomIn className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={handleResetView}
              disabled={!activeMediaUrl}
              className="border-l border-[#232D3B] px-2 py-1 text-[#8B9BB0] hover:text-[#E6EDF6] disabled:opacity-40"
              title="Reset zoom and pan"
              aria-label="Reset zoom and pan"
            >
              <Maximize2 className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* Main Optical Canvas Stage */}
      <div
        ref={containerRef}
        onWheel={handleWheel}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onDragOver={(e) => {
          e.preventDefault();
          setIsDragOver(true);
        }}
        onDragLeave={() => setIsDragOver(false)}
        onDrop={handleDrop}
        className={`aoi-grid-bg relative flex flex-1 items-center justify-center overflow-hidden bg-[#0B0F14] select-none ${
          hasActiveMedia ? "cursor-grab active:cursor-grabbing" : ""
        } ${isDragOver ? "ring-2 ring-inset ring-emerald-400" : ""}`}
      >
        <input
          ref={fileInputRef}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) {
              handleResetView();
              onFileSelected(file);
            }
            e.target.value = "";
          }}
        />

        {hasActiveMedia ? (
          <div
            style={{
              transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
              transformOrigin: "center center",
            }}
            className="relative inline-flex max-h-full max-w-full items-center justify-center transition-transform duration-75"
          >
            {/* PCB Image or Stream */}
            {isLivePreview && liveVideoStream ? (
              <video
                ref={videoRef}
                autoPlay
                playsInline
                muted
                onLoadedMetadata={(e) => {
                  const v = e.currentTarget;
                  if (v.videoWidth && v.videoHeight) {
                    setNaturalDims({ w: v.videoWidth, h: v.videoHeight });
                  }
                }}
                className="max-h-[calc(100vh-18rem)] w-auto max-w-full rounded-sm object-contain shadow-2xl"
              />
            ) : (
              /* eslint-disable-next-line @next/next/no-img-element */
              <img
                src={activeMediaUrl ?? ""}
                alt="PCB Optical Inspection Target"
                draggable={false}
                onLoad={(e) => {
                  const img = e.currentTarget;
                  if (img.naturalWidth && img.naturalHeight) {
                    setNaturalDims({ w: img.naturalWidth, h: img.naturalHeight });
                  }
                }}
                onError={() => {
                  if (isLivePreview) {
                    onStreamError(
                      "External USB Webcam MJPEG stream unavailable.",
                    );
                  }
                }}
                className="max-h-[calc(100vh-18rem)] w-auto max-w-full rounded-sm object-contain shadow-2xl"
              />
            )}

            {/* Invalid Picture Overlay */}
            {!isLivePreview && !isInspecting && boardStatus === "INVALID" && (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center rounded-sm border-2 border-red-500/80 bg-red-950/60 backdrop-blur-[2px]">
                <div className="mx-4 max-w-sm rounded-lg border border-red-500/60 bg-[#131922]/95 px-5 py-4 text-center shadow-2xl">
                  <div className="mx-auto mb-2 flex h-10 w-10 items-center justify-center rounded-full border border-red-500/40 bg-red-500/15">
                    <AlertTriangle className="h-5 w-5 text-red-400" />
                  </div>
                  <p className="font-mono-tech text-xs font-bold tracking-wider text-red-300 uppercase">
                    Invalid Picture
                  </p>
                  <p className="mt-1 text-xs text-[#C6D1DE]">
                    {invalidReason ||
                      "Not a printed circuit board (PCB). Please upload or capture a clear SMT PCB photo."}
                  </p>
                </div>
              </div>
            )}

            {/* Live Detection + False-Detect Overlay Layer */}
            {isLivePreview && showBoxes && liveOverlayBoxes.length > 0 && (
              <div className="pointer-events-none absolute inset-0">
                {liveOverlayBoxes.map((box) => {
                  const [ymin, xmin, ymax, xmax] = box.bounding_box;
                  const topPct = (ymin / 1000) * 100;
                  const leftPct = (xmin / 1000) * 100;
                  const heightPct = Math.max(2, ((ymax - ymin) / 1000) * 100);
                  const widthPct = Math.max(2, ((xmax - xmin) / 1000) * 100);
                  const color = box.isFalseDetect ? "#F59E0B" : "#EF4444";

                  return (
                    <div
                      key={box.id}
                      style={{
                        top: `${topPct}%`,
                        left: `${leftPct}%`,
                        width: `${widthPct}%`,
                        height: `${heightPct}%`,
                        borderColor: color,
                        backgroundColor: box.isFalseDetect
                          ? "rgba(245,158,11,0.10)"
                          : "rgba(239,68,68,0.10)",
                      }}
                      className={`absolute border transition-all duration-300 ${
                        box.isFalseDetect ? "border-dashed" : ""
                      }`}
                    >
                      <span
                        style={{ backgroundColor: color }}
                        className="absolute -top-5 left-0 whitespace-nowrap rounded px-1.5 py-0.5 font-mono-tech text-[10px] font-semibold text-black shadow"
                      >
                        {box.label} {box.confidence}%
                      </span>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Bounding Box Defect Overlay Layer (aligned 1:1 with the rendered image) */}
            {!isLivePreview && showBoxes && visibleDefects.length > 0 && (
              <div className="pointer-events-none absolute inset-0">
                {visibleDefects.map(({ defect, originalIndex }) => {
                  const [ymin, xmin, ymax, xmax] = defect.bounding_box;
                  const topPct = (ymin / 1000) * 100;
                  const leftPct = (xmin / 1000) * 100;
                  const heightPct = Math.max(1.5, ((ymax - ymin) / 1000) * 100);
                  const widthPct = Math.max(1.5, ((xmax - xmin) / 1000) * 100);

                  const color = getSeverityColor(defect.severity);
                  const isSelected = selectedDefectIndex === originalIndex;
                  const labelBelow = ymin < 85;

                  return (
                    <button
                      key={`${originalIndex}-${defect.defect_type}-${ymin}-${xmin}`}
                      type="button"
                      data-defect-box="true"
                      onClick={(e) => {
                        e.stopPropagation();
                        onSelectDefect(isSelected ? null : originalIndex);
                      }}
                      style={{
                        top: `${topPct}%`,
                        left: `${leftPct}%`,
                        width: `${widthPct}%`,
                        height: `${heightPct}%`,
                        borderColor: color,
                        backgroundColor: isSelected
                          ? `${color}2E`
                          : `${color}14`,
                        boxShadow: isSelected
                          ? `0 0 0 2px ${color}, 0 0 22px ${color}88`
                          : `0 0 10px ${color}33`,
                      }}
                      className={`pointer-events-auto absolute border transition-all ${
                        isSelected
                          ? "z-20 border-2 animate-pulse-bracket"
                          : "z-10 hover:z-20"
                      }`}
                    >
                      {/* Precision AOI Corner Brackets */}
                      <span
                        style={{ borderColor: color }}
                        className="absolute -left-0.5 -top-0.5 h-2.5 w-2.5 border-l-2 border-t-2"
                      />
                      <span
                        style={{ borderColor: color }}
                        className="absolute -right-0.5 -top-0.5 h-2.5 w-2.5 border-r-2 border-t-2"
                      />
                      <span
                        style={{ borderColor: color }}
                        className="absolute -bottom-0.5 -left-0.5 h-2.5 w-2.5 border-b-2 border-l-2"
                      />
                      <span
                        style={{ borderColor: color }}
                        className="absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 border-b-2 border-r-2"
                      />

                      {/* Floating Defect Label */}
                      <span
                        style={{
                          backgroundColor: isSelected ? color : "#0B0F14E6",
                          borderColor: color,
                          color: isSelected ? "#0B0F14" : "#E6EDF6",
                        }}
                        className={`absolute left-0 whitespace-nowrap rounded border px-1.5 py-0.5 font-mono-tech text-[10px] font-semibold leading-none shadow-md ${
                          labelBelow ? "top-full mt-1" : "bottom-full mb-1"
                        }`}
                      >
                        #{originalIndex + 1} {defect.defect_type}{" "}
                        {Math.round(defect.confidence)}%
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        ) : (
          /* Empty State: Drag & Drop + Bench Test Board */
          <div className="mx-auto flex max-w-md flex-col items-center p-8 text-center">
            <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-xl border border-[#232D3B] bg-[#131922] text-emerald-400">
              <UploadCloud className="h-7 w-7" />
            </div>
            <h3 className="text-sm font-semibold text-[#E6EDF6]">
              No PCB Frame Loaded
            </h3>
            <p className="mt-1.5 text-xs leading-relaxed text-[#8B9BB0]">
              Click <strong>Turn On Camera</strong> above to take a photo and{" "}
              <strong>Scan &amp; Detect Defects</strong>, or drag &amp; drop a
              local macro PCB image (JPG, PNG, WebP) here.
            </p>
            <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 rounded border border-emerald-500/40 bg-emerald-500/15 px-3.5 py-2 text-xs font-medium text-emerald-300 transition-colors hover:bg-emerald-500/25"
              >
                <UploadCloud className="h-3.5 w-3.5" />
                <span>Browse PCB Image</span>
              </button>
              {SAMPLE_PCB_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => onLoadSamplePreset(preset.id)}
                  className="inline-flex items-center gap-1.5 rounded border border-[#232D3B] bg-[#131922] px-3 py-2 font-mono-tech text-[11px] text-[#C6D1DE] transition-colors hover:border-emerald-500/40 hover:text-white"
                >
                  <Sparkles className="h-3 w-3 text-amber-400" />
                  <span>{preset.code}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Stream Error Banner */}
        {isLivePreview && streamError && (
          <div className="absolute bottom-4 left-4 right-4 flex items-center gap-2 rounded border border-red-500/40 bg-[#131922]/95 px-3.5 py-2.5 text-xs text-red-300 shadow-xl">
            <AlertTriangle className="h-4 w-4 shrink-0 text-red-400" />
            <span>{streamError}</span>
          </div>
        )}

        {/* Deep Optical AOI Verification Loading Screen */}
        {isInspecting && (
          <div className="absolute inset-0 z-30 flex flex-col items-center justify-center bg-[#0B0F14]/75 backdrop-blur-xs">
            {/* Sweeping Optical Laser Scanline */}
            <div className="pointer-events-none absolute inset-x-0 h-0.5 bg-emerald-400 shadow-[0_0_20px_3px_rgba(16,185,129,0.8)] animate-aoi-scanline" />

            <div className="relative mx-4 w-full max-w-sm rounded-lg border border-emerald-500/45 bg-[#131922]/95 p-5 shadow-2xl">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <div className="flex h-8 w-8 items-center justify-center rounded border border-emerald-500/40 bg-emerald-500/15 text-emerald-400">
                    <ScanLine className="h-4 w-4 animate-pulse" />
                  </div>
                  <div>
                    <p className="font-mono-tech text-xs font-semibold tracking-wider text-emerald-300">
                      DEEP OPTICAL VERIFICATION
                    </p>
                    <p className="font-mono-tech text-[10px] text-[#8B9BB0]">
                      WHOLE-BOARD 5-DEFECT AUDIT
                    </p>
                  </div>
                </div>
                <span className="rounded border border-[#232D3B] bg-[#0B0F14] px-2 py-1 font-mono-tech text-xs font-semibold text-emerald-400">
                  {(scanElapsedMs / 1000).toFixed(1)}s
                </span>
              </div>

              {/* Progress Bar */}
              <div className="mt-4 h-1.5 w-full overflow-hidden rounded-full bg-[#0B0F14]">
                <div
                  style={{
                    width: `${Math.min(98, Math.round((scanElapsedMs / 10000) * 95) + 4)}%`,
                  }}
                  className="h-full rounded-full bg-emerald-400 transition-all duration-150"
                />
              </div>

              {/* 4-Stage Scan Pipeline */}
              <div className="mt-4 space-y-2 font-mono-tech text-[11px]">
                {[
                  {
                    atMs: 0,
                    label: "Mapping silkscreen designators & ENIG pads",
                  },
                  {
                    atMs: 2000,
                    label: "Auditing IC pin rows (Bridge / Wetting)",
                  },
                  {
                    atMs: 4300,
                    label: "Checking seating & skew (Tombstone / Missing)",
                  },
                  {
                    atMs: 6500,
                    label: "Finalizing coordinates & rework actions",
                  },
                ].map((stage, idx, all) => {
                  const nextAt = all[idx + 1]?.atMs ?? Number.POSITIVE_INFINITY;
                  const isDone = scanElapsedMs >= nextAt;
                  const isActive =
                    scanElapsedMs >= stage.atMs && scanElapsedMs < nextAt;
                  return (
                    <div
                      key={stage.label}
                      className={`flex items-center gap-2 ${
                        isDone
                          ? "text-emerald-400"
                          : isActive
                            ? "text-[#E6EDF6]"
                            : "text-[#58667A]"
                      }`}
                    >
                      {isDone ? (
                        <Check className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                      ) : (
                        <span
                          className={`h-2 w-2 shrink-0 rounded-full ${
                            isActive
                              ? "animate-ping bg-emerald-400"
                              : "bg-[#2C3748]"
                          }`}
                        />
                      )}
                      <span>{stage.label}</span>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Quick Drop Footer Strip when image is already loaded */}
      {activeMediaUrl && (
        <div className="flex items-center justify-between border-t border-[#232D3B] bg-[#0F141C] px-3.5 py-1.5 text-[11px] text-[#8B9BB0]">
          <span className="font-mono-tech">
            Scroll to zoom · Drag to pan · Click boxes to highlight
          </span>
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="font-mono-tech text-emerald-400 hover:text-emerald-300"
          >
            + UPLOAD ANOTHER IMAGE
          </button>
        </div>
      )}
    </div>
  );
}
