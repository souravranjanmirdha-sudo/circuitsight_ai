# OPTIX-AOI — SMT PCB Automated Optical Inspection Console

Full-stack Automated Optical Inspection (AOI) web application combining an interactive scroll-driven 3D PCB hardware showcase (`/`) with a live **1080p USB Webcam** + **Google Gemini Vision API** inspection workstation (`/inspect`).

---

## Features

- **3D Hardware Showcase (`/`):** Interactive scroll-driven Three.js stage featuring a solder-mask green (`#0D5C36`) PCB with gold ENIG pads, copper trace planes, white silkscreen markings, and 3D SMD components (LQFP-48, SOIC-8, QFN-16, MLCC capacitors, SMD resistors, crystal oscillator) that smoothly assemble and explode on scroll.
- **Live AOI Inspection Workstation (`/inspect`):**
  - **1080p USB Webcam Live Feed:** Connect an external 1080p USB webcam directly in the browser (`getUserMedia`, works on Vercel without a local server) or via optional local `pcb_yolo_simulator.py`, with automatic capture sharpening & blur clearing.
  - **Drag-and-Drop / Local Image Upload & Sample PCB Presets:** Instant testing with local JPG/PNG/WebP PCB photos or 3 built-in **"Load Sample PCB"** test presets (*Board #01: Solder Bridge & Tombstoning on R12/U2*, *Board #02: Missing Component & Misalignment on C4/Q1*, and *Board #03: Clean Pass Board*).
  - **5-Defect Structured Output Engine (`/api/inspect`):** Uses `@google/genai` (`gemini-2.5-flash` or `gemini-2.5-pro`) with strict JSON Schema structured outputs restricted exclusively to:
    1. `Solder Bridge`
    2. `Tombstoning`
    3. `Missing Component`
    4. `Misalignment`
    5. `Insufficient Solder`
  - **Interactive Defect Canvas:** Zoom/pan viewport with corner-bracket bounding boxes (`[ymin, xmin, ymax, xmax]` 0–1000 normalized), box visibility toggle, and click-to-pulse defect highlighting synced with diagnostic rework cards.
  - **Modular YOLOv11 Hook:** Set `YOLO_API_URL` in `.env.local` to enable optional local YOLOv11 candidate pre-screening alongside Gemini.
  - **Session QA Log, Pareto & SPC Analytics:** In-session inspection history with **Pareto (80/20)** defect prioritization, **SPC `c`-chart** drift monitoring, and one-click **JSON** / **CSV** QA report downloads.

---

## Setup & Local Development

### 1. Install Dependencies

```bash
npm install
```

### 2. Configure `.env.local`

`.env.local` is pre-created from `.env.example`. Open `.env.local` and paste your Google AI Studio API key:

```env
GEMINI_API_KEY=your_google_ai_studio_api_key
YOLO_API_URL=
```

> `GEMINI_API_KEY` is read strictly on the server inside `/api/inspect` and is never exposed to the browser.

### 3. Run the Application

```bash
npm run dev
```

Open [http://localhost:3000](http://localhost:3000) in your browser (or go straight to [http://localhost:3000/inspect](http://localhost:3000/inspect)).

---

## 1080p USB Webcam Setup

This workstation uses a **1080p External USB Webcam** for live PCB image capture directly in the browser (no extra microcontroller or local bridge required when deployed).

### Bench Setup & Lighting

1. **Connect the Webcam:** Plug your 1080p USB webcam into your computer, open `/inspect`, allow camera permission in your browser, and select the webcam from the **Source** dropdown. *(Optional: for local YOLOv11m OpenCV streaming, you can also run `python pcb_yolo_simulator.py` on `http://localhost:8000`.)*
2. **Positioning & Focus (~10–15 cm):** Mount the 1080p webcam **~10–15 cm** above the PCB under test and adjust focus (or enable autofocus/macro distance) until IC pins and silkscreen markings are sharp.
3. **Lighting:** Use diffused overhead/angled desk illumination (~30–45°) over a matte ESD mat to avoid harsh specular reflections on solder fillets.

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

The backend feeds those candidate regions into Gemini for visual verification while keeping the frontend JSON response contract identical.
