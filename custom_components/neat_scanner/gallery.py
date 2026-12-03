"""Browse the saved scans, grouped by scan batch, in a sidebar panel."""
from __future__ import annotations

import io
import os
import re
from datetime import datetime, timedelta

import voluptuous as vol
from aiohttp import web

from homeassistant.components import frontend, panel_custom, websocket_api
from homeassistant.components.http import HomeAssistantView, StaticPathConfig
from homeassistant.components.http.auth import async_sign_path
from homeassistant.core import HomeAssistant

from .const import DOMAIN

PANEL_URL = "neat-scans"
STATIC_URL = "/neat_scanner_static"
FILE_URL = "/api/neat_scanner/file"
SIGN_FOR = timedelta(hours=1)
THUMB_MAX = 600
_FLAG = f"{DOMAIN}_gallery"
_NAME = re.compile(
    r"^(?P<prefix>.+?)_(?P<date>\d{8})_(?P<time>\d{6})(?:_p(?P<page>\d+)(?:_(?P<sub>\d+))?)?\.(?P<ext>png|jpe?g|pdf)$",
    re.IGNORECASE,
)
_MIME = {"png": "image/png", "jpg": "image/jpeg", "jpeg": "image/jpeg", "pdf": "application/pdf"}
_thumbs: dict[tuple, bytes] = {}


def list_batches(directory: str) -> list[dict]:
    """Saved scans of ``directory`` grouped by scan (newest first); blocking."""
    batches: dict[str, dict] = {}
    try:
        entries = list(os.scandir(directory))
    except OSError:
        return []
    for item in entries:
        match = _NAME.match(item.name)
        if not match or not item.is_file():
            continue
        key = f"{match['prefix']}_{match['date']}_{match['time']}"
        batch = batches.setdefault(key, {"id": key, "files": []})
        batch["files"].append(
            (int(match["page"] or 0), int(match["sub"] or 0), item.name, match["ext"].lower(), item.stat().st_size)
        )
    result = []
    for key, batch in batches.items():
        first = key.rsplit("_", 2)
        try:
            when = datetime.strptime(f"{first[1]}{first[2]}", "%Y%m%d%H%M%S")
        except ValueError:
            continue
        files = sorted(batch["files"])
        result.append({
            "id": key, "time": when.isoformat(timespec="seconds"),
            "files": [{"name": n, "ext": e, "size": s} for _p, _s, n, e, s in files],
        })
    result.sort(key=lambda b: b["time"], reverse=True)
    return result


def make_thumbnail(path: str, width: int) -> bytes:
    """JPEG thumbnail of an image file, cached in memory; blocking."""
    from PIL import Image

    width = max(60, min(width, THUMB_MAX))
    key = (path, os.path.getmtime(path), width)
    if key not in _thumbs:
        with Image.open(path) as img:
            img = img.convert("L" if img.mode in ("L", "1") else "RGB")
            img.thumbnail((width, width * 3))
            buf = io.BytesIO()
            img.save(buf, "JPEG", quality=70)
        if len(_thumbs) > 400:
            _thumbs.clear()
        _thumbs[key] = buf.getvalue()
    return _thumbs[key]


def _coordinator(hass: HomeAssistant, entry_id: str | None):
    coords = hass.data.get(DOMAIN, {})
    return coords.get(entry_id) or (next(iter(coords.values())) if coords else None)


class NeatFileView(HomeAssistantView):
    """A saved scan or its thumbnail (reached through signed URLs of the panel)."""

    url = FILE_URL + "/{entry_id}/{name}"
    name = "api:neat_scanner:file"

    async def get(self, request: web.Request, entry_id: str, name: str) -> web.StreamResponse:
        hass: HomeAssistant = request.app["hass"]
        coord = hass.data.get(DOMAIN, {}).get(entry_id)
        if coord is None or not _NAME.match(name):
            return web.Response(status=404)
        path = os.path.realpath(os.path.join(coord.save_dir, name))
        if os.path.dirname(path) != os.path.realpath(coord.save_dir) or not os.path.isfile(path):
            return web.Response(status=404)
        ext = name.rsplit(".", 1)[-1].lower()
        if "w" in request.query and ext != "pdf":
            try:
                width = int(request.query["w"])
            except ValueError:
                return web.Response(status=400)
            data = await hass.async_add_executor_job(make_thumbnail, path, width)
            return web.Response(body=data, content_type="image/jpeg", headers={"Cache-Control": "private, max-age=3600"})
        return web.FileResponse(path, headers={"Content-Type": _MIME[ext], "Cache-Control": "private, max-age=3600"})


@websocket_api.websocket_command({
    vol.Required("type"): "neat_scanner/scans",
    vol.Optional("entry_id"): str,
    vol.Optional("offset", default=0): vol.All(int, vol.Range(min=0)),
    vol.Optional("limit", default=20): vol.All(int, vol.Range(min=1, max=100)),
})
@websocket_api.require_admin
@websocket_api.async_response
async def ws_scans(hass: HomeAssistant, connection, msg: dict) -> None:
    coord = _coordinator(hass, msg.get("entry_id"))
    if coord is None:
        connection.send_error(msg["id"], "not_found", "No Neat scanner is set up")
        return
    entry_id = coord.entry.entry_id
    batches = await hass.async_add_executor_job(list_batches, coord.save_dir)
    page = batches[msg["offset"] : msg["offset"] + msg["limit"]]
    for batch in page:
        for f in batch["files"]:
            base = f"{FILE_URL}/{entry_id}/{f['name']}"
            f["url"] = async_sign_path(hass, base, SIGN_FOR)
            f["thumb"] = async_sign_path(hass, base + "?w=320", SIGN_FOR) if f["ext"] != "pdf" else None
    connection.send_result(msg["id"], {
        "entry_id": entry_id, "save_dir": coord.save_dir, "total": len(batches), "batches": page,
        "entries": [{"entry_id": c.entry.entry_id, "title": c.entry.title} for c in hass.data[DOMAIN].values()],
    })


async def async_setup_gallery(hass: HomeAssistant) -> None:
    """Register the file view, the websocket command and the static files once."""
    if hass.data.get(_FLAG):
        return
    hass.data[_FLAG] = True
    hass.http.register_view(NeatFileView())
    websocket_api.async_register_command(hass, ws_scans)
    await hass.http.async_register_static_paths(
        [StaticPathConfig(STATIC_URL, os.path.join(os.path.dirname(__file__), "www"), False)]
    )


async def async_show_panel(hass: HomeAssistant) -> None:
    if PANEL_URL in hass.data.get(frontend.DATA_PANELS, {}):
        return
    await panel_custom.async_register_panel(
        hass, webcomponent_name="neat-scans-panel", frontend_url_path=PANEL_URL,
        module_url=f"{STATIC_URL}/panel.js?v=1", sidebar_title="Scans", sidebar_icon="mdi:file-image-multiple",
        require_admin=True, config={},
    )


def async_hide_panel(hass: HomeAssistant) -> None:
    if PANEL_URL in hass.data.get(frontend.DATA_PANELS, {}):
        frontend.async_remove_panel(hass, PANEL_URL)
