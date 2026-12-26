"""Swarmunity Plugin Backend: 背景壁纸工坊 (wallpaper-studio).

3721-only lightweight FastAPI sub-app mounted at `/api/plugin-api/wallpaper-studio/*`.
Stores configuration (`config.json`) and uploaded wallpapers (`wallpapers/`) inside the
plugin's private data directory (`ctx["plugin_data_dir"]`), never touching 3722 or core files.
"""

from __future__ import annotations

import asyncio
import base64
from datetime import datetime, timezone
from email.parser import BytesParser
from email.policy import default as email_default_policy
import json
import os
from pathlib import Path
import re
import secrets
import threading
from typing import Any
from urllib.parse import unquote, urlparse

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import FileResponse

PLUGIN_ID = "wallpaper-studio"
MAX_UPLOAD_BYTES = 16 * 1024 * 1024  # 16 MB

ALLOWED_EXT_TO_MIME: dict[str, str] = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".gif": "image/gif",
}

SAFE_FILENAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$")

BUILTIN_PRESETS: list[dict[str, Any]] = [
    {
        "id": "deep-sea-stars",
        "name": "深海星澜",
        "subtitle": "静谧深海 · 星云微光",
        "tone": "dark",
        "accent": "#56b4ff",
        "background": (
            "radial-gradient(ellipse 68% 58% at 18% 20%, rgba(56, 189, 248, 0.34) 0%, transparent 62%),"
            "radial-gradient(ellipse 56% 52% at 82% 18%, rgba(99, 102, 241, 0.32) 0%, transparent 60%),"
            "radial-gradient(ellipse 64% 48% at 72% 84%, rgba(20, 184, 166, 0.24) 0%, transparent 62%),"
            "radial-gradient(circle at 38% 66%, rgba(250, 204, 21, 0.10) 0%, transparent 40%),"
            "linear-gradient(140deg, #040915 0%, #09172e 42%, #0b2240 74%, #061020 100%)"
        ),
    },
    {
        "id": "warm-jade-mist",
        "name": "暖玉晨雾",
        "subtitle": "温润青玉 · 晨曦柔雾",
        "tone": "light",
        "accent": "#d99b43",
        "background": (
            "radial-gradient(ellipse 66% 54% at 16% 20%, rgba(247, 204, 134, 0.44) 0%, transparent 62%),"
            "radial-gradient(ellipse 58% 54% at 84% 24%, rgba(125, 198, 178, 0.36) 0%, transparent 64%),"
            "radial-gradient(ellipse 70% 52% at 54% 88%, rgba(226, 190, 152, 0.34) 0%, transparent 66%),"
            "linear-gradient(135deg, #efe7d8 0%, #e4ebe5 46%, #f3ece0 78%, #dde6e0 100%)"
        ),
    },
    {
        "id": "twilight-violet",
        "name": "暮光紫霞",
        "subtitle": "暮色紫韵 · 鎏金晚霞",
        "tone": "dark",
        "accent": "#e879f9",
        "background": (
            "radial-gradient(ellipse 62% 52% at 22% 18%, rgba(244, 114, 182, 0.34) 0%, transparent 62%),"
            "radial-gradient(ellipse 64% 56% at 80% 24%, rgba(168, 85, 247, 0.38) 0%, transparent 62%),"
            "radial-gradient(ellipse 68% 48% at 52% 88%, rgba(251, 146, 60, 0.28) 0%, transparent 64%),"
            "linear-gradient(145deg, #12081f 0%, #24113a 42%, #331942 74%, #180b24 100%)"
        ),
    },
    {
        "id": "bamboo-shadow",
        "name": "竹林暗香",
        "subtitle": "幽篁翠影 · 墨韵清风",
        "tone": "dark",
        "accent": "#34d399",
        "background": (
            "radial-gradient(ellipse 60% 56% at 20% 24%, rgba(52, 211, 153, 0.28) 0%, transparent 64%),"
            "radial-gradient(ellipse 58% 52% at 80% 74%, rgba(16, 185, 129, 0.24) 0%, transparent 62%),"
            "radial-gradient(ellipse 52% 46% at 72% 16%, rgba(217, 178, 102, 0.16) 0%, transparent 58%),"
            "linear-gradient(148deg, #061310 0%, #0c241d 46%, #102e25 76%, #071612 100%)"
        ),
    },
    {
        "id": "aurora-pine",
        "name": "极光松影",
        "subtitle": "极地翠幕 · 霜林星夜",
        "tone": "dark",
        "accent": "#2dd4bf",
        "background": (
            "radial-gradient(ellipse 84% 42% at 32% 16%, rgba(45, 212, 191, 0.38) 0%, transparent 64%),"
            "radial-gradient(ellipse 72% 40% at 74% 28%, rgba(56, 189, 248, 0.30) 0%, transparent 62%),"
            "radial-gradient(ellipse 58% 44% at 56% 10%, rgba(167, 139, 250, 0.26) 0%, transparent 60%),"
            "radial-gradient(ellipse 90% 42% at 50% 94%, rgba(6, 78, 59, 0.42) 0%, transparent 68%),"
            "linear-gradient(160deg, #040d14 0%, #071e26 48%, #0a1f24 78%, #040b10 100%)"
        ),
    },
    {
        "id": "cyber-midnight",
        "name": "赛博午夜",
        "subtitle": "电弧霓虹 · 暗夜流光",
        "tone": "dark",
        "accent": "#38bdf8",
        "background": (
            "radial-gradient(ellipse 56% 48% at 16% 80%, rgba(236, 72, 153, 0.34) 0%, transparent 62%),"
            "radial-gradient(ellipse 60% 52% at 86% 22%, rgba(34, 211, 238, 0.34) 0%, transparent 60%),"
            "radial-gradient(ellipse 52% 48% at 50% 50%, rgba(99, 102, 241, 0.24) 0%, transparent 62%),"
            "linear-gradient(135deg, #070712 0%, #101028 45%, #160c28 76%, #070812 100%)"
        ),
    },
]

PRESET_IDS = {p["id"] for p in BUILTIN_PRESETS}

DEFAULT_CONFIG: dict[str, Any] = {
    "source_type": "none",  # "none" | "preset" | "uploaded" | "url"
    "preset_id": "deep-sea-stars",
    "uploaded_file": "",
    "custom_url": "",
    "fit": "cover",  # "cover" | "contain"
    "scrim_opacity": 0.32,  # 0.0 ~ 0.9
    "blur_px": 2,  # 0 ~ 24
    "card_glass": 0.52,  # 0.0 ~ 1.0
    "brightness": 0.92,  # 0.4 ~ 1.3
    "hide_in_undercover": True,
}


def _clamp_float(val: Any, lo: float, hi: float, default: float, ndigits: int = 2) -> float:
    try:
        num = float(val)
    except (TypeError, ValueError):
        return default
    if num != num:  # NaN
        return default
    return round(max(lo, min(hi, num)), ndigits)


def _clamp_int(val: Any, lo: int, hi: int, default: int) -> int:
    try:
        num = int(round(float(val)))
    except (TypeError, ValueError):
        return default
    return max(lo, min(hi, num))


def _coerce_bool(val: Any, default: bool) -> bool:
    if isinstance(val, bool):
        return val
    if isinstance(val, (int, float)):
        return bool(val)
    if isinstance(val, str):
        low = val.strip().lower()
        if low in ("1", "true", "yes", "on"):
            return True
        if low in ("0", "false", "no", "off"):
            return False
    return default


def _validate_http_url(raw: Any) -> str:
    url = str(raw or "").strip()
    if not url:
        return ""
    if len(url) > 2048:
        raise ValueError("图片链接过长（上限 2048 字符）")
    parsed = urlparse(url)
    if parsed.scheme.lower() not in ("http", "https") or not parsed.netloc:
        raise ValueError("网络图片 URL 必须以 http:// 或 https:// 开头")
    return url


def _detect_image_ext(data: bytes) -> tuple[str, str] | None:
    """Detect real image format from magic bytes; returns (ext, mime) or None."""
    if len(data) < 12:
        return None
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return ".png", "image/png"
    if data.startswith(b"\xff\xd8\xff"):
        return ".jpg", "image/jpeg"
    if data.startswith((b"GIF87a", b"GIF89a")):
        return ".gif", "image/gif"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return ".webp", "image/webp"
    return None


def _sanitize_upload_filename(orig_name: str, canonical_ext: str) -> str:
    raw = unquote(str(orig_name or "").strip()).replace("\\", "/")
    base = raw.rsplit("/", 1)[-1]
    stem = Path(base).stem if base else "wallpaper"
    ascii_stem = re.sub(r"[^A-Za-z0-9_-]+", "_", stem).strip("._-")[:32]
    if not ascii_stem:
        ascii_stem = "wallpaper"
    stamp = datetime.now(timezone.utc).strftime("%Y%m%d_%H%M%S")
    rand = secrets.token_hex(3)
    return f"wp_{stamp}_{rand}_{ascii_stem}{canonical_ext}"


def _parse_multipart_file(content_type: str, body: bytes) -> tuple[str, bytes] | None:
    """Zero-dependency multipart/form-data file extractor using Python stdlib email parser."""
    header_bytes = (
        f"Content-Type: {content_type}\r\n"
        f"MIME-Version: 1.0\r\n\r\n"
    ).encode("utf-8", errors="replace")
    msg = BytesParser(policy=email_default_policy).parsebytes(header_bytes + body)
    if not msg.is_multipart():
        return None
    for part in msg.iter_parts():
        disp = part.get_content_disposition()
        if disp != "form-data":
            continue
        fname = part.get_filename()
        name = part.get_param("name", header="content-disposition")
        if fname or name == "file":
            payload = part.get_payload(decode=True) or b""
            return str(fname or "wallpaper.png"), payload
    return None


class WallpaperStudioStore:
    """Thread-safe configuration & wallpaper library store inside plugin private data dir."""

    def __init__(self, plugin_data_dir: Path) -> None:
        self._dir = plugin_data_dir.resolve()
        self._dir.mkdir(parents=True, exist_ok=True)
        self._config_path = self._dir / "config.json"
        self._wallpapers_dir = self._dir / "wallpapers"
        self._wallpapers_dir.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()
        self._config = self._load_config()

    def _normalize_config(self, raw: dict[str, Any] | None) -> dict[str, Any]:
        src = raw if isinstance(raw, dict) else {}
        cfg = dict(DEFAULT_CONFIG)

        source_type = str(src.get("source_type") or src.get("mode") or cfg["source_type"]).strip().lower()
        if source_type not in ("none", "preset", "uploaded", "url"):
            source_type = "none"
        cfg["source_type"] = source_type

        preset_id = str(src.get("preset_id") or cfg["preset_id"]).strip()
        if preset_id not in PRESET_IDS:
            preset_id = DEFAULT_CONFIG["preset_id"]
        cfg["preset_id"] = preset_id

        uploaded_file = str(src.get("uploaded_file") or "").strip()
        if uploaded_file and self._resolve_wallpaper_path(uploaded_file) is None:
            uploaded_file = ""
        cfg["uploaded_file"] = uploaded_file

        custom_url = str(src.get("custom_url") or "").strip()
        if custom_url:
            try:
                custom_url = _validate_http_url(custom_url)
            except ValueError:
                custom_url = ""
        cfg["custom_url"] = custom_url

        # Fallback cleanly if selected source lacks a valid target
        if cfg["source_type"] == "uploaded" and not cfg["uploaded_file"]:
            cfg["source_type"] = "none"
        elif cfg["source_type"] == "url" and not cfg["custom_url"]:
            cfg["source_type"] = "none"

        fit = str(src.get("fit") or cfg["fit"]).strip().lower()
        cfg["fit"] = fit if fit in ("cover", "contain") else "cover"
        cfg["scrim_opacity"] = _clamp_float(src.get("scrim_opacity"), 0.0, 0.9, DEFAULT_CONFIG["scrim_opacity"], 2)
        cfg["blur_px"] = _clamp_int(src.get("blur_px"), 0, 24, DEFAULT_CONFIG["blur_px"])
        cfg["card_glass"] = _clamp_float(src.get("card_glass"), 0.0, 1.0, DEFAULT_CONFIG["card_glass"], 2)
        cfg["brightness"] = _clamp_float(src.get("brightness"), 0.4, 1.3, DEFAULT_CONFIG["brightness"], 2)
        cfg["hide_in_undercover"] = _coerce_bool(src.get("hide_in_undercover"), DEFAULT_CONFIG["hide_in_undercover"])
        return cfg

    def _load_config(self) -> dict[str, Any]:
        if not self._config_path.is_file():
            return dict(DEFAULT_CONFIG)
        try:
            raw = json.loads(self._config_path.read_text(encoding="utf-8"))
        except Exception:
            return dict(DEFAULT_CONFIG)
        return self._normalize_config(raw)

    def _save_config_locked(self) -> None:
        self._dir.mkdir(parents=True, exist_ok=True)
        tmp = self._config_path.with_suffix(".tmp")
        tmp.write_text(json.dumps(self._config, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        os.replace(tmp, self._config_path)

    def _resolve_wallpaper_path(self, filename: str) -> Path | None:
        clean = str(filename or "").strip()
        if not clean or "/" in clean or "\\" in clean or ".." in clean:
            return None
        if not SAFE_FILENAME_RE.match(clean):
            return None
        ext = Path(clean).suffix.lower()
        if ext not in ALLOWED_EXT_TO_MIME:
            return None
        base = self._wallpapers_dir.resolve()
        target = (base / clean).resolve()
        if target.parent != base or not target.is_file():
            return None
        return target

    def list_wallpapers(self) -> list[dict[str, Any]]:
        with self._lock:
            items: list[dict[str, Any]] = []
            if not self._wallpapers_dir.is_dir():
                return items
            for p in self._wallpapers_dir.iterdir():
                if not p.is_file():
                    continue
                if not SAFE_FILENAME_RE.match(p.name):
                    continue
                ext = p.suffix.lower()
                mime = ALLOWED_EXT_TO_MIME.get(ext)
                if not mime:
                    continue
                try:
                    st = p.stat()
                except OSError:
                    continue
                items.append(
                    {
                        "filename": p.name,
                        "size": int(st.st_size),
                        "mime": mime,
                        "ext": ext.lstrip("."),
                        "is_animated": ext in (".gif", ".webp"),
                        "url": f"/api/plugin-api/{PLUGIN_ID}/file/{p.name}",
                        "created_at": datetime.fromtimestamp(st.st_mtime, tz=timezone.utc).isoformat().replace("+00:00", "Z"),
                        "_mtime": st.st_mtime,
                    }
                )
            items.sort(key=lambda x: x["_mtime"], reverse=True)
            for it in items:
                it.pop("_mtime", None)
            return items

    def get_state(self) -> dict[str, Any]:
        with self._lock:
            # Ensure uploaded_file still exists on disk
            if self._config.get("source_type") == "uploaded":
                uf = self._config.get("uploaded_file") or ""
                if not uf or self._resolve_wallpaper_path(uf) is None:
                    self._config["source_type"] = "none"
                    self._config["uploaded_file"] = ""
                    self._save_config_locked()
            cfg = dict(self._config)
            wallpapers = self.list_wallpapers()
            return {
                "ok": True,
                "config": cfg,
                "presets": BUILTIN_PRESETS,
                "wallpapers": wallpapers,
            }

    def patch_config(self, patch: dict[str, Any]) -> dict[str, Any]:
        if not isinstance(patch, dict):
            raise ValueError("请求体必须是 JSON 对象")
        with self._lock:
            merged = dict(self._config)
            if "mode" in patch and "source_type" not in patch:
                patch = {**patch, "source_type": patch["mode"]}

            if "source_type" in patch:
                st = str(patch["source_type"] or "").strip().lower()
                if st not in ("none", "preset", "uploaded", "url"):
                    raise ValueError("source_type 仅支持 none / preset / uploaded / url")
                merged["source_type"] = st

            if "preset_id" in patch:
                pid = str(patch["preset_id"] or "").strip()
                if pid not in PRESET_IDS:
                    raise ValueError(f"未知的内置预设：{pid}")
                merged["preset_id"] = pid

            if "uploaded_file" in patch:
                uf = str(patch["uploaded_file"] or "").strip()
                if uf and self._resolve_wallpaper_path(uf) is None:
                    raise ValueError(f"未找到已上传壁纸：{uf}")
                merged["uploaded_file"] = uf

            if "custom_url" in patch:
                merged["custom_url"] = _validate_http_url(patch["custom_url"])

            if "fit" in patch:
                fit = str(patch["fit"] or "").strip().lower()
                if fit not in ("cover", "contain"):
                    raise ValueError("fit 仅支持 cover / contain")
                merged["fit"] = fit

            if "scrim_opacity" in patch:
                merged["scrim_opacity"] = _clamp_float(patch["scrim_opacity"], 0.0, 0.9, merged["scrim_opacity"], 2)
            if "blur_px" in patch:
                merged["blur_px"] = _clamp_int(patch["blur_px"], 0, 24, merged["blur_px"])
            if "card_glass" in patch:
                merged["card_glass"] = _clamp_float(patch["card_glass"], 0.0, 1.0, merged["card_glass"], 2)
            if "brightness" in patch:
                merged["brightness"] = _clamp_float(patch["brightness"], 0.4, 1.3, merged["brightness"], 2)
            if "hide_in_undercover" in patch:
                merged["hide_in_undercover"] = _coerce_bool(patch["hide_in_undercover"], merged["hide_in_undercover"])

            if merged["source_type"] == "uploaded" and not merged["uploaded_file"]:
                raise ValueError("启用本地壁纸时必须指定有效的 uploaded_file")
            if merged["source_type"] == "url" and not merged["custom_url"]:
                raise ValueError("启用网络图片时必须提供有效的 http(s) custom_url")

            self._config = merged
            self._save_config_locked()
            return self.get_state()

    def save_upload(self, orig_filename: str, data: bytes, auto_apply: bool = False) -> dict[str, Any]:
        if not data:
            raise ValueError("上传的文件为空")
        if len(data) > MAX_UPLOAD_BYTES:
            raise ValueError("壁纸文件超过 16MB 上限")
        detected = _detect_image_ext(data)
        if detected is None:
            raise ValueError("仅支持 PNG / JPG / JPEG / WEBP / GIF 格式的真实图片文件")
        canonical_ext, mime = detected
        safe_name = _sanitize_upload_filename(orig_filename, canonical_ext)
        with self._lock:
            self._wallpapers_dir.mkdir(parents=True, exist_ok=True)
            dest = self._wallpapers_dir / safe_name
            tmp = dest.with_suffix(dest.suffix + ".tmp")
            tmp.write_bytes(data)
            os.replace(tmp, dest)
            if auto_apply:
                self._config["source_type"] = "uploaded"
                self._config["uploaded_file"] = safe_name
                self._save_config_locked()
            file_info = {
                "filename": safe_name,
                "size": len(data),
                "mime": mime,
                "ext": canonical_ext.lstrip("."),
                "is_animated": canonical_ext in (".gif", ".webp"),
                "url": f"/api/plugin-api/{PLUGIN_ID}/file/{safe_name}",
            }
            state = self.get_state()
            return {
                "ok": True,
                "file": file_info,
                "url": file_info["url"],
                "config": state["config"],
                "presets": state["presets"],
                "wallpapers": state["wallpapers"],
            }

    def resolve_file_for_serving(self, filename: str) -> tuple[Path, str] | None:
        with self._lock:
            path = self._resolve_wallpaper_path(filename)
            if path is None:
                return None
            mime = ALLOWED_EXT_TO_MIME.get(path.suffix.lower(), "application/octet-stream")
            return path, mime

    def delete_file(self, filename: str) -> dict[str, Any]:
        with self._lock:
            path = self._resolve_wallpaper_path(filename)
            if path is None:
                raise FileNotFoundError(f"未找到壁纸文件：{filename}")
            try:
                path.unlink()
            except OSError as exc:
                raise RuntimeError(f"删除壁纸失败：{exc}") from exc
            fell_back = False
            if self._config.get("uploaded_file") == path.name:
                self._config["uploaded_file"] = ""
                if self._config.get("source_type") == "uploaded":
                    self._config["source_type"] = "none"
                    fell_back = True
                self._save_config_locked()
            state = self.get_state()
            return {
                **state,
                "deleted": path.name,
                "fell_back": fell_back,
            }

    def reset_config(self) -> dict[str, Any]:
        with self._lock:
            self._config = dict(DEFAULT_CONFIG)
            self._save_config_locked()
            return self.get_state()


def register(router: APIRouter, ctx: dict[str, Any]) -> None:
    """Mount routes under `/api/plugin-api/wallpaper-studio/*` inside 3721."""
    plugin_data_dir = Path(ctx["plugin_data_dir"])
    store = WallpaperStudioStore(plugin_data_dir)

    @router.get("/config")
    async def get_config():
        return await asyncio.to_thread(store.get_state)

    @router.patch("/config")
    async def patch_config(request: Request):
        try:
            payload = await request.json()
        except Exception as exc:
            raise HTTPException(status_code=400, detail=f"无效的 JSON 请求体：{exc}") from exc
        try:
            return await asyncio.to_thread(store.patch_config, payload)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @router.post("/upload")
    async def upload_wallpaper(request: Request, filename: str = "", auto_apply: bool = False):
        # Fast pre-check on Content-Length to reject oversized uploads early
        cl_raw = request.headers.get("content-length")
        if cl_raw:
            try:
                # Allow slight overhead for multipart headers / base64 JSON envelope
                if int(cl_raw) > int(MAX_UPLOAD_BYTES * 1.45):
                    raise HTTPException(status_code=413, detail="壁纸文件超过 16MB 上限")
            except ValueError:
                pass

        raw_body = await request.body()
        if not raw_body:
            raise HTTPException(status_code=400, detail="未收到上传文件内容")

        ctype = (request.headers.get("content-type") or "").strip()
        ctype_low = ctype.lower()
        orig_name = filename or unquote(request.headers.get("x-filename") or "")
        file_bytes: bytes

        if ctype_low.startswith("multipart/form-data"):
            parsed = await asyncio.to_thread(_parse_multipart_file, ctype, raw_body)
            if parsed is None:
                raise HTTPException(status_code=400, detail="multipart 表单中未找到图片文件字段")
            part_name, file_bytes = parsed
            if not orig_name:
                orig_name = part_name
        elif ctype_low.startswith("application/json"):
            try:
                body_json = json.loads(raw_body.decode("utf-8"))
                b64_str = str(body_json.get("data_base64") or body_json.get("content_base64") or "").strip()
                if "," in b64_str and b64_str.lower().startswith("data:"):
                    b64_str = b64_str.split(",", 1)[1]
                file_bytes = base64.b64decode(b64_str, validate=True)
                if not orig_name:
                    orig_name = str(body_json.get("filename") or "wallpaper.png")
                if "auto_apply" in body_json:
                    auto_apply = _coerce_bool(body_json.get("auto_apply"), auto_apply)
            except Exception as exc:
                raise HTTPException(status_code=400, detail=f"无效的 JSON 上传载荷：{exc}") from exc
        else:
            file_bytes = raw_body
            if not orig_name:
                orig_name = "wallpaper.png"

        if len(file_bytes) > MAX_UPLOAD_BYTES:
            raise HTTPException(status_code=413, detail="壁纸文件超过 16MB 上限")

        try:
            return await asyncio.to_thread(store.save_upload, orig_name, file_bytes, bool(auto_apply))
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @router.get("/file/{filename}")
    async def get_wallpaper_file(filename: str):
        resolved = await asyncio.to_thread(store.resolve_file_for_serving, filename)
        if resolved is None:
            raise HTTPException(status_code=404, detail="壁纸文件不存在")
        path, mime = resolved
        return FileResponse(
            path,
            media_type=mime,
            headers={
                "Cache-Control": "public, max-age=86400",
                "X-Content-Type-Options": "nosniff",
            },
        )

    @router.delete("/file/{filename}")
    async def delete_wallpaper_file(filename: str):
        try:
            return await asyncio.to_thread(store.delete_file, filename)
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except RuntimeError as exc:
            raise HTTPException(status_code=500, detail=str(exc)) from exc

    @router.post("/reset")
    async def reset_wallpaper():
        return await asyncio.to_thread(store.reset_config)
