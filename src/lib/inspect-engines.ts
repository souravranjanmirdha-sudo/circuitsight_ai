import { GoogleGenAI, Type, type Schema } from "@google/genai";
import { executeWithGeminiKeyRotation } from "@/lib/gemini-keys";
import {
  DEFECT_TYPES,
  type AoiEngineId,
  type AoiModelMode,
  type DefectItem,
  type DefectSeverity,
  type DefectType,
  type InspectionResult,
} from "@/lib/aoi-types";

const MODE_FALLBACK_CHAIN: Record<AoiModelMode, string[]> = {
  "aoi-fast": [
    "gemini-3.1-flash-lite",
    "gemini-3.5-flash-lite",
    "gemini-3.8-flash",
    "gemini-4-hydrogen",
  ],
  "aoi-pro": [
    "gemini-4-hydrogen",
    "gemini-3.8-flash",
    "gemini-3.1-flash-lite",
    "gemini-3.5-flash-lite",
  ],
};

function resolveRequestedMode(raw?: string): AoiModelMode {
  if (raw === "aoi-pro" || raw === "gemini-2.5-pro") return "aoi-pro";
  return "aoi-fast";
}

const resolvedModelCache = new Map<AoiModelMode, string>();

function isModelUnavailableOrOverloaded(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const record = err as { status?: unknown; code?: unknown; message?: unknown };
  const status = Number(record.status ?? record.code ?? 0);
  if (status === 404 || status === 503) return true;
  const msg = String(record.message ?? err).toLowerCase();
  return (
    msg.includes("not_found") ||
    msg.includes("no longer available") ||
    msg.includes("high demand") ||
    msg.includes("unavailable")
  );
}

const ALLOWED_SEVERITIES = new Set<DefectSeverity>([
  "Critical",
  "Major",
  "Minor",
]);

const DEFECT_TYPE_SET = new Set<string>(DEFECT_TYPES);

const AOI_SYSTEM_INSTRUCTION = `You are a senior IPC-A-610 Class 3 SMT Automated Optical Inspection (AOI) vision engine analyzing macro PCB photographs.

STEP 1 — MANDATORY PCB VALIDITY CHECK (DO THIS FIRST):
Before checking any defects, verify whether the image actually shows a printed circuit board (PCB / PCBA with solder mask, copper traces, solder pads, or surface-mount electronic components).
If the image does NOT clearly show a PCB (for example: a face, hand, desk, wall, keyboard, earbuds, phone, bottle, paper, blank/dark frame, or any everyday object), IMMEDIATELY return:
- board_status = "INVALID"
- total_defects = 0
- defects = []
- inspection_summary = "Invalid picture — not a PCB board."

STEP 2 — 5-DEFECT SMT OPTICAL AUDIT (ONLY IF VALID PCB):
Your inspection scope is STRICTLY limited to detecting, classifying, and localizing ONLY these 5 primary SMT defect categories:
1. "Solder Bridge": Unwanted solder connection physically bridging two or more adjacent pads, IC gull-wing leads, or neighboring terminations.
2. "Tombstoning": An SMD passive component (resistor/capacitor/inductor) lifted vertically, standing on end, or sharply pitched upward on one end, detached from its opposite pad leaving that pad exposed.
3. "Missing Component": A designated SMD component footprint (two exposed tinned/gold pads inside a silkscreen outline/reference) that is completely unpopulated/empty where a component should be soldered.
4. "Misalignment": An SMD component visibly shifted laterally, skewed, or rotated off its intended solder pads/silkscreen land pattern.
5. "Insufficient Solder": Inadequate solder volume, starved/dry joint, or visible exposed gold/copper pad with missing/incomplete solder fillet wetting at a component termination.

CRITICAL RULES:
- Scan ALL 4 quadrants (top-left, top-right, bottom-left, bottom-right) and EVERY white silkscreen outline / component footprint (U*, R*, RP*, C*, CP*, D*, DP*, L*, FB*).
- For "Missing Component": look carefully for EVERY empty/unpopulated footprint showing bare flat gold, copper, or tinned pad pairs (or multi-pad IC outlines) with NO component body mounted on them. Do NOT stop after 1 or 2 — report ALL visible unpopulated footprints across the entire board.
- STRICT EXCLUSIONS (NEVER FLAG THESE): NEVER place bounding boxes on mounting holes, circular screw pads, fiducial marks, white silkscreen logos/barcodes/QR stickers, or ribbon/FPC connectors (CN*, J*).
- NEVER flag a populated component (dark/black IC package, inductor, resistor, or tan/brown MLCC capacitor) as "Missing Component".
- Return TIGHT, small component-sized normalized [ymin, xmin, ymax, xmax] bounding box coordinates (0..1000) enclosing ONLY the exact defective component or pad pair, and return confidence as an integer percentage from 0 to 100 (for example 95, NOT 0.95).
- If zero defects from the 5 categories are present across a valid PCB board, return an empty defects array, total_defects = 0, and board_status = "PASS".`;

const AOI_RESPONSE_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    board_status: {
      type: Type.STRING,
      enum: ["PASS", "FAIL", "INVALID"],
      description:
        "INVALID if the image is not a printed circuit board, PASS if 0 defects on a valid PCB, otherwise FAIL.",
    },
    total_defects: {
      type: Type.INTEGER,
      description: "Exact integer count of detected defects.",
    },
    inspection_summary: {
      type: Type.STRING,
      description:
        "Concise 1-2 sentence engineering inspection summary of board solder joint and placement quality.",
    },
    defects: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          defect_type: {
            type: Type.STRING,
            enum: [...DEFECT_TYPES],
            description: "Strict classification into one of the 5 primary SMT defects.",
          },
          confidence: {
            type: Type.NUMBER,
            description:
              "Detection confidence as an integer percentage from 0 to 100 (e.g. 96).",
          },
          severity: {
            type: Type.STRING,
            enum: ["Critical", "Major", "Minor"],
          },
          bounding_box: {
            type: Type.ARRAY,
            items: { type: Type.INTEGER },
            minItems: "4",
            maxItems: "4",
            description:
              "Normalized [ymin, xmin, ymax, xmax] bounding box coordinates on a 0-1000 scale.",
          },
          component_ref: {
            type: Type.STRING,
            description:
              "Visible silkscreen reference designator (e.g., R14, C7, U1, D83) or board region.",
          },
          visual_observation: {
            type: Type.STRING,
            description:
              "Concise technical description of the observed solder or placement anomaly.",
          },
          rework_action: {
            type: Type.STRING,
            description:
              "Practical IPC rework/soldering instruction to resolve the defect.",
          },
        },
        required: [
          "defect_type",
          "confidence",
          "severity",
          "bounding_box",
          "component_ref",
          "visual_observation",
          "rework_action",
        ],
      },
    },
  },
  required: [
    "board_status",
    "total_defects",
    "inspection_summary",
    "defects",
  ],
};

export interface YoloPrediction {
  defect_type: string;
  confidence: number;
  bounding_box: [number, number, number, number];
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function normalizeBoundingBox(rawBox: unknown): [number, number, number, number] {
  if (!Array.isArray(rawBox) || rawBox.length !== 4) {
    return [450, 450, 550, 550];
  }
  const nums = rawBox.map((n) => (Number.isFinite(Number(n)) ? Number(n) : 500));
  let ymin = clamp(Math.round(nums[0]), 0, 1000);
  let xmin = clamp(Math.round(nums[1]), 0, 1000);
  let ymax = clamp(Math.round(nums[2]), 0, 1000);
  let xmax = clamp(Math.round(nums[3]), 0, 1000);

  if (ymin > ymax) [ymin, ymax] = [ymax, ymin];
  if (xmin > xmax) [xmin, xmax] = [xmax, xmin];
  if (ymax - ymin < 12) ymax = clamp(ymin + 12, 0, 1000);
  if (xmax - xmin < 12) xmax = clamp(xmin + 12, 0, 1000);

  return [ymin, xmin, ymax, xmax];
}

function sanitizeInspectionResult(raw: unknown): InspectionResult {
  const obj = (raw && typeof raw === "object" ? raw : {}) as Record<
    string,
    unknown
  >;

  const rawDefects = Array.isArray(obj.defects) ? obj.defects : [];
  const defects: DefectItem[] = [];

  for (const item of rawDefects) {
    if (!item || typeof item !== "object") continue;
    const d = item as Record<string, unknown>;
    const rawType = typeof d.defect_type === "string" ? d.defect_type.trim() : "";
    if (!DEFECT_TYPE_SET.has(rawType)) continue;

    const rawSeverity =
      typeof d.severity === "string" &&
        ALLOWED_SEVERITIES.has(d.severity as DefectSeverity)
        ? (d.severity as DefectSeverity)
        : "Major";

    let rawConfidence = Number(d.confidence);
    if (!Number.isFinite(rawConfidence)) rawConfidence = 0;
    if (rawConfidence > 0 && rawConfidence <= 1) {
      rawConfidence = rawConfidence * 100;
    }
    const confidence = clamp(Math.round(rawConfidence), 0, 100);

    defects.push({
      defect_type: rawType as DefectType,
      confidence,
      severity: rawSeverity,
      bounding_box: normalizeBoundingBox(d.bounding_box),
      component_ref:
        typeof d.component_ref === "string" && d.component_ref.trim()
          ? d.component_ref.trim()
          : "Board Region",
      visual_observation:
        typeof d.visual_observation === "string" && d.visual_observation.trim()
          ? d.visual_observation.trim()
          : "Visual SMT anomaly detected at indicated coordinates.",
      rework_action:
        typeof d.rework_action === "string" && d.rework_action.trim()
          ? d.rework_action.trim()
          : "Inspect joint under stereo microscope and rework per IPC-A-610.",
    });
  }

  const rawStatus =
    typeof obj.board_status === "string"
      ? obj.board_status.toUpperCase()
      : "";
  const isInvalidObject = rawStatus === "INVALID";
  const effectiveDefects = isInvalidObject ? [] : defects;
  const totalDefects = effectiveDefects.length;
  const boardStatus: InspectionResult["board_status"] = isInvalidObject
    ? "INVALID"
    : totalDefects === 0
      ? "PASS"
      : "FAIL";
  const summary =
    typeof obj.inspection_summary === "string" && obj.inspection_summary.trim()
      ? obj.inspection_summary.trim()
      : isInvalidObject
        ? "Invalid object detected — not a PCB board. Capture a valid PCB circuit board to inspect."
        : totalDefects === 0
          ? "No primary SMT defects detected across visible solder joints and component footprints."
          : `Detected ${totalDefects} SMT defect${totalDefects === 1 ? "" : "s"} requiring rework before assembly sign-off.`;

  return {
    board_status: boardStatus,
    total_defects: totalDefects,
    inspection_summary: summary,
    defects: effectiveDefects,
  };
}

/**
 * Optional local YOLOv11 pre-screening hook (`YOLO_API_URL`).
 * Expects POST JSON `{ image_base64, mime_type }` and returns `{ predictions: [...] }`.
 */
export async function queryYoloInference(
  base64Data: string,
  mimeType: string,
): Promise<{ used: boolean; predictions: YoloPrediction[]; error?: string }> {
  const yoloUrl = process.env.YOLO_API_URL?.trim();
  if (!yoloUrl) {
    return { used: false, predictions: [] };
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);

  try {
    const res = await fetch(yoloUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ image_base64: base64Data, mime_type: mimeType }),
      signal: controller.signal,
    });

    if (!res.ok) {
      return {
        used: false,
        predictions: [],
        error: `YOLO endpoint returned HTTP ${res.status}`,
      };
    }

    const payload = (await res.json()) as { predictions?: unknown[] };
    const preds: YoloPrediction[] = [];
    if (Array.isArray(payload?.predictions)) {
      for (const p of payload.predictions) {
        if (!p || typeof p !== "object") continue;
        const entry = p as Record<string, unknown>;
        const label =
          typeof entry.defect_type === "string" ? entry.defect_type : "";
        if (!DEFECT_TYPE_SET.has(label)) continue;
        preds.push({
          defect_type: label,
          confidence: clamp(Number(entry.confidence) || 0, 0, 100),
          bounding_box: normalizeBoundingBox(entry.bounding_box),
        });
      }
    }

    return { used: true, predictions: preds };
  } catch (err) {
    return {
      used: false,
      predictions: [],
      error: err instanceof Error ? err.message : "YOLO request failed",
    };
  } finally {
    clearTimeout(timeout);
  }
}

export async function runVisionInspection(params: {
  base64Data: string;
  mimeType: string;
  requestedModel?: string;
  useYolo?: boolean;
}): Promise<{
  result: InspectionResult;
  modelUsed: AoiModelMode;
  engineUsed: AoiEngineId;
  latencyMs: number;
  keySlot: number;
  totalKeys: number;
}> {
  const modeRequested = resolveRequestedMode(params.requestedModel);

  const startedAt = Date.now();

  let yoloHintText = "";
  let engineUsed: AoiEngineId = "vision-ai";

  if (params.useYolo) {
    const yolo = await queryYoloInference(params.base64Data, params.mimeType);
    if (yolo.used) {
      engineUsed = "hybrid-yolo";
      yoloHintText =
        yolo.predictions.length > 0
          ? `\n\nOptional local YOLOv11 pre-detector candidate regions (verify visually and discard false positives): ${JSON.stringify(yolo.predictions)}`
          : "\n\nLocal YOLOv11 pre-detector reported 0 candidate detections; perform an independent full-frame optical scan.";
    }
  }

  const baseChain = MODE_FALLBACK_CHAIN[modeRequested];
  const cached = resolvedModelCache.get(modeRequested);
  const candidateModels = cached
    ? [cached, ...baseChain.filter((m) => m !== cached)]
    : baseChain;

  let responseText = "";
  let keySlot = 1;
  let totalKeys = 1;
  let lastError: unknown;

  for (const candidate of candidateModels) {
    if (modeRequested === "aoi-fast" && Date.now() - startedAt > 25000) {
      break;
    }
    try {
      const execution = await executeWithGeminiKeyRotation(async (apiKey) => {
        const ai = new GoogleGenAI(
          modeRequested === "aoi-fast"
            ? { apiKey, httpOptions: { timeout: 30000 } }
            : { apiKey },
        );
        return ai.models.generateContent({
          model: candidate,
          contents: [
            {
              inlineData: {
                mimeType: params.mimeType,
                data: params.base64Data,
              },
            },
            {
              text: `Inspect this SMT PCB image for the 5 primary solder/placement defects (Solder Bridge, Tombstoning, Missing Component, Misalignment, Insufficient Solder). Return the structured JSON inspection report.${yoloHintText}`,
            },
          ],
          config: {
            systemInstruction: AOI_SYSTEM_INSTRUCTION,
            temperature: 0.1,
            maxOutputTokens: modeRequested === "aoi-fast" ? 2200 : 2800,
            thinkingConfig: {
              thinkingBudget: modeRequested === "aoi-fast" ? 256 : 768,
            },
            responseMimeType: "application/json",
            responseSchema: AOI_RESPONSE_SCHEMA,
          },
        });
      });

      responseText = execution.value.text?.trim() ?? "";
      keySlot = execution.keySlot;
      totalKeys = execution.totalKeys;
      resolvedModelCache.set(modeRequested, candidate);
      break;
    } catch (err) {
      lastError = err;
      if (!isModelUnavailableOrOverloaded(err)) {
        throw err;
      }
      console.warn(
        `[AOI] Vision backend node unavailable/overloaded; failing over to next model.`,
      );
    }
  }

  if (!responseText) {
    if (lastError) throw lastError;
    throw new Error("Vision AI returned an empty inspection response.");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(responseText);
  } catch {
    throw new Error("Vision AI returned malformed JSON outside the schema.");
  }

  const result = sanitizeInspectionResult(parsed);
  const latencyMs = Date.now() - startedAt;

  return {
    result,
    modelUsed: modeRequested,
    engineUsed,
    latencyMs,
    keySlot,
    totalKeys,
  };
}

const PCB_VERIFY_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    is_pcb: {
      type: Type.BOOLEAN,
      description:
        "True ONLY if the image clearly shows a printed circuit board (PCB/PCBA with copper traces, solder pads, or electronic components). False for everything else.",
    },
    reason: {
      type: Type.STRING,
      description: "Short 1-sentence reason identifying the board or non-PCB object.",
    },
  },
  required: ["is_pcb", "reason"],
};

export async function verifyPcbPresence(params: {
  base64Data: string;
  mimeType: string;
}): Promise<{
  result: InspectionResult;
  modelUsed: AoiModelMode;
  engineUsed: AoiEngineId;
  latencyMs: number;
  keySlot: number;
  totalKeys: number;
}> {
  const startedAt = Date.now();
  let responseText = "";
  let keySlot = 1;
  let totalKeys = 1;

  for (const modelName of ["gemini-3.1-flash-lite", "gemini-3.5-flash-lite"]) {
    try {
      const execution = await executeWithGeminiKeyRotation(async (apiKey) => {
        const ai = new GoogleGenAI({ apiKey });
        return ai.models.generateContent({
          model: modelName,
          contents: [
            {
              inlineData: {
                mimeType: params.mimeType,
                data: params.base64Data,
              },
            },
            {
              text: "Is this image an actual printed circuit board (PCB / PCBA)? Answer strictly with is_pcb boolean and a 1-sentence reason.",
            },
          ],
          config: {
            temperature: 0,
            maxOutputTokens: 120,
            thinkingConfig: { thinkingBudget: 0 },
            responseMimeType: "application/json",
            responseSchema: PCB_VERIFY_SCHEMA,
          },
        });
      });
      responseText = execution.value.text?.trim() ?? "{}";
      keySlot = execution.keySlot;
      totalKeys = execution.totalKeys;
      break;
    } catch (err) {
      if (!isModelUnavailableOrOverloaded(err)) {
        throw err;
      }
    }
  }

  const text = responseText || "{}";
  let isPcb = true;
  let reason = "Verified PCB assembly.";
  try {
    const parsed = JSON.parse(text) as { is_pcb?: boolean; reason?: string };
    isPcb = parsed.is_pcb !== false;
    if (typeof parsed.reason === "string" && parsed.reason.trim()) {
      reason = parsed.reason.trim();
    }
  } catch {
    isPcb = true;
  }

  return {
    result: {
      board_status: isPcb ? "PASS" : "INVALID",
      total_defects: 0,
      inspection_summary: isPcb
        ? reason
        : `Invalid object detected — not a PCB board. (${reason})`,
      defects: [],
    },
    modelUsed: "aoi-fast",
    engineUsed: "vision-ai",
    latencyMs: Date.now() - startedAt,
    keySlot,
    totalKeys,
  };
}
