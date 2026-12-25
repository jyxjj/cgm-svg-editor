"""Parse binary CGM into the editor illustration document."""

from __future__ import annotations

import math
import time
from typing import Any

from cgm_codec import ParamReader, Precisions, Reader, maybe_gunzip, read_command, vdc_bytes

_seq = 1


def uid(prefix: str) -> str:
    global _seq
    _seq += 1
    return f"{prefix}-{int(time.time() * 1000):x}-{_seq:x}"


def default_hatch() -> dict[str, Any]:
    return {"index": 1, "angle": 0, "spacing": 2, "cross": False, "color": "#1a1a1a"}


def stroke(color: str, width: float) -> dict[str, Any]:
    return {"color": color, "width": width, "dash": []}


def fill(kind: str = "none", color: str = "#d9e4f2", hatch: dict[str, Any] | None = None) -> dict[str, Any]:
    return {"kind": kind, "color": color, "hatch": hatch or default_hatch()}


def base(kind: str, name: str) -> dict[str, Any]:
    return {
        "id": uid(kind),
        "type": kind,
        "name": name,
        "visible": True,
        "locked": False,
        "rotation": 0,
        "stroke": stroke("#1a1a1a", 0.35),
        "fill": fill(),
        "hotspot": None,
    }


def parse_cgm(data: bytes) -> dict[str, Any]:
    raw = maybe_gunzip(data)
    r = Reader(raw)
    p = Precisions()
    doc: dict[str, Any] = {
        "name": "未命名插图",
        "unit": "mm",
        "width": 200,
        "height": 150,
        "background": "#ffffff",
        "layers": [],
    }
    current_layer = {"id": uid("layer"), "name": "图层 1", "visible": True, "locked": False, "objects": []}
    stack: list[dict[str, Any]] = []
    in_body = False
    extent = {"x1": 0.0, "y1": 0.0, "x2": 32767.0, "y2": 32767.0}
    line_colour = "#000000"
    fill_colour = "#000000"
    text_colour = "#000000"
    line_width = 0.35
    interior = 0
    hatch_index = 1
    edge_visible = True
    char_height = 4.0
    text_align_h = "left"
    text_align_v = "base"
    font_index = 1
    fonts = ["Helvetica"]
    scale_mm = 1.0
    metric = False
    char_rotation = 0.0
    hatch_defs: dict[int, dict[str, Any]] = {}
    in_figure = False
    figure_points: list[tuple[float, float]] = []

    def mapper():
        per = vdc_per_mm(extent, metric, scale_mm)
        min_x = min(extent["x1"], extent["x2"])
        max_y = max(extent["y1"], extent["y2"])
        return lambda pt: {"x": (pt[0] - min_x) / per, "y": (max_y - pt[1]) / per}

    def push(obj: dict[str, Any]) -> None:
        obj["stroke"] = stroke(line_colour, max(line_width, 0.05))
        filled = (
            obj["type"] in ("rectangle", "ellipse")
            or (obj["type"] == "polyline" and obj.get("closed"))
            or (obj["type"] == "path" and any(s.get("type") == "Z" for s in obj.get("segs", [])))
        )
        if filled and interior == 1:
            obj["fill"] = fill("solid", fill_colour)
        elif filled and interior == 3:
            hd = hatch_defs.get(hatch_index, {})
            obj["fill"] = fill(
                "hatch",
                fill_colour,
                {
                    "index": abs(hatch_index) or 1,
                    "angle": hd.get("angle", hatch_angle(hatch_index)),
                    "spacing": hd.get("spacing", 2),
                    "cross": hd.get("cross", abs(hatch_index) in (5, 6)),
                    "color": fill_colour,
                },
            )
        elif obj["type"] != "text":
            obj["fill"] = fill("none")
        if filled and not edge_visible and obj["fill"]["kind"] != "none":
            obj["stroke"]["width"] = 0
        if stack:
            stack[-1]["children"].append(obj)
        else:
            current_layer["objects"].append(obj)

    while r.remaining >= 2:
        cmd = read_command(r)
        if not cmd:
            break
        cls, eid, params = cmd
        pr = ParamReader(params, p)

        if cls == 0 and eid == 1:
            doc["name"] = clean_name(pr.string()) or doc["name"]
        elif cls == 1 and eid == 3:
            p.vdc_type = "real" if pr.enumerated() == 1 else "integer"
        elif cls == 1 and eid == 4:
            p.integer = pr.integer()
        elif cls == 1 and eid == 5:
            mode = pr.enumerated()
            p.real_mode = "float" if mode == 0 else "fixed"
            p.real_whole = pr.integer()
            p.real_frac = pr.integer()
            p.vdc_real_mode = p.real_mode
            p.vdc_real_whole = p.real_whole
            p.vdc_real_frac = p.real_frac
        elif cls == 1 and eid == 6:
            p.index = pr.integer()
        elif cls == 1 and eid == 7:
            p.colour = pr.integer()
        elif cls == 1 and eid == 8:
            p.colour_index = pr.integer()
        elif cls == 1 and eid == 13:
            fonts = []
            while pr.remaining > 0:
                fonts.append(pr.string())
        elif cls == 0 and eid == 3:
            pr.string()
        elif cls == 2 and eid == 1:
            metric = pr.enumerated() == 1
            scale_mm = pr.real()
        elif cls == 2 and eid == 2:
            p.colour_mode = "direct" if pr.enumerated() == 1 else "indexed"
        elif cls == 2 and eid == 6:
            a = pr.point()
            b = pr.point()
            extent = {"x1": a[0], "y1": a[1], "x2": b[0], "y2": b[1]}
        elif cls == 2 and eid == 7:
            doc["background"] = pr.colour()
        elif cls == 2 and eid == 18:
            index = pr.index()
            cross = pr.enumerated() == 1
            dx = pr.vdc()
            dy = pr.vdc()
            pr.vdc()
            pr.vdc()
            duty = abs(pr.vdc())
            per = vdc_per_mm(extent, metric, scale_mm)
            hatch_defs[index] = {
                "angle": math.degrees(math.atan2(-dy, dx)),
                "spacing": max(0.2, duty / per),
                "cross": cross,
            }
        elif cls == 3 and eid == 1:
            p.vdc_integer = pr.integer()
        elif cls == 3 and eid == 2:
            mode = pr.enumerated()
            p.vdc_real_mode = "float" if mode == 0 else "fixed"
            p.vdc_real_whole = pr.integer()
            p.vdc_real_frac = pr.integer()
        elif cls == 5 and eid == 34:
            start = pr.index()
            i = start
            while pr.remaining > 0:
                r8 = pr.data[pr.offset] if p.colour <= 8 else 0
                pr.offset += 1
                g8 = pr.data[pr.offset] if p.colour <= 8 else 0
                pr.offset += 1
                b8 = pr.data[pr.offset] if p.colour <= 8 else 0
                pr.offset += 1
                while len(p.colour_table) <= i:
                    p.colour_table.append((0, 0, 0))
                p.colour_table[i] = (r8, g8, b8)
                i += 1
        elif cls == 0 and eid == 4:
            in_body = True
        elif cls == 0 and eid == 8:
            in_figure = True
            figure_points = []
        elif cls == 0 and eid == 9:
            if len(figure_points) >= 2:
                mp = mapper()
                obj = base("polyline", "多边形")
                obj["points"] = [mp(pt) for pt in figure_points]
                obj["closed"] = True
                push(obj)
            in_figure = False
            figure_points = []
        elif cls == 0 and eid == 21:
            aps_id = pr.string()
            typ = pr.string()
            pr.enumerated()
            kind = "layer" if typ == "layer" else "grobject" if typ in ("grobject", "para", "subpara") else "grnode" if typ == "grnode" else "other"
            stack.append({"kind": kind, "id": aps_id, "attrs": {}, "children": []})
        elif cls == 9 and eid == 1:
            typ = pr.string()
            values = [str(v) for _t, vals in pr.sdr() for v in vals]
            if stack:
                stack[-1]["attrs"][typ] = values
        elif cls == 0 and eid == 23:
            if not stack:
                continue
            node = stack.pop()
            if node["kind"] == "layer":
                layer = {
                    "id": node["id"] or uid("layer"),
                    "name": (node["attrs"].get("layername") or [node["id"] or "图层"])[0],
                    "visible": (node["attrs"].get("visibility") or ["on"])[0] != "off",
                    "locked": False,
                    "objects": node["children"],
                }
                if stack:
                    stack[-1]["children"].extend(layer["objects"])
                else:
                    doc["layers"].append(layer)
            elif node["kind"] == "grobject":
                linkuri = node["attrs"].get("linkuri") or []
                hotspot = {
                    "id": node["id"],
                    "link": linkuri[0] if linkuri else "",
                    "screentip": (node["attrs"].get("screentip") or [""])[0],
                    "name": (node["attrs"].get("name") or [""])[0] or (linkuri[1] if len(linkuri) > 1 else ""),
                }
                visible = (node["attrs"].get("visibility") or ["on"])[0] != "off"
                if len(node["children"]) == 1:
                    placed = node["children"][0]
                    placed["hotspot"] = hotspot
                    placed["visible"] = visible
                else:
                    placed = base("group", "热点")
                    placed["id"] = node["id"]
                    placed["children"] = node["children"]
                    placed["hotspot"] = hotspot
                    placed["visible"] = visible
                if stack:
                    stack[-1]["children"].append(placed)
                else:
                    current_layer["objects"].append(placed)
            else:
                group = base("group", "组合")
                group["id"] = node["id"]
                group["children"] = node["children"]
                if stack:
                    stack[-1]["children"].append(group)
                else:
                    current_layer["objects"].append(group)
        elif cls == 5 and eid == 4:
            line_colour = pr.colour()
        elif cls == 5 and eid == 3:
            line_width = max(0.05, abs(pr.vdc()) / vdc_per_mm(extent, metric, scale_mm))
        elif cls == 5 and eid == 23:
            fill_colour = pr.colour()
        elif cls == 5 and eid == 22:
            interior = pr.enumerated()
        elif cls == 5 and eid == 24:
            hatch_index = pr.index()
        elif cls == 5 and eid == 30:
            edge_visible = pr.enumerated() == 1
        elif cls == 5 and eid == 14:
            text_colour = pr.colour()
        elif cls == 5 and eid == 15:
            char_height = abs(pr.vdc()) / vdc_per_mm(extent, metric, scale_mm)
        elif cls == 5 and eid == 10:
            font_index = pr.index()
        elif cls == 5 and eid == 18:
            text_align_h = horizontal_align(pr.enumerated())
            text_align_v = vertical_align(pr.enumerated())
        elif cls == 5 and eid == 16:
            pr.vdc()
            pr.vdc()
            basex = pr.vdc()
            basey = pr.vdc()
            char_rotation = math.degrees(math.atan2(-basey, basex))
        elif in_body and cls == 4:
            mp = mapper()
            per = vdc_per_mm(extent, metric, scale_mm)
            if eid in (1, 7):
                pts = []
                while pr.remaining >= vdc_bytes(p):
                    pts.append(pr.point())
                if in_figure:
                    figure_points.extend(pts)
                elif len(pts) >= 2:
                    obj = base("polyline", "多边形" if eid == 7 else "折线")
                    obj["points"] = [mp(pt) for pt in pts]
                    obj["closed"] = eid == 7
                    push(obj)
            elif eid == 2:
                while pr.remaining >= vdc_bytes(p) * 2:
                    a = mp(pr.point())
                    b = mp(pr.point())
                    obj = base("polyline", "折线")
                    obj["points"] = [a, b]
                    obj["closed"] = False
                    push(obj)
            elif eid == 11:
                a = mp(pr.point())
                b = mp(pr.point())
                obj = base("rectangle", "矩形")
                obj.update({"x": min(a["x"], b["x"]), "y": min(a["y"], b["y"]), "width": abs(b["x"] - a["x"]), "height": abs(b["y"] - a["y"])})
                push(obj)
            elif eid == 12:
                c = mp(pr.point())
                radius = abs(pr.vdc()) / per
                obj = base("ellipse", "椭圆")
                obj.update({"cx": c["x"], "cy": c["y"], "rx": radius, "ry": radius})
                push(obj)
            elif eid == 17:
                c = pr.point()
                d1 = pr.point()
                d2 = pr.point()
                mc = mp(c)
                md1 = mp(d1)
                rx = math.hypot(d1[0] - c[0], d1[1] - c[1]) / per
                ry = math.hypot(d2[0] - c[0], d2[1] - c[1]) / per
                obj = base("ellipse", "椭圆")
                obj.update({"cx": mc["x"], "cy": mc["y"], "rx": rx, "ry": ry})
                obj["rotation"] = math.degrees(math.atan2(md1["y"] - mc["y"], md1["x"] - mc["x"]))
                push(obj)
            elif eid == 15:
                c = pr.point()
                sx, sy, ex, ey = pr.vdc(), pr.vdc(), pr.vdc(), pr.vdc()
                radius = abs(pr.vdc()) / per
                mc = mp(c)
                obj = base("arc", "圆弧")
                obj.update(
                    {
                        "cx": mc["x"],
                        "cy": mc["y"],
                        "rx": radius,
                        "ry": radius,
                        "startAngle": math.degrees(math.atan2(-sy, sx)),
                        "endAngle": math.degrees(math.atan2(-ey, ex)),
                    }
                )
                push(obj)
            elif eid == 18:
                c = pr.point()
                d1 = pr.point()
                d2 = pr.point()
                sv = pr.point()
                ev = pr.point()
                mc = mp(c)
                obj = base("arc", "圆弧")
                obj.update(
                    {
                        "cx": mc["x"],
                        "cy": mc["y"],
                        "rx": math.hypot(d1[0] - c[0], d1[1] - c[1]) / per,
                        "ry": math.hypot(d2[0] - c[0], d2[1] - c[1]) / per,
                        "startAngle": ellipse_param_angle(sv[0], sv[1], d1[0] - c[0], d1[1] - c[1], d2[0] - c[0], d2[1] - c[1]),
                        "endAngle": ellipse_param_angle(ev[0], ev[1], d1[0] - c[0], d1[1] - c[1], d2[0] - c[0], d2[1] - c[1]),
                    }
                )
                push(obj)
            elif eid == 26:
                pr.enumerated()
                pts = []
                while pr.remaining >= vdc_bytes(p):
                    pts.append(mp(pr.point()))
                segs = []
                for i in range(0, len(pts) - 3, 4):
                    if i == 0:
                        segs.append({"type": "M", "x": pts[i]["x"], "y": pts[i]["y"]})
                    if is_straight(pts[i], pts[i + 1], pts[i + 2], pts[i + 3]):
                        segs.append({"type": "L", "x": pts[i + 3]["x"], "y": pts[i + 3]["y"]})
                    else:
                        segs.append(
                            {
                                "type": "C",
                                "x1": pts[i + 1]["x"],
                                "y1": pts[i + 1]["y"],
                                "x2": pts[i + 2]["x"],
                                "y2": pts[i + 2]["y"],
                                "x": pts[i + 3]["x"],
                                "y": pts[i + 3]["y"],
                            }
                        )
                if segs:
                    obj = base("path", "路径")
                    obj["segs"] = segs
                    push(obj)
            elif eid in (4, 5):
                if eid == 5:
                    pr.vdc()
                    pr.vdc()
                pos = mp(pr.point())
                pr.enumerated()
                text = pr.string()
                obj = base("text", "文字")
                obj.update(
                    {
                        "x": pos["x"],
                        "y": pos["y"],
                        "text": text,
                        "fontFamily": fonts[max(0, font_index - 1)] if fonts else "Helvetica",
                        "fontSize": char_height or 4,
                        "alignH": text_align_h,
                        "alignV": text_align_v,
                    }
                )
                obj["fill"] = fill("solid", text_colour)
                obj["rotation"] = char_rotation
                push(obj)
        elif cls == 0 and eid == 2:
            break

    if current_layer["objects"] and current_layer not in doc["layers"]:
        doc["layers"].insert(0, current_layer)
    if not doc["layers"]:
        doc["layers"].append(current_layer)

    per = vdc_per_mm(extent, metric, scale_mm)
    doc["width"] = max(1.0, abs(extent["x2"] - extent["x1"]) / per)
    doc["height"] = max(1.0, abs(extent["y2"] - extent["y1"]) / per)
    return doc


def vdc_per_mm(extent: dict[str, float], metric: bool, scale_mm: float) -> float:
    if metric and scale_mm > 0:
        return 1 / scale_mm
    span = max(abs(extent["x2"] - extent["x1"]), abs(extent["y2"] - extent["y1"]), 1)
    return span / 200


def ellipse_param_angle(vx: float, vy: float, d1x: float, d1y: float, d2x: float, d2y: float) -> float:
    det = d1x * d2y - d1y * d2x
    if abs(det) < 1e-9:
        return math.degrees(math.atan2(-vy, vx))
    u = (vx * d2y - vy * d2x) / det
    v = (d1x * vy - d1y * vx) / det
    return math.degrees(-math.atan2(v, u))


def is_straight(p0: dict[str, float], p1: dict[str, float], p2: dict[str, float], p3: dict[str, float]) -> bool:
    d1 = math.hypot(p1["x"] - p0["x"], p1["y"] - p0["y"])
    d2 = math.hypot(p2["x"] - p3["x"], p2["y"] - p3["y"])
    return d1 < 0.05 and d2 < 0.05


def horizontal_align(code: int) -> str:
    if code == 2:
        return "centre"
    if code == 3:
        return "right"
    return "left"


def vertical_align(code: int) -> str:
    return {1: "top", 2: "cap", 3: "half", 5: "bottom"}.get(code, "base")


def clean_name(name: str) -> str:
    return name.replace("\u001b%/", "").replace("\u001b%", "").lstrip("/I").lstrip("%").strip()


def hatch_angle(index: int) -> float:
    i = abs(index)
    if i == 2:
        return 90
    if i in (3, 6):
        return 45
    if i == 4:
        return -45
    return 0
