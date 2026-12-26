# OPTIX-AOI — SMT PCB Automated Optical Inspection Console

<p align="center">
  <strong>Full-stack Automated Optical Inspection (AOI) platform combining a 3D interactive PCB hardware showcase with a live 1080p USB Webcam + Google Gemini Vision inspection workstation.</strong>
</p>

<p align="center">
  <a href="https://circuitsight-ai-pink.vercel.app"><strong>Live Demo</strong></a> ·
  <a href="https://circuitsight-ai-pink.vercel.app/inspect"><strong>Inspection Console (/inspect)</strong></a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Next.js-16-000000?style=flat-square&logo=nextdotjs" alt="Next.js" />
  <img src="https://img.shields.io/badge/TypeScript-5-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript" />
  <img src="https://img.shields.io/badge/Three.js-3D_Stage-049EF4?style=flat-square&logo=threedotjs&logoColor=white" alt="Three.js" />
  <img src="https://img.shields.io/badge/Gemini_Vision-AOI_Engine-10B981?style=flat-square&logo=googlegemini&logoColor=white" alt="Gemini Vision" />
  <img src="https://img.shields.io/badge/Deployed-Vercel-000000?style=flat-square&logo=vercel" alt="Vercel" />
</p>

---

## Overview

**OPTIX-AOI** is a browser-first SMT (Surface-Mount Technology) quality-control workstation built for inspecting printed circuit boards (`PCB` / `PCBA`) in real time:

- **3D Hardware Showcase (`/`):** Scroll-driven Three.js stage featuring a solder-mask green (`#0D5C36`) PCB with gold ENIG pads, copper trace planes, silkscreen markings, and 3D SMD packages (`LQFP-48`, `SOIC-8`, `QFN-16`, MLCC capacitors, SMD resistors, crystal oscillator) that assemble and explode on scroll.
- **Live AOI Inspection Workstation (`/inspect`):** Connects directly to any **1080p USB Webcam** in the browser (`navigator.mediaDevices.getUserMedia`)—no external bridge or microcontroller required—and runs structured optical defect detection via `/api/inspect`.

---

## Key Features

| Capability | Description |
| --- | --- |
| **1080p Browser USB Webcam** | Live webcam preview and frame capture directly over HTTPS (`getUserMedia`), with multi-camera switching and optional local `pcb_yolo_simulator.py` support. |
| **Auto-Sharpen & Blur Clearing** | Client-side 3×3 edge-thresholded Unsharp Mask + micro-contrast filter sharpens IC pins, solder fillets, and silkscreen markings immediately on capture, with a one-click toggle. |
| **5-Defect Structured Engine** | Strict JSON Schema output via `@google/genai` supporting **Fast Scan** and **Deep Scan** modes, plus automatic API key rotation. |
| **Non-PCB Invalid Picture Guard** | Automatically flags non-PCB photos (desk, hand, everyday objects) with an **INVALID PICTURE** overlay before running defect localization. |
| **Interactive Defect Canvas** | Zoom/pan viewport with normalized `[ymin, xmin, ymax, xmax]` (`0–1000`) bounding boxes, box visibility toggle, and click-to-highlight rework cards. |
| **Pareto (80/20) & SPC Analytics** | Live **Pareto Chart** for defect prioritization and **SPC `c`-Chart** (`CL`, `UCL`, `LCL`) for detecting out-of-control spikes and process drift across inspected boards. |
| **Sample Presets & QA Export** | Built-in **Load Sample PCB** test boards, drag-and-drop image upload, session inspection log, and one-click **JSON** / **CSV** QA report downloads. |

---

## 5-Defect Classification Scope

| # | Defect Category | Default Severity | Inspection Focus |
| --- | --- | --- | --- |
| 1 | **Solder Bridge** | `Critical` | Unwanted solder shorts bridging adjacent IC gull-wing leads or pads |
| 2 | **Tombstoning** | `Critical` | Passive SMD resistors/capacitors lifted vertically off one landing pad |
| 3 | **Missing Component** | `Critical` | Unpopulated SMD footprints showing bare exposed gold/tinned pads |
| 4 | **Misalignment** | `Major` | Skewed, rotated, or laterally shifted packages outside pad patterns |
| 5 | **Insufficient Solder** | `Major` | Starved/dry solder joints with incomplete fillet wetting |

---

## Tech Stack

- **Frontend:** Next.js 16 (App Router), React, TypeScript, Tailwind CSS, Lucide Icons
- **3D Visualization:** Three.js
- **Vision AI Backend:** `@google/genai` (Next.js Route Handler `/api/inspect`)
- **Image Processing:** HTML5 Canvas (Unsharp Mask sharpening, upload compression)
- **Analytics:** Custom SVG Pareto (80/20) & SPC `c`-chart (`CL` / `UCL` / `LCL`)

---

## Getting Started (Local Development)

### 1. Install Dependencies

```bash
npm install
```

### 2. Configure Environment Variables (`.env.local`)

Create `.env.local` from `.env.example` and add your Google AI Studio API key:

```env
GEMINI_API_KEY=your_google_ai_studio_api_key
# Optional: comma-separated keys for automatic rate-limit rotation
GEMINI_API_KEYS=
# Optional: local YOLOv11 pre-detector endpoint
YOLO_API_URL=
```

> `GEMINI_API_KEY` is read strictly on the server inside `/api/inspect` and is never exposed to the browser.

### 3. Run the Development Server

```bash
npm run dev
```

Open [http://localhost:3000](http://localhost:3000) for the 3D showcase or go directly to [http://localhost:3000/inspect](http://localhost:3000/inspect).

---

## 1080p USB Webcam Bench Setup

1. **Connect the Webcam:** Plug your 1080p USB webcam into your computer, open `/inspect`, grant camera permission in your browser, and select the webcam from the **Source** dropdown. *(Optional: for local OpenCV/YOLOv11m streaming, run `python pcb_yolo_simulator.py` on `http://localhost:8000`.)*
2. **Positioning & Focus (~10–15 cm):** Mount the webcam **~10–15 cm** above the PCB under test and adjust focus until IC pins and silkscreen designators are sharp.
3. **Lighting:** Use diffused overhead or angled desk lighting (~30–45°) over a matte ESD mat to minimize specular glare on solder joints.

---

## Optional YOLOv11 Hybrid Endpoint Contract

If `YOLO_API_URL` is configured (for example `http://127.0.0.1:8000/predict`), toggling **YOLOv11** on `/inspect` sends a `POST` request with:

```json
{
  "image_base64": "<base64>",
  "mime_type": "image/jpeg"
}
```

Expected response format:

```json
{
  "predictions": [
    {
      "defect_type": "Solder Bridge",
      "confidence": 88.5,
      "bounding_box": [410, 520, 465, 590]
    }
  ]
}
```
