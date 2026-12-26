import { NextRequest, NextResponse } from "next/server";
import { getGeminiKeyPoolStatus } from "@/lib/gemini-keys";
import { runVisionInspection, verifyPcbPresence } from "@/lib/inspect-engines";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 45;

const MAX_IMAGE_BYTES = 15 * 1024 * 1024; // 15 MB
const SUPPORTED_MIME_TYPES = new Set([
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
]);

export async function GET() {
  const pool = getGeminiKeyPoolStatus();
  return NextResponse.json({
    status: "ok",
    engineConfigured: pool.configured,
    nodeCount: pool.keyCount,
    activeNode: pool.activeKeySlot,
    yoloConfigured: Boolean(process.env.YOLO_API_URL?.trim()),
    supportedModes: ["aoi-fast", "aoi-pro"],
  });
}

function parseDataUrl(input: string): { mimeType: string; base64Data: string } | null {
  const match = input.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
  if (!match) return null;
  return {
    mimeType: match[1].toLowerCase(),
    base64Data: match[2],
  };
}

export async function POST(request: NextRequest) {
  try {
    let base64Data = "";
    let mimeType = "image/jpeg";
    let requestedModel: string | undefined;
    let useYolo = false;
    let verifyOnly = false;

    const contentType = request.headers.get("content-type") ?? "";

    if (contentType.includes("multipart/form-data")) {
      const formData = await request.formData();
      const file = formData.get("image");
      requestedModel =
        typeof formData.get("model") === "string"
          ? String(formData.get("model"))
          : undefined;
      useYolo = formData.get("useYolo") === "true";
      verifyOnly = formData.get("verifyOnly") === "true";

      if (!(file instanceof File)) {
        return NextResponse.json(
          { error: "Missing 'image' file field in multipart form upload." },
          { status: 400 },
        );
      }
      if (file.size === 0 || file.size > MAX_IMAGE_BYTES) {
        return NextResponse.json(
          { error: "Image must be non-empty and under 15 MB." },
          { status: 400 },
        );
      }

      mimeType = file.type ? file.type.toLowerCase() : "image/jpeg";
      const buf = Buffer.from(await file.arrayBuffer());
      base64Data = buf.toString("base64");
    } else {
      const body = (await request.json()) as {
        image?: string;
        mimeType?: string;
        model?: string;
        useYolo?: boolean;
        verifyOnly?: boolean;
      };

      requestedModel = body.model;
      useYolo = Boolean(body.useYolo);
      verifyOnly = Boolean(body.verifyOnly);

      if (!body.image || typeof body.image !== "string") {
        return NextResponse.json(
          { error: "Missing base64 'image' payload." },
          { status: 400 },
        );
      }

      const parsedDataUrl = parseDataUrl(body.image);
      if (parsedDataUrl) {
        mimeType = parsedDataUrl.mimeType;
        base64Data = parsedDataUrl.base64Data;
      } else {
        base64Data = body.image;
        mimeType = (body.mimeType ?? "image/jpeg").toLowerCase();
      }
    }

    if (mimeType === "image/jpg") mimeType = "image/jpeg";
    if (!SUPPORTED_MIME_TYPES.has(mimeType)) {
      return NextResponse.json(
        {
          error: `Unsupported image type '${mimeType}'. Use JPG, PNG, or WebP.`,
        },
        { status: 400 },
      );
    }

    const estimatedBytes = Math.floor((base64Data.length * 3) / 4);
    if (estimatedBytes < 100 || estimatedBytes > MAX_IMAGE_BYTES) {
      return NextResponse.json(
        { error: "Decoded image payload is empty or exceeds 15 MB limit." },
        { status: 400 },
      );
    }

    const {
      result,
      modelUsed,
      engineUsed,
      latencyMs,
      keySlot,
      totalKeys,
    } = verifyOnly
      ? await verifyPcbPresence({ base64Data, mimeType })
      : await runVisionInspection({
          base64Data,
          mimeType,
          requestedModel,
          useYolo,
        });

    return NextResponse.json(result, {
      status: 200,
      headers: {
        "X-AOI-Model": modelUsed,
        "X-AOI-Engine": engineUsed,
        "X-AOI-Latency-Ms": String(latencyMs),
        "X-AOI-Node-Slot": `${keySlot}/${totalKeys}`,
      },
    });
  } catch (err) {
    const rawMessage =
      err instanceof Error ? err.message : "Unexpected inspection error.";
    const isMissingConfig = rawMessage.includes("not configured");
    const safeMessage = /gemini|generativelanguage|google/i.test(rawMessage)
      ? "Vision AI inspection engine is temporarily busy or unavailable. Please retry."
      : rawMessage;
    return NextResponse.json(
      { error: safeMessage },
      { status: isMissingConfig ? 503 : 500 },
    );
  }
}
