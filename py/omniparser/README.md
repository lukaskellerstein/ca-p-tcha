# OmniParser — the agent's eyes (Experiment 02)

A small FastAPI wrapper around
[Microsoft OmniParser v2](https://huggingface.co/microsoft/OmniParser-v2.0):
send a screenshot, get back every UI element with a bounding box and a caption,
plus the same screenshot with numbered boxes drawn on it.

**Provenance.** Vendored into ca-p-tcha from the author's own computer-use lesson
(`ai-agents-course/Version_3/9_ai_agent_computer_use/3_server_omniparser`). The
model is Microsoft OmniParser v2 (see the `LICENSE` files under `weights/`); this
directory is only the FastAPI wrapper. It is a standalone local **service**, like
LiteLLM — the Experiment 02 agent calls it over HTTP from `py/perception.py`
(`parse_screen`), never imports it, and its own heavy ML deps (torch, ultralytics,
easyocr, transformers) stay in this sub-project's own `uv` env, not the agent's.

It starts without a `.env` (defaults for `PORT` / `LOG_PATH`) and supports the
**Apple-Silicon GPU** (`cuda → mps → cpu`). It is not an MCP server and does not
need to be: it is a pure function over an image, and it lives next to the GPU.

## Run

```bash
uv sync
uv run server.py            # http://0.0.0.0:8500
```

First start downloads the weights (`icon_detect`, `icon_caption_florence`,
~1 GB) into `weights/`.

Docker (NVIDIA GPU):

```bash
docker build -t my-omniparser-server:0.0.1 .
docker run --name my-omniparser-server -p 8500:8500 --gpus all my-omniparser-server:0.0.1
```

## API

`POST /parse` with `{"base64_image": "<png>"}` →

```json
{
  "som_image_base64": "<png with numbered boxes>",
  "parsed_content_list": [
    {"type": "text", "bbox": [0.012, 0.955, 0.041, 0.978], "interactivity": false, "content": "Recycle Bin"},
    {"type": "icon", "bbox": [0.176, 0.962, 0.190, 0.986], "interactivity": true,  "content": "File Explorer"}
  ],
  "latency": 2.31
}
```

`bbox` is **normalised** `[x0, y0, x1, y1]` (0–1) relative to the image. The
agents multiply by the screen size — which equals the image size, because the
MCP server scales HiDPI captures — to get `mouse_click` coordinates. Element
ids are the list index; the number drawn on the image is the same index.

`GET /healthcheck` → `{"status": "Successful", ...}`.

## Where it runs — and on what

The Version_2 code chose its device as `'cuda' if torch.cuda.is_available()
else 'cpu'`. On a Mac that is silently **CPU**, and it showed: 41 s for one
1329-px screenshot with 137 elements. Apple Silicon has a GPU torch can use
(`torch.backends.mps.is_available()`), so device selection is now
`cuda → mps → cpu` (`util/utils.py: pick_device`), threaded through the three
stages:

| stage | model | Version_2 on a Mac | now |
|---|---|---|---|
| text detection | easyocr | already MPS (its `Reader` checks cuda → mps → cpu itself) | MPS |
| icon detection | YOLO (ultralytics) | CPU — ultralytics uses MPS **only when asked** (`device="mps"`) | MPS |
| icon captions | Florence-2 base | CPU, float32 | MPS, float16 |

Same 2056×1329 screenshot (52 elements), same machine, measured in-process:

```text
cpu run 2: easyocr 0.4s | yolo+florence2+draw 26.3s | total 26.8s -> 52 elements
mps run 1: easyocr 0.4s | yolo+florence2+draw 12.4s | total 12.7s -> 52 elements   (first call: Metal compiles kernels)
mps run 2: easyocr 0.4s | yolo+florence2+draw  2.4s | total  2.8s -> 52 elements
```

So: **~2 s per screenshot** on this MacBook once warm, ~1 s on a 16 GB CUDA
card, ~27–41 s if you let it fall back to CPU. The captions are the same on
both (`'Recycle Bin '`, `'Visual Studo Code '` — Florence-2's own spelling).
`DEVICE=cpu|mps|cuda` in `.env` overrides the choice.

| host | speed | note |
|---|---|---|
| Linux + NVIDIA | ~1 s / screenshot | Docker recipe above, or `uv sync` picks the CUDA wheels |
| macOS (Apple Silicon) | ~2 s / screenshot on MPS (12 s for the very first) | `pyproject.toml` pins the darwin torch wheels, which include MPS |
| Windows | CUDA wheels via `pyproject.toml` | can also run inside the VM if it has a GPU — it usually does not |

The agents keep working when this server is down: they send the model the raw
screenshot with no element list, and say so in the prompt. Grounding gets
noticeably worse without the numbered boxes.
