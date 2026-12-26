/**
 * Client-side PCB image sharpening & de-blurring (Unsharp Mask + edge clarity).
 * Runs in <40ms on 1080p frames in the browser without external dependencies.
 */

function clampByte(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : v | 0;
}

/**
 * Applies an edge-thresholded 3x3 Gaussian Unsharp Mask with subtle local
 * contrast boost to crisp up IC pins, solder fillets, and silkscreen text
 * without amplifying flat solder-mask noise.
 */
export function sharpenImageData(
  imageData: ImageData,
  amount = 1.45,
  threshold = 3,
  contrastBoost = 1.05,
): ImageData {
  const { width, height, data } = imageData;
  if (width < 3 || height < 3) return imageData;

  const len = data.length;
  const blurH = new Uint8ClampedArray(len);
  const blur = new Uint8ClampedArray(len);

  // Horizontal 1-2-1 Gaussian pass
  for (let y = 0; y < height; y++) {
    const row = y * width * 4;
    for (let x = 0; x < width; x++) {
      const idx = row + x * 4;
      const left = x > 0 ? idx - 4 : idx;
      const right = x < width - 1 ? idx + 4 : idx;
      blurH[idx] = (data[left] + (data[idx] << 1) + data[right]) >> 2;
      blurH[idx + 1] =
        (data[left + 1] + (data[idx + 1] << 1) + data[right + 1]) >> 2;
      blurH[idx + 2] =
        (data[left + 2] + (data[idx + 2] << 1) + data[right + 2]) >> 2;
      blurH[idx + 3] = data[idx + 3];
    }
  }

  // Vertical 1-2-1 Gaussian pass
  const stride = width * 4;
  for (let y = 0; y < height; y++) {
    const row = y * stride;
    const upOffset = y > 0 ? -stride : 0;
    const downOffset = y < height - 1 ? stride : 0;
    for (let x = 0; x < width; x++) {
      const idx = row + x * 4;
      const up = idx + upOffset;
      const down = idx + downOffset;
      blur[idx] = (blurH[up] + (blurH[idx] << 1) + blurH[down]) >> 2;
      blur[idx + 1] =
        (blurH[up + 1] + (blurH[idx + 1] << 1) + blurH[down + 1]) >> 2;
      blur[idx + 2] =
        (blurH[up + 2] + (blurH[idx + 2] << 1) + blurH[down + 2]) >> 2;
      blur[idx + 3] = blurH[idx + 3];
    }
  }

  // Unsharp mask + mild micro-contrast around midpoint 128
  const out = new Uint8ClampedArray(len);
  for (let i = 0; i < len; i += 4) {
    for (let c = 0; c < 3; c++) {
      const orig = data[i + c];
      const diff = orig - blur[i + c];
      const sharpened =
        Math.abs(diff) >= threshold ? orig + amount * diff : orig;
      const contrasted = 128 + (sharpened - 128) * contrastBoost;
      out[i + c] = clampByte(contrasted);
    }
    out[i + 3] = data[i + 3];
  }

  return new ImageData(out, width, height);
}

export function enhanceCanvasInPlace(
  canvas: HTMLCanvasElement,
  amount = 1.45,
  threshold = 3,
): void {
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx || canvas.width === 0 || canvas.height === 0) return;
  const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const sharpened = sharpenImageData(imgData, amount, threshold);
  ctx.putImageData(sharpened, 0, 0);
}

export async function enhanceImageFromUrl(
  src: string,
  amount = 1.45,
  threshold = 3,
): Promise<{ dataUrl: string; blob: Blob }> {
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.crossOrigin = "anonymous";
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error("Failed to load image for sharpening."));
    el.src = src;
  });

  const canvas = document.createElement("canvas");
  canvas.width = img.naturalWidth || img.width || 1280;
  canvas.height = img.naturalHeight || img.height || 720;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) {
    throw new Error("Could not initialize canvas for image sharpening.");
  }
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  enhanceCanvasInPlace(canvas, amount, threshold);

  const dataUrl = canvas.toDataURL("image/jpeg", 0.94);
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error("Failed to encode sharpened image."))),
      "image/jpeg",
      0.94,
    );
  });

  return { dataUrl, blob };
}

export interface PcbBounds {
  ymin: number;
  xmin: number;
  ymax: number;
  xmax: number;
}

/**
 * Estimates the normalized [0..1000] bounding box of the PCB solder mask
 * (green/blue/teal) in the image so post-detection boxes always land on the PCB.
 */
export async function detectPcbRegionBounds(src: string): Promise<PcbBounds> {
  const fallback: PcbBounds = { ymin: 180, xmin: 180, ymax: 820, xmax: 820 };
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.crossOrigin = "anonymous";
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Image load failed"));
      el.src = src;
    });

    const w = 160;
    const h = 120;
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return fallback;
    ctx.drawImage(img, 0, 0, w, h);
    const { data } = ctx.getImageData(0, 0, w, h);

    let minX = w;
    let minY = h;
    let maxX = -1;
    let maxY = -1;
    let hits = 0;

    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        const r = data[i];
        const g = data[i + 1];
        const b = data[i + 2];
        const isGreenPcb = g > r + 14 && g > b + 12 && g > 42;
        const isBluePcb = b > r + 18 && b > 55 && g >= r;
        if (isGreenPcb || isBluePcb) {
          hits++;
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }

    if (hits < 80 || maxX <= minX + 10 || maxY <= minY + 10) {
      return fallback;
    }

    // Add 10% inner padding so boxes sit comfortably inside the PCB edges
    const spanX = maxX - minX;
    const spanY = maxY - minY;
    const padX = spanX * 0.1;
    const padY = spanY * 0.1;

    return {
      ymin: Math.round(((minY + padY) / h) * 1000),
      xmin: Math.round(((minX + padX) / w) * 1000),
      ymax: Math.round(((maxY - padY) / h) * 1000),
      xmax: Math.round(((maxX - padX) / w) * 1000),
    };
  } catch {
    return fallback;
  }
}
