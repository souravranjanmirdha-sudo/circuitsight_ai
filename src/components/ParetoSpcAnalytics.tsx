"use client";

import { useMemo, useState } from "react";
import {
  Activity,
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  FlaskConical,
} from "lucide-react";
import {
  DEFECT_TYPES,
  type DefectType,
  type InspectionLogEntry,
} from "@/lib/aoi-types";

interface ParetoSpcAnalyticsProps {
  history: InspectionLogEntry[];
}

interface BoardPoint {
  boardNumber: number;
  label: string;
  defectCount: number;
  countsByType: Record<DefectType, number>;
}

const SAMPLE_LINE_RUN: BoardPoint[] = [
  { boardNumber: 1, label: "B-01", defectCount: 1, countsByType: { "Solder Bridge": 1, Tombstoning: 0, "Missing Component": 0, Misalignment: 0, "Insufficient Solder": 0 } },
  { boardNumber: 2, label: "B-02", defectCount: 2, countsByType: { "Solder Bridge": 1, Tombstoning: 0, "Missing Component": 0, Misalignment: 0, "Insufficient Solder": 1 } },
  { boardNumber: 3, label: "B-03", defectCount: 1, countsByType: { "Solder Bridge": 0, Tombstoning: 1, "Missing Component": 0, Misalignment: 0, "Insufficient Solder": 0 } },
  { boardNumber: 4, label: "B-04", defectCount: 2, countsByType: { "Solder Bridge": 1, Tombstoning: 0, "Missing Component": 0, Misalignment: 1, "Insufficient Solder": 0 } },
  { boardNumber: 5, label: "B-05", defectCount: 1, countsByType: { "Solder Bridge": 1, Tombstoning: 0, "Missing Component": 0, Misalignment: 0, "Insufficient Solder": 0 } },
  { boardNumber: 6, label: "B-06", defectCount: 3, countsByType: { "Solder Bridge": 2, Tombstoning: 0, "Missing Component": 0, Misalignment: 0, "Insufficient Solder": 1 } },
  { boardNumber: 7, label: "B-07", defectCount: 2, countsByType: { "Solder Bridge": 1, Tombstoning: 1, "Missing Component": 0, Misalignment: 0, "Insufficient Solder": 0 } },
  { boardNumber: 8, label: "B-08", defectCount: 3, countsByType: { "Solder Bridge": 2, Tombstoning: 0, "Missing Component": 1, Misalignment: 0, "Insufficient Solder": 0 } },
  { boardNumber: 9, label: "B-09", defectCount: 4, countsByType: { "Solder Bridge": 2, Tombstoning: 0, "Missing Component": 0, Misalignment: 1, "Insufficient Solder": 1 } },
  { boardNumber: 10, label: "B-10", defectCount: 5, countsByType: { "Solder Bridge": 3, Tombstoning: 1, "Missing Component": 0, Misalignment: 0, "Insufficient Solder": 1 } },
  { boardNumber: 11, label: "B-11", defectCount: 8, countsByType: { "Solder Bridge": 5, Tombstoning: 1, "Missing Component": 0, Misalignment: 1, "Insufficient Solder": 1 } },
  { boardNumber: 12, label: "B-12", defectCount: 3, countsByType: { "Solder Bridge": 2, Tombstoning: 0, "Missing Component": 0, Misalignment: 0, "Insufficient Solder": 1 } },
];

const SHORT_DEFECT_LABELS: Record<DefectType, string> = {
  "Solder Bridge": "Bridge",
  Tombstoning: "Tombstone",
  "Missing Component": "Missing",
  Misalignment: "Misalign",
  "Insufficient Solder": "Insuff.",
};

export function ParetoSpcAnalytics({ history }: ParetoSpcAnalyticsProps) {
  const [useSampleRun, setUseSampleRun] = useState(false);
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const livePoints = useMemo<BoardPoint[]>(() => {
    const valid = history
      .filter((h) => h.result.board_status !== "INVALID")
      .slice()
      .reverse(); // chronological order (#1 oldest -> newest)

    return valid.map((entry, idx) => {
      const countsByType: Record<DefectType, number> = {
        "Solder Bridge": 0,
        Tombstoning: 0,
        "Missing Component": 0,
        Misalignment: 0,
        "Insufficient Solder": 0,
      };
      for (const d of entry.result.defects) {
        countsByType[d.defect_type] = (countsByType[d.defect_type] ?? 0) + 1;
      }
      return {
        boardNumber: idx + 1,
        label: `B-${String(idx + 1).padStart(2, "0")}`,
        defectCount: entry.result.total_defects,
        countsByType,
      };
    });
  }, [history]);

  const points = useSampleRun ? SAMPLE_LINE_RUN : livePoints;

  const pareto = useMemo(() => {
    const totals: Record<DefectType, number> = {
      "Solder Bridge": 0,
      Tombstoning: 0,
      "Missing Component": 0,
      Misalignment: 0,
      "Insufficient Solder": 0,
    };
    for (const p of points) {
      for (const t of DEFECT_TYPES) {
        totals[t] += p.countsByType[t] ?? 0;
      }
    }
    const grandTotal = Object.values(totals).reduce((a, b) => a + b, 0);
    const sorted = [...DEFECT_TYPES]
      .map((type) => ({ type, count: totals[type] }))
      .sort((a, b) => b.count - a.count);

    let running = 0;
    const rows = sorted.map((item) => {
      running += item.count;
      const pct = grandTotal > 0 ? (item.count / grandTotal) * 100 : 0;
      const cumPct = grandTotal > 0 ? (running / grandTotal) * 100 : 0;
      return { ...item, pct, cumPct };
    });

    const vitalFew: DefectType[] = [];
    for (const r of rows) {
      if (r.count === 0) continue;
      vitalFew.push(r.type);
      if (r.cumPct >= 80) break;
    }

    return {
      rows,
      grandTotal,
      maxCount: Math.max(1, ...rows.map((r) => r.count)),
      vitalFew,
    };
  }, [points]);

  const spc = useMemo(() => {
    const n = points.length;
    if (n === 0) {
      return {
        cBar: 0,
        ucl: 0,
        lcl: 0,
        yMax: 5,
        outOfControlIndices: new Set<number>(),
        driftIndices: new Set<number>(),
        status: "NO DATA" as const,
      };
    }

    const sum = points.reduce((acc, p) => acc + p.defectCount, 0);
    const cBar = sum / n;
    const sigma = Math.sqrt(Math.max(cBar, 0.25));
    const ucl = cBar + 3 * sigma;
    const lcl = Math.max(0, cBar - 3 * sigma);

    const outOfControlIndices = new Set<number>();
    const driftIndices = new Set<number>();

    let aboveRun = 0;
    let incRun = 0;
    for (let i = 0; i < n; i++) {
      const c = points[i].defectCount;
      if (c > ucl) {
        outOfControlIndices.add(i);
      }
      if (c > cBar) {
        aboveRun += 1;
        if (aboveRun >= 5) {
          for (let k = i - 4; k <= i; k++) driftIndices.add(k);
        }
      } else {
        aboveRun = 0;
      }

      if (i > 0 && c > points[i - 1].defectCount) {
        incRun += 1;
        if (incRun >= 3) {
          for (let k = i - 3; k <= i; k++) driftIndices.add(k);
        }
      } else {
        incRun = 0;
      }
    }

    const status =
      outOfControlIndices.size > 0
        ? ("OUT OF CONTROL" as const)
        : driftIndices.size > 0
          ? ("DRIFT WARNING" as const)
          : ("IN CONTROL" as const);

    const maxPoint = Math.max(...points.map((p) => p.defectCount), ucl, 3);
    return {
      cBar,
      ucl,
      lcl,
      yMax: Math.ceil(maxPoint * 1.15),
      outOfControlIndices,
      driftIndices,
      status,
    };
  }, [points]);

  // SVG layout constants
  const chartW = 520;
  const chartH = 210;
  const padL = 38;
  const padR = 38;
  const padT = 18;
  const padB = 34;
  const plotW = chartW - padL - padR;
  const plotH = chartH - padT - padB;

  const spcStatusBadge =
    spc.status === "OUT OF CONTROL"
      ? {
          cls: "border-red-500/40 bg-red-500/15 text-red-300",
          icon: <AlertTriangle className="h-3.5 w-3.5 text-red-400" />,
        }
      : spc.status === "DRIFT WARNING"
        ? {
            cls: "border-amber-500/40 bg-amber-500/15 text-amber-300",
            icon: <AlertTriangle className="h-3.5 w-3.5 text-amber-400" />,
          }
        : spc.status === "IN CONTROL"
          ? {
              cls: "border-emerald-500/40 bg-emerald-500/15 text-emerald-300",
              icon: <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />,
            }
          : {
              cls: "border-[#232D3B] bg-[#18202B] text-[#8B9BB0]",
              icon: <Activity className="h-3.5 w-3.5 text-[#8B9BB0]" />,
            };

  return (
    <section className="overflow-hidden rounded-lg border border-[#232D3B] bg-[#131922]">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#232D3B] bg-[#0F141C] px-4 py-3">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2">
            <BarChart3 className="h-4 w-4 text-emerald-400" />
            <h2 className="text-xs font-semibold uppercase tracking-wider text-[#E6EDF6]">
              Pareto Analysis &amp; SPC Line Control
            </h2>
          </div>
          <span
            className={`inline-flex items-center gap-1.5 rounded border px-2 py-0.5 font-mono-tech text-[11px] font-semibold ${spcStatusBadge.cls}`}
          >
            {spcStatusBadge.icon}
            <span>SPC: {spc.status}</span>
          </span>
          {pareto.vitalFew.length > 0 && (
            <span className="rounded border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 font-mono-tech text-[11px] text-amber-200">
              80/20 Priority: {pareto.vitalFew.join(" + ")}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setUseSampleRun((v) => !v)}
            className={`inline-flex items-center gap-1.5 rounded border px-3 py-1.5 font-mono-tech text-[11px] font-medium transition-colors ${
              useSampleRun
                ? "border-emerald-400/50 bg-emerald-500/15 text-emerald-300"
                : "border-[#232D3B] bg-[#18202B] text-[#C6D1DE] hover:border-emerald-500/40"
            }`}
          >
            <FlaskConical className="h-3.5 w-3.5" />
            <span>
              {useSampleRun
                ? "Showing Sample Run (12 Boards) · Switch to Live"
                : `Live Session (${livePoints.length}) · Load Sample 12-Board Run`}
            </span>
          </button>
        </div>
      </div>

      {/* Charts Grid */}
      <div className="grid grid-cols-1 gap-4 p-4 lg:grid-cols-2">
        {/* Left: Pareto Chart */}
        <div className="rounded-md border border-[#232D3B] bg-[#0B0F14] p-3">
          <div className="mb-2 flex items-center justify-between">
            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wider text-[#E6EDF6]">
                Pareto Defect Prioritization (80/20)
              </h3>
              <p className="text-[11px] text-[#8B9BB0]">
                Total defects: <span className="font-mono-tech text-[#E6EDF6]">{pareto.grandTotal}</span> across{" "}
                <span className="font-mono-tech text-[#E6EDF6]">{points.length}</span> boards
              </p>
            </div>
            <span className="font-mono-tech text-[10px] text-amber-300">
              --- 80% Vital Few
            </span>
          </div>

          {pareto.grandTotal === 0 ? (
            <div className="flex h-[210px] items-center justify-center text-xs text-[#8B9BB0]">
              Scan boards (or load the Sample 12-Board Run) to populate Pareto analysis.
            </div>
          ) : (
            <svg viewBox={`0 0 ${chartW} ${chartH}`} className="w-full overflow-visible">
              {/* Grid lines */}
              {[0, 0.25, 0.5, 0.75, 1].map((t) => {
                const y = padT + plotH * (1 - t);
                return (
                  <g key={t}>
                    <line
                      x1={padL}
                      y1={y}
                      x2={padL + plotW}
                      y2={y}
                      stroke="#1C2532"
                      strokeDasharray="2 3"
                    />
                    <text
                      x={padL - 6}
                      y={y + 3}
                      textAnchor="end"
                      className="fill-[#64748B] font-mono-tech text-[9px]"
                    >
                      {Math.round(pareto.maxCount * t)}
                    </text>
                    <text
                      x={padL + plotW + 6}
                      y={y + 3}
                      textAnchor="start"
                      className="fill-[#64748B] font-mono-tech text-[9px]"
                    >
                      {Math.round(t * 100)}%
                    </text>
                  </g>
                );
              })}

              {/* 80% Cumulative threshold */}
              <line
                x1={padL}
                y1={padT + plotH * 0.2}
                x2={padL + plotW}
                y2={padT + plotH * 0.2}
                stroke="#F59E0B"
                strokeWidth={1.2}
                strokeDasharray="4 4"
              />

              {/* Bars */}
              {pareto.rows.map((row, idx) => {
                const slotW = plotW / pareto.rows.length;
                const barW = Math.min(46, slotW * 0.58);
                const x = padL + idx * slotW + (slotW - barW) / 2;
                const barH = (row.count / pareto.maxCount) * plotH;
                const y = padT + plotH - barH;
                const isVital = pareto.vitalFew.includes(row.type);

                return (
                  <g key={row.type}>
                    <rect
                      x={x}
                      y={y}
                      width={barW}
                      height={barH}
                      rx={3}
                      fill={isVital ? "#10B981" : "#334155"}
                      opacity={0.9}
                    />
                    <text
                      x={x + barW / 2}
                      y={y - 5}
                      textAnchor="middle"
                      className="fill-[#E6EDF6] font-mono-tech text-[9px]"
                    >
                      {row.count}
                    </text>
                    <text
                      x={x + barW / 2}
                      y={padT + plotH + 15}
                      textAnchor="middle"
                      className="fill-[#94A3B8] font-mono-tech text-[9px]"
                    >
                      {SHORT_DEFECT_LABELS[row.type]}
                    </text>
                  </g>
                );
              })}

              {/* Cumulative % line */}
              <polyline
                fill="none"
                stroke="#F59E0B"
                strokeWidth={2}
                points={pareto.rows
                  .map((row, idx) => {
                    const slotW = plotW / pareto.rows.length;
                    const cx = padL + idx * slotW + slotW / 2;
                    const cy = padT + plotH * (1 - row.cumPct / 100);
                    return `${cx},${cy}`;
                  })
                  .join(" ")}
              />
              {pareto.rows.map((row, idx) => {
                const slotW = plotW / pareto.rows.length;
                const cx = padL + idx * slotW + slotW / 2;
                const cy = padT + plotH * (1 - row.cumPct / 100);
                return (
                  <circle
                    key={`pt-${row.type}`}
                    cx={cx}
                    cy={cy}
                    r={3.5}
                    fill="#F59E0B"
                    stroke="#0B0F14"
                    strokeWidth={1.5}
                  />
                );
              })}
            </svg>
          )}
        </div>

        {/* Right: SPC c-Chart */}
        <div className="rounded-md border border-[#232D3B] bg-[#0B0F14] p-3">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wider text-[#E6EDF6]">
                SPC Control Chart (Defects / Board)
              </h3>
              <p className="font-mono-tech text-[11px] text-[#8B9BB0]">
                CL (c̄): <span className="text-emerald-300">{spc.cBar.toFixed(2)}</span> · UCL:{" "}
                <span className="text-red-300">{spc.ucl.toFixed(2)}</span> · LCL:{" "}
                <span className="text-sky-300">{spc.lcl.toFixed(2)}</span>
              </p>
            </div>
            {hoveredIdx !== null && points[hoveredIdx] && (
              <span className="rounded border border-[#232D3B] bg-[#131922] px-2 py-0.5 font-mono-tech text-[10px] text-[#E6EDF6]">
                {points[hoveredIdx].label}: {points[hoveredIdx].defectCount} defects
              </span>
            )}
          </div>

          {points.length === 0 ? (
            <div className="flex h-[210px] items-center justify-center text-xs text-[#8B9BB0]">
              Scan boards (or load the Sample 12-Board Run) to monitor SPC drift.
            </div>
          ) : (
            <svg viewBox={`0 0 ${chartW} ${chartH}`} className="w-full overflow-visible">
              {/* Y grid */}
              {[0, 0.25, 0.5, 0.75, 1].map((t) => {
                const y = padT + plotH * (1 - t);
                return (
                  <g key={t}>
                    <line
                      x1={padL}
                      y1={y}
                      x2={padL + plotW}
                      y2={y}
                      stroke="#1C2532"
                      strokeDasharray="2 3"
                    />
                    <text
                      x={padL - 6}
                      y={y + 3}
                      textAnchor="end"
                      className="fill-[#64748B] font-mono-tech text-[9px]"
                    >
                      {(spc.yMax * t).toFixed(1)}
                    </text>
                  </g>
                );
              })}

              {/* UCL, CL, LCL */}
              {[
                { val: spc.ucl, color: "#EF4444", label: "UCL" },
                { val: spc.cBar, color: "#10B981", label: "CL" },
                { val: spc.lcl, color: "#38BDF8", label: "LCL" },
              ].map((line) => {
                const y = padT + plotH * (1 - Math.min(1, line.val / spc.yMax));
                return (
                  <g key={line.label}>
                    <line
                      x1={padL}
                      y1={y}
                      x2={padL + plotW}
                      y2={y}
                      stroke={line.color}
                      strokeWidth={1.2}
                      strokeDasharray="4 4"
                    />
                    <text
                      x={padL + plotW + 5}
                      y={y + 3}
                      className="font-mono-tech text-[9px]"
                      fill={line.color}
                    >
                      {line.label}
                    </text>
                  </g>
                );
              })}

              {/* Series polyline */}
              {points.length > 1 && (
                <polyline
                  fill="none"
                  stroke="#94A3B8"
                  strokeWidth={1.8}
                  points={points
                    .map((pt, i) => {
                      const x =
                        points.length === 1
                          ? padL + plotW / 2
                          : padL + (i / (points.length - 1)) * plotW;
                      const y =
                        padT + plotH * (1 - pt.defectCount / spc.yMax);
                      return `${x},${y}`;
                    })
                    .join(" ")}
                />
              )}

              {/* Points */}
              {points.map((pt, i) => {
                const x =
                  points.length === 1
                    ? padL + plotW / 2
                    : padL + (i / (points.length - 1)) * plotW;
                const y = padT + plotH * (1 - pt.defectCount / spc.yMax);
                const isOoc = spc.outOfControlIndices.has(i);
                const isDrift = spc.driftIndices.has(i);
                const fill = isOoc
                  ? "#EF4444"
                  : isDrift
                    ? "#F59E0B"
                    : "#10B981";

                return (
                  <g
                    key={pt.label}
                    onMouseEnter={() => setHoveredIdx(i)}
                    onMouseLeave={() => setHoveredIdx(null)}
                    className="cursor-pointer"
                  >
                    <circle
                      cx={x}
                      cy={y}
                      r={isOoc || hoveredIdx === i ? 5 : 3.8}
                      fill={fill}
                      stroke="#0B0F14"
                      strokeWidth={1.5}
                    />
                    <text
                      x={x}
                      y={padT + plotH + 15}
                      textAnchor="middle"
                      className="fill-[#94A3B8] font-mono-tech text-[9px]"
                    >
                      {pt.label}
                    </text>
                  </g>
                );
              })}
            </svg>
          )}
        </div>
      </div>
    </section>
  );
}
