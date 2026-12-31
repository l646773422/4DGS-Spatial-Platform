#!/usr/bin/env python3
r"""
Deterministic converter: SpatialSystemEnv.apk unpacked scenes -> Lumina Premiere stages.

Fixes all root-cause visual defects of the earlier raw extraction:
  1. Respects entity hierarchy `enable` flags (including BeachfrontCinema binary tail[0]).
  2. Flips OpenGL V -> glTF V (v = 1.0 - v) on all UV channels.
  3. Exports true KHR_materials_unlit materials (matching source MaterialX _unlit_surfaceshader),
     never forcing OPAQUE meshes into alphaMode BLEND.
  4. Merges separate `opacity` textures (e.g. ArtGallery MI_PicoGallery_010), prefers `LightMap`
     on LTC cinema materials, binds `Skybox`/`ProxyMainTex`/`ShadowDecal`/`MipmapBiasImage_file`,
     and synthesizes coastal reflection for CoastalRetreat water.
  5. Preserves real sky dome meshes scaled safely inside camera.far (r = 188m / 178m) and applies
     perspective-preserving radial horizon compression [48m..174m] for far mountains so nothing
     clips at WebXR depthFar = 220m while keeping foreground 0..48m in exact 1:1 meters.
  6. Shifts floor to y = 0 and aligns the hero vista with Premiere SEAT = (0, 1.55, 4.2).
  7. Decodes original R11F_G11F_B10F 256x256x6 IBL cubemaps into 2048x1024 Radiance RLE .hdr.
  8. Optimizes textures + Meshopt geometry via gltf-transform and updates stages/catalog.json.

Usage:
    C:\Python313\python.exe tools/stages/build-spatial-env-stages.py [--scene yangshuo-karst] [--skip-catalog]
"""
from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import io
import json
import math
import os
import shutil
import struct
import subprocess
import sys
import tempfile
import time
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
_DEFAULT_MAIN_ROOT = Path(r"D:\Projects\i3DV\4D-Editing-Results")


def _resolve_existing(env_var: str, *candidates: Path) -> Path:
    val = os.environ.get(env_var)
    if val:
        return Path(val)
    for c in candidates:
        if c.exists():
            return c
    return candidates[0]


SYSTEM_DIR = _resolve_existing(
    "SPATIAL_SYSTEM_DIR",
    ROOT / "dist" / "system",
    _DEFAULT_MAIN_ROOT / "dist" / "system",
)
TOOLS_DIR = SYSTEM_DIR / "_tools"
STAGES_DIR = ROOT / "ar" / "content" / "stages"
REVIEW_DIR = ROOT / "ar" / "xr" / "review"
WORK_ROOT = ROOT / "tmp" / "spatial-env-work"
KTX2_CACHE_DIR = WORK_ROOT / "_ktx2_cache"
GLTF_TRANSFORM = _resolve_existing(
    "GLTF_TRANSFORM",
    Path(r"D:\Tools\gltf-tools\node_modules\.bin\gltf-transform.cmd"),
    ROOT / "dist" / "stage-tools" / "node_modules" / ".bin" / "gltf-transform.cmd",
    _DEFAULT_MAIN_ROOT / "dist" / "stage-tools" / "node_modules" / ".bin" / "gltf-transform.cmd",
)
BASISU_EXE = _resolve_existing(
    "BASISU_EXE",
    ROOT / "dist" / "stage-tools" / "node_modules" / "@gpu-tex-enc" / "basis" / "bin" / "win32-x64" / "basisu.exe",
    _DEFAULT_MAIN_ROOT / "dist" / "stage-tools" / "node_modules" / "@gpu-tex-enc" / "basis" / "bin" / "win32-x64" / "basisu.exe",
)

sys.path.insert(0, str(TOOLS_DIR))
from assetinfo import load_asset_elements  # noqa: E402
from spatial_codec import extract_mesh_arrays, parse_material, parse_mesh, parse_texture  # noqa: E402
import parse_beachfront  # noqa: E402

VIEWER_SEAT = (0.0, 1.55, 4.2)

# Single-source-of-truth configuration for all 9 reused SpatialSystemEnv scenes.
# dx/dy/dz shift the original PICO scene (where eye origin is (0,0,0) and floor ~ -1.60m)
# into Premiere StageRoot (floor y=0, viewer SEAT=(0,1.55,4.2), dancer=(0,0,0)).
SCENE_SPECS: list[dict] = [
    {
        "id": "yangshuo-karst",
        "source": "YangShuo",
        "name": "阳朔山水",
        "subtitle": "Yangshuo Karst River",
        "description": "桂林阳朔喀斯特峰林与漓江静水竹筏，原版实景烘焙光照与清晨雾霭。",
        "audioBank": "steppe-horizon",
        "key": "G major",
        "instrument": "竹笛 · 古筝",
        "acts": ["晨雾漓江", "翠峰叠影", "渔舟唱晚"],
        "tint": [1.0, 1.0, 1.0],
        "gold": [1.0, 0.90, 0.68],
        "shift": (0.0, 1.61, 4.2),
        "yawDeg": 0.0,
        "preview": "img.png",
        "useKtx2": True,
        "maxOpaqueTex": 4096,
        "maxAlphaTex": 2048,
        "hero4kTokens": ["shan_06"],
        "heroUastcTokens": ["shan_06", "shan_07", "shitou", "youanzhibei", "zuoanzhibei", "dibiao", "ground"],
        "maxSkyTex": 2048,
        "skyCodec": "uastc",
        "simplifyRatio": None,
        "skipNames": [],
    },
    {
        "id": "xiata-ancient-path",
        "source": "XiataAncientPath",
        "name": "夏塔古道",
        "subtitle": "Xiata Ancient Valley",
        "description": "天山夏塔雪峰、云杉林带与冰川河谷草甸，开阔高原光影纵深。",
        "audioBank": "steppe-horizon",
        "key": "D major",
        "instrument": "马头琴 · 弦乐",
        "acts": ["雪谷初晴", "林海松风", "天山长歌"],
        "tint": [1.0, 1.0, 1.0],
        "gold": [1.0, 0.92, 0.72],
        "shift": (0.0, 1.64, 4.2),
        "yawDeg": 0.0,
        "preview": "xiata.png",
        "useKtx2": True,
        "maxOpaqueTex": 4096,
        "maxAlphaTex": 2048,
        "maxSkyTex": 2048,
        "skyCodec": "uastc",
        "simplifyRatio": None,
        "skipNames": ["defaultmaterial", "e_xiata_wave", "heshui"],
    },
    {
        "id": "art-gallery",
        "source": "ArtGallery",
        "name": "极光美术馆",
        "subtitle": "Aurora Art Gallery",
        "description": "暗调粗犷主义现代美术馆与极光星空天窗，雕塑光影与苔藓展石环绕。",
        "audioBank": "prism-nova",
        "key": "A minor",
        "instrument": "合成器 · 钢琴",
        "acts": ["暗廊初启", "极光倾洒", "静谧余韵"],
        "tint": [0.96, 0.98, 1.0],
        "gold": [0.78, 0.92, 1.0],
        "shift": (0.0, 1.69, 4.2),
        "yawDeg": 0.0,
        "preview": "ArtGallery.png",
        "useKtx2": False,
        "maxOpaqueTex": 2048,
        "maxAlphaTex": 1024,
        "simplifyRatio": None,
        "skipNames": [],
    },
    {
        "id": "heidu-mountain",
        "source": "HeiduMountain",
        "name": "黑独山",
        "subtitle": "Heidu Lunar Peaks",
        "description": "青海黑独山冷灰雅丹荒漠山脊，如月球表面般的苍茫旷野舞台。",
        "audioBank": "snowfield-sunrise",
        "key": "E minor",
        "instrument": "大提琴 · 风声",
        "acts": ["孤峰暮色", "荒原回响", "星野沉寂"],
        "tint": [0.98, 0.98, 1.0],
        "gold": [0.95, 0.88, 0.78],
        "shift": (0.0, 1.70, 4.2),
        "yawDeg": 0.0,
        "preview": "HeiduMountain.png",
        "useKtx2": True,
        "maxOpaqueTex": 4096,
        "maxAlphaTex": 2048,
        "heroUastcTokens": ["rock_01", "shan_01", "shan_03", "shan_05", "shan_06"],
        "maxSkyTex": 2048,
        "skyCodec": "uastc",
        "simplifyRatio": None,
        "skipNames": [],
    },
    {
        "id": "coastal-retreat",
        "source": "CoastalRetreat",
        "name": "海岸别墅",
        "subtitle": "Coastal Retreat Villa",
        "description": "现代海景露台与静谧休息厅，薄雾海面与落地暖灯构筑空间舞台。",
        "audioBank": "steppe-horizon",
        "key": "C major",
        "instrument": "钢琴 · 浪声",
        "acts": ["海雾微光", "露台长影", "潮汐余音"],
        "tint": [1.0, 1.0, 1.0],
        "gold": [0.98, 0.88, 0.74],
        "shift": (0.0, 1.34, 2.6),
        "yawDeg": 0.0,
        "preview": "CoastalRetreat.png",
        "useKtx2": True,
        "maxOpaqueTex": 2048,
        "maxAlphaTex": 2048,
        "hero4kTokens": ["kuangjia", "ditan", "shafa_02"],
        "maxSkyTex": 2048,
        "skyCodec": "uastc",
        "simplifyRatio": 0.55,
        "skipNames": [],
    },
    {
        "id": "beachfront-cinema",
        "source": "BeachfrontCinema",
        "name": "海滨剧场",
        "subtitle": "Beachfront Amphitheater",
        "description": "半圆形阶梯露天海滨剧场，面向落日余晖海湾与礁石沙滩。",
        "audioBank": "prism-nova",
        "key": "F major",
        "instrument": "弦乐 · 竖琴",
        "acts": ["暮海听潮", "阶灯初亮", "星海谢幕"],
        "tint": [1.0, 0.98, 0.96],
        "gold": [1.0, 0.84, 0.62],
        "shift": (0.0, 1.56, 3.6),
        "yawDeg": 0.0,
        "preview": "image.png",
        "useKtx2": False,
        "maxOpaqueTex": 2048,
        "maxAlphaTex": 1024,
        "simplifyRatio": 0.45,
        "skipNames": [
            "screen_main",
            "testmatrix",
            "defaultmaterial",
            "mesh_guangxian",
            "glow_left",
            "glow_right",
            "glow_screen",
            "mainscreenglow",
            "lr_0820",
            "lr_0821",
        ],
    },
    {
        "id": "madagascar-island",
        "source": "MadagascarIsland",
        "name": "马达加斯加",
        "subtitle": "Baobab Sunset Lagoon",
        "description": "落日晚霞下的猴面包树大道与静谧湖面倒影，辽阔非洲原野气息。",
        "audioBank": "steppe-horizon",
        "key": "Bb major",
        "instrument": "手鼓 · 弦乐",
        "acts": ["红霞初染", "古树倒影", "原野晚风"],
        "tint": [1.0, 0.98, 0.95],
        "gold": [1.0, 0.82, 0.58],
        "shift": (0.0, 1.57, 4.2),
        "yawDeg": 0.0,
        "preview": "madajiasijia.png",
        "useKtx2": True,
        "maxOpaqueTex": 4096,
        "maxAlphaTex": 2048,
        "maxSkyTex": 2048,
        "skyCodec": "uastc",
        "simplifyRatio": 0.62,
        "skipNames": ["e_com_niao"],
    },
    {
        "id": "seychelles-beach",
        "source": "Seychelles",
        "name": "塞舌尔海湾",
        "subtitle": "Seychelles Granite Bay",
        "description": "印度洋塞舌尔白沙滩、摇曳椰林与雕塑感花岗岩礁石海湾。",
        "audioBank": "steppe-horizon",
        "key": "G major",
        "instrument": "木吉他 · 海浪",
        "acts": ["碧海白沙", "椰风礁影", "晴空潮声"],
        "tint": [1.0, 1.0, 1.0],
        "gold": [1.0, 0.92, 0.74],
        "shift": (0.0, 1.60, 4.2),
        "yawDeg": 0.0,
        "preview": "saisheer.png",
        "useKtx2": True,
        "maxOpaqueTex": 2048,
        "maxAlphaTex": 2048,
        "hero4kTokens": ["dibiao", "rock_01"],
        "maxSkyTex": 2048,
        "skyCodec": "uastc",
        "simplifyRatio": 0.55,
        "skipNames": ["e_saisheer_youlingxie", "pangxie_01_pangxie_shadow", "hailang", "paomo"],
    },
    {
        "id": "minimalist-black",
        "source": "MinimalistBlack",
        "name": "极简暗室",
        "subtitle": "Minimalist Obsidian Hall",
        "description": "纯粹极简暗调展厅与低位柔光灯带，极致聚焦舞者本体与空间光影。",
        "audioBank": "prism-nova",
        "key": "C minor",
        "instrument": "低音提琴 · 合成器",
        "acts": ["暗幕微曦", "光带浮影", "静界收束"],
        "tint": [0.96, 0.97, 1.0],
        "gold": [0.94, 0.94, 0.98],
        "shift": (0.0, 1.60, 4.2),
        "yawDeg": 0.0,
        "preview": "MinimalistBlack.png",
        "maxOpaqueTex": 2048,
        "maxAlphaTex": 1024,
        "simplifyRatio": None,
        "skipNames": [],
    },
]

BASE_SAMPLERS = [
    "MipmapBiasImage_file",
    "Skybox",
    "ProxyMainTex",
    "MainTex",
    "BaseColor",
    "baseColor",
    "BaseTexture",
    "BaseMap",
    "AlbedoMap",
    "baseTex",
    "BaseTex",
    "base_tex",
    "main_tex",
    "Texture",
    "mainTex",
    "baseColorTex",
    "ShadowDecal",
    "Albedo",
    "Diffuse",
]

SKIP_SAMPLERS = {
    "opacity",
    "opacityTex",
    "Opacity",
    "Mask",
    "mask",
    "NOISE",
    "NOISE_star",
    "SmallNoiseTex",
    "small_noise_mask",
    "MaskTex",
    "mask_tex",
    "Mask_S",
    "Mask_H",
    "VideoImage",
    "InvM_LTC_Map_file",
    "ConstructInvMatrix_LTC_Map_file",
    "LTC_Eval_FetchFilteredTexture_Image_file",
    "EnvCube",
    "EnvironmentCube",
    "ReflectionCubemap",
    "Flowmap",
    "WaveBumpTex1",
    "WaveBumpTex2",
    "RippleTexture",
    "main_wave_bump_tex",
    "detail_wave_bump_tex",
    "WaveBump",
    "FlowBump",
    "WaveMask",
    "FoamMask",
    "DetailFoam",
    "noiseTex",
    "mask_01",
    "Mask_01",
    "LightmapFlipbbok",
}


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


# ---------------------------------------------------------------------------
# R11F_G11F_B10F 256x256x6 IBL Cubemap -> 2048x1024 Radiance RLE .hdr
# ---------------------------------------------------------------------------
def _build_u11_u10_luts():
    u11 = [0.0] * 2048
    for v in range(2048):
        e = (v >> 6) & 0x1F
        m = v & 0x3F
        if e == 0:
            u11[v] = (m / 64.0) * (2.0 ** -14)
        elif e == 31:
            u11[v] = 0.0
        else:
            u11[v] = (1.0 + m / 64.0) * (2.0 ** (e - 15))
    u10 = [0.0] * 1024
    for v in range(1024):
        e = (v >> 5) & 0x1F
        m = v & 0x1F
        if e == 0:
            u10[v] = (m / 32.0) * (2.0 ** -14)
        elif e == 31:
            u10[v] = 0.0
        else:
            u10[v] = (1.0 + m / 32.0) * (2.0 ** (e - 15))
    return u11, u10


_U11_LUT, _U10_LUT = _build_u11_u10_luts()


def _rgb_to_rgbe(r: float, g: float, b: float) -> tuple[int, int, int, int]:
    v = max(r, g, b)
    if v < 1e-32:
        return (0, 0, 0, 0)
    m, e = math.frexp(v)
    scale = (m * 256.0) / v
    return (
        min(255, max(0, int(r * scale))),
        min(255, max(0, int(g * scale))),
        min(255, max(0, int(b * scale))),
        min(255, max(0, e + 128)),
    )


def _rle_channel(vals: bytes) -> bytes:
    n = len(vals)
    out = bytearray()
    i = 0
    while i < n:
        # Check run of identical bytes >= 4
        run = 1
        while i + run < n and run < 127 and vals[i + run] == vals[i]:
            run += 1
        if run >= 4:
            out.append(128 + run)
            out.append(vals[i])
            i += run
        else:
            start = i
            i += 1
            while i < n and (i - start) < 128:
                if i + 3 < n and vals[i] == vals[i + 1] == vals[i + 2] == vals[i + 3]:
                    break
                i += 1
            out.append(i - start)
            out.extend(vals[start:i])
    return bytes(out)


def decode_ibl_to_hdr(bdir: Path, assets: list[dict], out_hdr: Path) -> None:
    """Decode the bundle's R11F_G11F_B10F 256x256x6 cubemap into 2048x1024 Radiance RLE HDR."""
    ibl_asset = None
    for a in assets:
        if a["type"] == "texture":
            p = bdir / f"{a['guid']}.texture.data"
            t = parse_texture(str(p))
            if t.get("dim") == "TEXTURE_CUBEMAP" and t.get("format") == "R11F_G11F_B10F" and t.get("width", 0) >= 64:
                ibl_asset = t
                break

    if ibl_asset is None:
        # Clean neutral studio fallback (never happens for the 9 scenes, all have 256x256 R11G11B10F IBL)
        raise RuntimeError(f"Missing R11F_G11F_B10F IBL cubemap in {bdir}")

    cw = ibl_asset["width"]
    ch = ibl_asset["height"]
    raw = ibl_asset["data"]
    face_px = cw * ch
    u11, u10 = _U11_LUT, _U10_LUT

    # Unpack 6 mip0 faces into float RGB arrays
    faces_r = []
    faces_g = []
    faces_b = []
    for f in range(6):
        off = f * face_px * 4
        words = struct.unpack_from(f"<{face_px}I", raw, off)
        faces_r.append([u11[w & 0x7FF] for w in words])
        faces_g.append([u11[(w >> 11) & 0x7FF] for w in words])
        faces_b.append([u10[(w >> 22) & 0x3FF] for w in words])

    # Render equirectangular at 256x128 (exact match for 256x256 cubemap irradiance) then write
    # 2048x1024 Radiance RLE RGBE with 8x horizontal RLE spans (~150-350 KB, identical PMREM IBL).
    sw, sh = 256, 128
    rgbe_small = bytearray(sw * sh * 4)
    cm1 = cw - 1

    cos_phi = [math.cos(((x + 0.5) / sw - 0.5) * 2.0 * math.pi) for x in range(sw)]
    sin_phi = [math.sin(((x + 0.5) / sw - 0.5) * 2.0 * math.pi) for x in range(sw)]

    for y in range(sh):
        theta = ((y + 0.5) / sh) * math.pi
        sin_t = math.sin(theta)
        dy = math.cos(theta)
        row_off = y * sw * 4
        for x in range(sw):
            dx = sin_t * sin_phi[x]
            dz = -sin_t * cos_phi[x]
            ax, ay, az = abs(dx), abs(dy), abs(dz)
            if ax >= ay and ax >= az:
                if dx > 0:
                    fi, uc, vc = 0, -dz / ax, -dy / ax
                else:
                    fi, uc, vc = 1, dz / ax, -dy / ax
            elif ay >= ax and ay >= az:
                if dy > 0:
                    fi, uc, vc = 2, dx / ay, dz / ay
                else:
                    fi, uc, vc = 3, dx / ay, -dz / ay
            else:
                if dz > 0:
                    fi, uc, vc = 4, dx / az, -dy / az
                else:
                    fi, uc, vc = 5, -dx / az, -dy / az
            u = min(cm1, max(0, int((uc * 0.5 + 0.5) * cm1 + 0.5)))
            v = min(cm1, max(0, int((vc * 0.5 + 0.5) * cm1 + 0.5)))
            idx = v * cw + u
            r, g, b, e = _rgb_to_rgbe(faces_r[fi][idx], faces_g[fi][idx], faces_b[fi][idx])
            p = row_off + x * 4
            rgbe_small[p] = r
            rgbe_small[p + 1] = g
            rgbe_small[p + 2] = b
            rgbe_small[p + 3] = e

    out_w = 2048
    out_hdr.parent.mkdir(parents=True, exist_ok=True)
    with out_hdr.open("wb") as f:
        f.write(b"#?RADIANCE\nFORMAT=32-bit_rle_rgbe\nEXPOSURE=1.0\n\n-Y 1024 +X 2048\n")
        for sy in range(sh):
            row_off = sy * sw * 4
            cr = bytearray(out_w)
            cg = bytearray(out_w)
            cb = bytearray(out_w)
            ce = bytearray(out_w)
            for sx in range(sw):
                p = row_off + sx * 4
                r, g, b, e = rgbe_small[p], rgbe_small[p + 1], rgbe_small[p + 2], rgbe_small[p + 3]
                ox = sx * 8
                cr[ox : ox + 8] = bytes((r,)) * 8
                cg[ox : ox + 8] = bytes((g,)) * 8
                cb[ox : ox + 8] = bytes((b,)) * 8
                ce[ox : ox + 8] = bytes((e,)) * 8
            scanline = (
                b"\x02\x02"
                + struct.pack(">H", out_w)
                + _rle_channel(cr)
                + _rle_channel(cg)
                + _rle_channel(cb)
                + _rle_channel(ce)
            )
            for _ in range(8):
                f.write(scanline)


# ---------------------------------------------------------------------------
# Scene Loader (with BeachfrontCinema binary tail[0] enable flag support)
# ---------------------------------------------------------------------------
def load_scene_with_enable(bdir: Path, assets: list[dict]) -> dict:
    norm_path = bdir / "scene_normalized.json"
    scene_guid = next(a["guid"] for a in assets if a["type"] == "scene")
    raw_scene_path = bdir / f"{scene_guid}.scene.data"
    if norm_path.exists():
        sc = json.loads(norm_path.read_text(encoding="utf-8"))
        # Recover missing `enable` flags from binary tail[0] (BeachfrontCinema)
        if sc.get("entities") and "enable" not in sc["entities"][0]:
            d = raw_scene_path.read_bytes()
            offs = struct.unpack_from("<4I", d, 4)
            s = d[offs[2] :]
            metas = parse_beachfront.find_meta(s)
            en_map = {m["id"]: bool(s[m["end"] - 8]) for m in metas}
            for e in sc["entities"]:
                e["enable"] = en_map.get(e["id"], True)
        return sc
    return json.loads(raw_scene_path.read_text(encoding="utf-8"))


# ---------------------------------------------------------------------------
# Horizon Compression & Transform
# ---------------------------------------------------------------------------
def build_transform_fn(shift: tuple[float, float, float], yaw_deg: float):
    dx, dy, dz = shift
    rad = math.radians(yaw_deg)
    c, s = math.cos(rad), math.sin(rad)
    vx, vy, vz = VIEWER_SEAT

    def xform(x: float, y: float, z: float, compress_horizon: bool) -> tuple[float, float, float]:
        # Rotate around original Y axis, then shift into Premiere StageRoot
        rx = c * x + s * z + dx
        ry = y + dy
        rz = -s * x + c * z + dz
        if not compress_horizon:
            return (rx, ry, rz)
        # Perspective-preserving radial compression around viewer SEAT = (0, 1.55, 4.2)
        # Keeps 0..48m 100% exact 1:1 meters; smoothly maps 48m..inf -> 48m..174m (< 220m far).
        px, py, pz = rx - vx, ry - vy, rz - vz
        d = math.sqrt(px * px + py * py + pz * pz)
        if d <= 48.0 or d < 1e-6:
            return (rx, ry, rz)
        excess = d - 48.0
        d2 = 48.0 + 126.0 * excess / (excess + 190.0)
        k = d2 / d
        return (vx + px * k, vy + py * k, vz + pz * k)

    return xform


# ---------------------------------------------------------------------------
# Texture Encoding Helpers (Legacy JPEG/WebP + Hardware-Compressed KTX2/ASTC)
# ---------------------------------------------------------------------------
def _round4(n: int) -> int:
    return max(4, ((n + 2) // 4) * 4)


def _resize_max(im: Image.Image, max_dim: int, align4: bool = False) -> Image.Image:
    w, h = im.size
    if max(w, h) > max_dim:
        scale = max_dim / float(max(w, h))
        w = max(4, int(round(w * scale)))
        h = max(4, int(round(h * scale)))
    if align4:
        w, h = _round4(w), _round4(h)
    if (w, h) != im.size:
        # Use non-ringing triangle (BILINEAR) prefilter instead of LANCZOS to prevent rock edge overshoot.
        im = im.resize((w, h), Image.Resampling.BILINEAR)
    return im


def _ktx2_opts(kind: str) -> list[str]:
    if kind == "etc1s":
        return ["-ktx2", "-mipmap", "-mip_srgb", "-mip_filter", "tent", "-q", "225", "-comp_level", "2"]
    if kind == "uastc_srgb":
        return ["-ktx2", "-mipmap", "-mip_srgb", "-mip_filter", "tent", "-uastc", "-uastc_level", "1", "-uastc_rdo_l", "1.0", "-uastc_rdo_b", "1.6", "-ktx2_zstandard_level", "9"]
    if kind == "uastc_nomip_srgb":
        return ["-ktx2", "-uastc", "-uastc_level", "1", "-uastc_rdo_l", "1.2", "-uastc_rdo_b", "1.6", "-ktx2_zstandard_level", "9"]
    if kind == "uastc_linear":
        return ["-ktx2", "-mipmap", "-linear", "-mip_linear", "-mip_filter", "tent", "-uastc", "-uastc_level", "1", "-uastc_rdo_l", "2.0", "-uastc_rdo_b", "1.6", "-ktx2_zstandard_level", "9"]
    if kind == "uastc_normal":
        return ["-ktx2", "-mipmap", "-linear", "-mip_linear", "-normal_map", "-mip_renorm", "-uastc", "-uastc_level", "1", "-uastc_rdo_l", "2.0", "-uastc_rdo_b", "1.6", "-ktx2_zstandard_level", "9"]
    raise ValueError(f"Unknown KTX2 profile: {kind}")


def encode_pil_to_ktx2(im: Image.Image, kind: str) -> tuple[bytes, str]:
    """Encode a PIL Image to KTX2 (Basis Universal -> ASTC/BC7/ETC2) with SHA-256 disk cache."""
    if not BASISU_EXE.exists():
        raise FileNotFoundError(f"basisu.exe not found at {BASISU_EXE}")
    im = _resize_max(im, max(im.size), align4=True)
    png_buf = io.BytesIO()
    im.save(png_buf, format="PNG", compress_level=1)
    png_bytes = png_buf.getvalue()
    opts = _ktx2_opts(kind)
    digest = hashlib.sha256(png_bytes + b"|" + " ".join(opts).encode("ascii")).hexdigest()
    KTX2_CACHE_DIR.mkdir(parents=True, exist_ok=True)
    cached = KTX2_CACHE_DIR / f"{digest}.ktx2"
    if cached.exists() and cached.stat().st_size > 64:
        data = cached.read_bytes()
        if data.startswith(b"\xabKTX 20\xbb\r\n\x1a\n"):
            return data, "image/ktx2"

    with tempfile.TemporaryDirectory(prefix="ktx2_") as td:
        tdir = Path(td)
        src_png = tdir / "in.png"
        out_ktx = tdir / "out.ktx2"
        src_png.write_bytes(png_bytes)
        subprocess.run(
            [str(BASISU_EXE), "-file", str(src_png), *opts, "-output_file", str(out_ktx)],
            check=True,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE,
        )
        data = out_ktx.read_bytes()
        if not data.startswith(b"\xabKTX 20\xbb\r\n\x1a\n"):
            raise RuntimeError("basisu produced invalid KTX2 output")
    tmp_cache = KTX2_CACHE_DIR / f".{digest}.{os.getpid()}.{time.time_ns()}.tmp"
    tmp_cache.write_bytes(data)
    os.replace(tmp_cache, cached)
    return data, "image/ktx2"


def prepare_image_pil(
    src_path: Path,
    need_alpha: bool,
    max_dim: int,
    opacity_path: Path | None = None,
    shadow_multiply_to_alpha: bool = False,
) -> tuple[Image.Image, bool]:
    im = Image.open(src_path)
    if shadow_multiply_to_alpha:
        gray = _resize_max(im.convert("L"), max_dim)
        alpha = gray.point(lambda v: min(255, max(0, int((255 - v) * 0.72))))
        zero = Image.new("L", gray.size, 10)
        return Image.merge("RGBA", (zero, zero, zero, alpha)), True

    if opacity_path is not None and opacity_path.exists():
        im = im.convert("RGBA")
        op = Image.open(opacity_path).convert("L")
        if op.size != im.size:
            op = op.resize(im.size, Image.Resampling.BILINEAR)
        r, g, b, _ = im.split()
        im = Image.merge("RGBA", (r, g, b, op))
        need_alpha = True

    im = _resize_max(im, max_dim)
    return (im.convert("RGBA") if need_alpha else im.convert("RGB")), need_alpha


def encode_image_bytes(
    src_path: Path,
    need_alpha: bool,
    max_dim: int,
    opacity_path: Path | None = None,
    shadow_multiply_to_alpha: bool = False,
    jpeg_quality: int = 88,
    ktx_kind: str | None = None,
) -> tuple[bytes, str]:
    im, has_alpha = prepare_image_pil(src_path, need_alpha, max_dim, opacity_path, shadow_multiply_to_alpha)
    if ktx_kind:
        return encode_pil_to_ktx2(im, ktx_kind)
    buf = io.BytesIO()
    if has_alpha:
        im.save(buf, format="WEBP", quality=86, alpha_quality=95, method=4)
        return buf.getvalue(), "image/webp"
    im.save(buf, format="JPEG", quality=jpeg_quality, optimize=True, subsampling=1)
    return buf.getvalue(), "image/jpeg"


def encode_shadow_flipbook_bytes(
    src_path: Path,
    src_cols: int = 9,
    src_rows: int = 10,
    out_cols: int = 4,
    out_rows: int = 4,
    cell_size: int = 512,
    use_ktx2: bool = False,
) -> tuple[bytes, str]:
    """Repack a huge (e.g. 9x10 8K) flipbook shadow atlas into a crisp 4x4 2K atlas."""
    im = Image.open(src_path).convert("L")
    cw = im.width / float(src_cols)
    ch = im.height / float(src_rows)
    total_src = src_cols * src_rows
    total_out = out_cols * out_rows
    atlas = Image.new("L", (out_cols * cell_size, out_rows * cell_size), 255)
    for k in range(total_out):
        fi = int(round(k * total_src / float(total_out))) % total_src
        sc = fi % src_cols
        sr = fi // src_cols
        x0 = int(round(sc * cw))
        y0 = int(round(sr * ch))
        x1 = int(round((sc + 1) * cw))
        y1 = int(round((sr + 1) * ch))
        cell = im.crop((x0, y0, x1, y1)).resize((cell_size, cell_size), Image.Resampling.LANCZOS)
        ox = (k % out_cols) * cell_size
        oy = (k // out_cols) * cell_size
        atlas.paste(cell, (ox, oy))
    rgb = Image.merge("RGB", (atlas, atlas, atlas))
    if use_ktx2:
        return encode_pil_to_ktx2(rgb, "uastc_linear")
    buf = io.BytesIO()
    rgb.save(buf, format="WEBP", quality=90, method=4)
    return buf.getvalue(), "image/webp"


def encode_cubemap_faces_to_pano_bytes(
    tex_dir: Path, guid: int, out_w: int = 1024, out_h: int = 512, use_ktx2: bool = False
) -> tuple[bytes, str]:
    """Stitch decoded cubemap faces ({guid}_f0..f5.png) into an equirectangular reflection panorama."""
    fw = 1024 if out_w >= 2048 else 512
    faces = []
    for fi in range(6):
        fp = tex_dir / f"{guid}_f{fi}.png"
        fim = Image.open(fp).convert("RGB")
        if fim.size != (fw, fw):
            fim = fim.resize((fw, fw), Image.Resampling.LANCZOS)
        faces.append(fim)

    fm1 = fw - 1
    try:
        import numpy as np  # type: ignore

        f_arr = [np.asarray(f, dtype=np.uint8) for f in faces]
        xs = (np.arange(out_w, dtype=np.float32) + 0.5) / out_w
        ys = (np.arange(out_h, dtype=np.float32) + 0.5) / out_h
        phi = (xs - 0.5) * (2.0 * math.pi)
        el = (0.5 - ys) * math.pi
        sin_p, cos_p = np.sin(phi)[None, :], np.cos(phi)[None, :]
        sin_e, cos_e = np.sin(el)[:, None], np.cos(el)[:, None]
        dx = cos_e * sin_p
        dy = np.broadcast_to(sin_e, (out_h, out_w))
        dz = cos_e * cos_p
        ax, ay, az = np.abs(dx), np.abs(dy), np.abs(dz)
        out = np.empty((out_h, out_w, 3), dtype=np.uint8)

        masks = [
            (0, (ax >= ay) & (ax >= az) & (dx > 0), lambda: (-dz / ax, -dy / ax)),
            (1, (ax >= ay) & (ax >= az) & (dx <= 0), lambda: (dz / ax, -dy / ax)),
            (2, (ay > ax) & (ay >= az) & (dy > 0), lambda: (dx / ay, dz / ay)),
            (3, (ay > ax) & (ay >= az) & (dy <= 0), lambda: (dx / ay, -dz / ay)),
            (4, (az > ax) & (az > ay) & (dz > 0), lambda: (dx / az, -dy / az)),
            (5, (az > ax) & (az > ay) & (dz <= 0), lambda: (-dx / az, -dy / az)),
        ]
        for fi, m, uv_fn in masks:
            if not np.any(m):
                continue
            uc, vc = uv_fn()
            u = np.clip(np.rint((uc[m] * 0.5 + 0.5) * fm1).astype(np.int32), 0, fm1)
            v = np.clip(np.rint((vc[m] * 0.5 + 0.5) * fm1).astype(np.int32), 0, fm1)
            out[m] = f_arr[fi][v, u]
        pano = Image.fromarray(out, mode="RGB")
    except Exception:
        f_px = [f.load() for f in faces]
        pano = Image.new("RGB", (out_w, out_h))
        dst = pano.load()
        cos_p = [math.cos(((x + 0.5) / out_w - 0.5) * 2.0 * math.pi) for x in range(out_w)]
        sin_p = [math.sin(((x + 0.5) / out_w - 0.5) * 2.0 * math.pi) for x in range(out_w)]
        for y in range(out_h):
            el = (0.5 - (y + 0.5) / out_h) * math.pi
            dy = math.sin(el)
            ce = math.cos(el)
            for x in range(out_w):
                dx = ce * sin_p[x]
                dz = ce * cos_p[x]
                ax, ay, az = abs(dx), abs(dy), abs(dz)
                if ax >= ay and ax >= az:
                    fi, uc, vc = (0, -dz / ax, -dy / ax) if dx > 0 else (1, dz / ax, -dy / ax)
                elif ay >= ax and ay >= az:
                    fi, uc, vc = (2, dx / ay, dz / ay) if dy > 0 else (3, dx / ay, -dz / ay)
                else:
                    fi, uc, vc = (4, dx / az, -dy / az) if dz > 0 else (5, -dx / az, -dy / az)
                u = min(fm1, max(0, int((uc * 0.5 + 0.5) * fm1 + 0.5)))
                v = min(fm1, max(0, int((vc * 0.5 + 0.5) * fm1 + 0.5)))
                dst[x, y] = f_px[fi][u, v]

    if use_ktx2:
        return encode_pil_to_ktx2(pano, "uastc_nomip_srgb")
    buf = io.BytesIO()
    pano.save(buf, format="JPEG", quality=90, optimize=True, subsampling=1)
    return buf.getvalue(), "image/jpeg"


def encode_normal_bytes(src_path: Path, max_dim: int = 512, use_ktx2: bool = False, is_normal: bool = True) -> tuple[bytes, str]:
    """Encode a water normal/mask map cleanly (linear UASTC KTX2 or high-quality WebP)."""
    im = _resize_max(Image.open(src_path).convert("RGB"), max_dim)
    if use_ktx2:
        return encode_pil_to_ktx2(im, "uastc_normal" if is_normal else "uastc_linear")
    buf = io.BytesIO()
    im.save(buf, format="WEBP", quality=94, method=4)
    return buf.getvalue(), "image/webp"


def synthesize_sea_gradient_bytes(top_rgb: tuple[int, int, int], mid_rgb: tuple[int, int, int], bot_rgb: tuple[int, int, int]) -> tuple[bytes, str]:
    """Build a seamless calm ocean reflection gradient with subtle micro-ripple variation (zero UV seams)."""
    w, h = 256, 256
    im = Image.new("RGB", (w, h))
    px = im.load()
    for y in range(h):
        t = y / float(h - 1)
        if t < 0.5:
            u = t * 2.0
            r = int(top_rgb[0] * (1 - u) + mid_rgb[0] * u)
            g = int(top_rgb[1] * (1 - u) + mid_rgb[1] * u)
            b = int(top_rgb[2] * (1 - u) + mid_rgb[2] * u)
        else:
            u = (t - 0.5) * 2.0
            r = int(mid_rgb[0] * (1 - u) + bot_rgb[0] * u)
            g = int(mid_rgb[1] * (1 - u) + bot_rgb[1] * u)
            b = int(mid_rgb[2] * (1 - u) + bot_rgb[2] * u)
        for x in range(w):
            # Very gentle horizontal water shimmer (periodic in X so tiling is 100% seamless)
            wiggle = int(3.0 * math.sin(x * 2.0 * math.pi / w * 4.0 + y * 0.25) * math.cos(y * 0.14))
            px[x, y] = (
                min(255, max(0, r + wiggle)),
                min(255, max(0, g + wiggle)),
                min(255, max(0, b + wiggle)),
            )
    buf = io.BytesIO()
    im.save(buf, format="JPEG", quality=88, optimize=True)
    return buf.getvalue(), "image/jpeg"


# ---------------------------------------------------------------------------
# Core Scene -> GLB Builder
# ---------------------------------------------------------------------------
def build_raw_glb(spec: dict, raw_glb: Path) -> dict:
    sdir = SYSTEM_DIR / spec["source"]
    bdir = sdir / "bundle_unpacked"
    tex_dir = sdir / "textures"

    assets = load_asset_elements(str(bdir))
    sc = load_scene_with_enable(bdir, assets)
    by_name: dict[str, dict] = {}
    by_path: dict[str, dict] = {}
    for a in assets:
        by_name.setdefault(a["type"], {})[a["name"]] = a
        by_path.setdefault(a["type"], {})[a["path"]] = a

    mats_by_path: dict[str, dict] = {}
    mats_by_name: dict[str, dict] = {}
    for a in assets:
        if a["type"] == "materialinstance":
            m = parse_material(str(bdir / f"{a['guid']}.materialinstance.data"))
            mats_by_path[a["path"]] = m
            # Keep FIRST (lod0) materialinstance by name; never overwrite lod0 with lod1/lod2!
            if m["name"] not in mats_by_name:
                mats_by_name[m["name"]] = m
    mats = mats_by_name

    ents = {e["id"]: e for e in sc["entities"]}

    def is_enabled(eid: int) -> bool:
        cur = eid
        seen = set()
        while cur in ents and cur not in seen:
            seen.add(cur)
            e = ents[cur]
            if e.get("enable") is False:
                return False
            par = e.get("parent")
            if par is None or par == 0xFFFFFFFF:
                break
            cur = par
        return True

    def comp(e: dict, tn: str):
        for el in e.get("elements", []):
            if el.get("typeName") == tn:
                return el["detail"]
        return None

    def local_t(d: dict):
        p = d["Position"]
        q = d["Rotation"]
        s = d["Scale"]
        x, y, z, w = q["x"], q["y"], q["z"], q["w"]
        R = [
            [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
            [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
            [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
        ]
        return [
            [R[0][0] * s["x"], R[0][1] * s["y"], R[0][2] * s["z"], p["x"]],
            [R[1][0] * s["x"], R[1][1] * s["y"], R[1][2] * s["z"], p["y"]],
            [R[2][0] * s["x"], R[2][1] * s["y"], R[2][2] * s["z"], p["z"]],
            [0.0, 0.0, 0.0, 1.0],
        ]

    def mat_mul(a, b):
        return [[sum(a[i][k] * b[k][j] for k in range(4)) for j in range(4)] for i in range(4)]

    I4 = [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]]
    wcache = {}

    def world(eid: int):
        if eid in wcache:
            return wcache[eid]
        e = ents[eid]
        tc = comp(e, "TransformComponent")
        L = local_t(tc) if tc else I4
        par = e["parent"]
        W = L if par == 0xFFFFFFFF or par not in ents else mat_mul(world(par), L)
        wcache[eid] = W
        return W

    mesh_cache = {}

    def get_mesh(name: str):
        e = by_path["mesh"].get(name) or by_name["mesh"].get(name)
        if not e:
            raise KeyError(f"mesh not found: {name}")
        if e["guid"] in mesh_cache:
            return mesh_cache[e["guid"]]
        raw = parse_mesh(str(bdir / f"{e['guid']}.mesh.data"))
        arrays, idx = extract_mesh_arrays(raw)
        mesh_cache[e["guid"]] = (e["guid"], raw["name"] or name, arrays, idx, raw["parts"])
        return mesh_cache[e["guid"]]

    # Decode exact bone-0 skinning matrix (invBind * restPose) for rigid skeletal meshes
    # (fixes YangShuo zhufa_mesh bamboo raft/lantern/fishing net which are authored 26.5m away in Maya
    #  bind pose and positioned onto the river reflection beneath the cormorant bird by bone 'zhufa03').
    skeleton_bone0_cache: dict[str, tuple[list[list[float]], list[float]] | None] = {}

    def get_skeleton_bone0_skin(mesh_name: str):
        if mesh_name in skeleton_bone0_cache:
            return skeleton_bone0_cache[mesh_name]
        # Match skeleton asset sitting next to the mesh in the bundle path hierarchy
        mesh_entry = by_name.get("mesh", {}).get(mesh_name)
        skel_entry = None
        if mesh_entry:
            prefix = mesh_entry["path"].rsplit("/", 1)[0] + "/"
            for a in assets:
                if a["type"] == "skeleton" and a["path"].startswith(prefix):
                    skel_entry = a
                    break
        if not skel_entry:
            skeleton_bone0_cache[mesh_name] = None
            return None
        skel_path = bdir / f"{skel_entry['guid']}.skeleton.data"
        if not skel_path.exists():
            skeleton_bone0_cache[mesh_name] = None
            return None
        d = skel_path.read_bytes()
        m_pos = d.find(b"TSimdVector<float>")
        if m_pos < 0:
            skeleton_bone0_cache[mesh_name] = None
            return None
        inv_bind = []
        pos = m_pos
        for _ in range(4):
            t0 = d.find(b"\x09", pos)
            if t0 < 0 or t0 + 36 > len(d):
                skeleton_bone0_cache[mesh_name] = None
                return None
            inv_bind.append([struct.unpack_from("<d", d, t0 + k * 9 + 1)[0] for k in range(4)])
            pos = t0 + 36
        t_pos = d.find(b"ecs::resource::Transform", pos)
        bpos = [0.0, 0.0, 0.0]
        if t_pos >= 0:
            v_pos = d.find(b"TVector3", t_pos)
            if v_pos >= 0:
                t0 = d.find(b"\x09", v_pos)
                if t0 >= 0 and t0 + 27 <= len(d):
                    bpos = [struct.unpack_from("<d", d, t0 + k * 9 + 1)[0] for k in range(3)]
        res = (inv_bind, bpos)
        skeleton_bone0_cache[mesh_name] = res
        return res

    def resolve_tex(t: dict):
        p = t.get("path") or ""
        return (
            by_path.get("texture", {}).get(p)
            or by_name.get("texture", {}).get(os.path.basename(p))
            or by_name.get("texture", {}).get(p)
        )

    bin_parts: list[bytes] = []
    bin_len = 0

    def add_bin(data: bytes, align: int = 4) -> int:
        nonlocal bin_len
        pad = (-bin_len) % align
        if pad:
            bin_parts.append(b"\0" * pad)
            bin_len += pad
        off = bin_len
        bin_parts.append(data)
        bin_len += len(data)
        return off

    buffer_views: list[dict] = []
    accessors: list[dict] = []
    gl_meshes: list[dict] = []
    gl_materials: list[dict] = []
    gl_mat_index: dict[str, int] = {}
    images: list[dict] = []
    textures: list[dict] = []
    tex_cache: dict[tuple, int] = {}
    img_cache: dict[tuple, int] = {}
    pending_images: list[tuple[int, object]] = []
    use_ktx2 = bool(spec.get("useKtx2", False))

    def add_texture_deferred(cache_key: tuple, encode_fn, name: str, sampler: int = 0) -> int:
        full_key = (cache_key, sampler)
        if full_key in tex_cache:
            return tex_cache[full_key]
        img_idx = img_cache.get(cache_key)
        if img_idx is None:
            img_idx = len(images)
            images.append({"name": name})
            img_cache[cache_key] = img_idx
            pending_images.append((img_idx, encode_fn))
        textures.append({"sampler": sampler, "_img": img_idx})
        idx = len(textures) - 1
        tex_cache[full_key] = idx
        return idx

    # Pre-scan which base textures are ever used with alpha so opaque+transparent pairs share ONE WebP!
    alpha_guids: set[int] = set()
    for m in mats.values():
        if m.get("mode") in ("TRANSPARENT", "MASKED", "ADD"):
            for t in m.get("textures", []):
                if t["sampler"] in SKIP_SAMPLERS:
                    continue
                te = resolve_tex(t)
                if te:
                    alpha_guids.add(te["guid"])
    def material_index(mat_name: str | None, mat_path: str | None, is_sky: bool) -> int:
        key = f"{mat_path or mat_name or '__default__'}|sky={int(is_sky)}"
        if key in gl_mat_index:
            return gl_mat_index[key]

        m = (mats_by_path.get(mat_path) if mat_path else None) or (mats.get(mat_name) if mat_name else None)
        ml = (mat_name or "").lower()
        mode = (m.get("mode") if m else None) or "OPAQUE"
        need_alpha = mode in ("TRANSPARENT", "MASKED", "ADD")

        # Resolve main texture + optional separate opacity texture
        base_entry = None
        opacity_entry = None
        if m and m["textures"]:
            by_sampler = {t["sampler"]: t for t in m["textures"]}
            # 1. Separate opacity map (e.g. ArtGallery MI_PicoGallery_010)
            for op_key in ("opacity", "Opacity", "opacityTex"):
                if op_key in by_sampler:
                    oe = resolve_tex(by_sampler[op_key])
                    if oe:
                        opacity_entry = oe
                        break
            # 2. BeachfrontCinema LTC materials: LightMap holds full baked lighting; AlbedoMap is black LTC mask
            if "LightMap" in by_sampler and ("ltc" in ml or "guanying" in ml):
                le = resolve_tex(by_sampler["LightMap"])
                if le:
                    base_entry = le
            # 3. Standard priority samplers (skip dummy black.png on ProxyMainTex)
            if base_entry is None:
                for sk in BASE_SAMPLERS:
                    if sk in by_sampler:
                        te = resolve_tex(by_sampler[sk])
                        if te and os.path.basename(te.get("name", "")).lower() != "black.png":
                            base_entry = te
                            break
            # 4. Fallback: first non-skipped texture
            if base_entry is None:
                for t in m["textures"]:
                    if t["sampler"] in SKIP_SAMPLERS:
                        continue
                    te = resolve_tex(t)
                    if te and os.path.basename(te.get("name", "")).lower() != "black.png":
                        base_entry = te
                        break

        # Base color factor
        factor = [1.0, 1.0, 1.0, 1.0]
        if m:
            for uk in ("BaseColor", "baseColor", "base_color", "cloud_color", "color", "Color"):
                u = m["uniforms"].get(uk)
                if u and u["raw"]:
                    if u["type"] == "FLOAT3" and len(u["raw"]) >= 12:
                        factor[:3] = list(struct.unpack_from("<fff", u["raw"]))
                    elif u["type"] == "FLOAT4" and len(u["raw"]) >= 16:
                        factor = list(struct.unpack_from("<ffff", u["raw"]))
                    break
            u_op = m["uniforms"].get("opacity")
            if u_op and u_op["raw"] and u_op["type"] == "FLOAT":
                op_val = struct.unpack_from("<f", u_op["raw"])[0]
                if 0.0 < op_val <= 1.0:
                    factor[3] = op_val
        factor = [min(1.0, max(0.0, float(v))) for v in factor]

        # Special handling for architectural glass, authentic MaterialX waters & flipbook shadows
        is_glass = "fakeglass" in ml or "boli" in ml
        is_yangshuo_water = spec["id"] == "yangshuo-karst" and ml in ("m_yangshuo_water_01", "m_yangshuo_water_02")
        is_mada_water = spec["id"] == "madagascar-island" and ml == "m_mada_water_01"
        is_coastal_water = spec["id"] == "coastal-retreat" and ml == "m_hbbs_water"
        is_coastal_fanshe = spec["id"] == "coastal-retreat" and ml == "m_hbbs_fanshe_t"
        is_beachfront_sea = spec["id"] == "beachfront-cinema" and ml == "m_hailang_wave_01"
        is_shadow_flipbook = bool(m and any(t["sampler"] == "ShadowDecal" for t in m.get("textures", [])) and "ShadowDecalTiles" in m.get("uniforms", {}))
        is_cloud = any(k in ml for k in ("yun", "cloud", "flowmapyun"))
        is_shadow = "shadow" in ml or "yingzi" in ml

        def _u_floats(uname: str, default: list[float]) -> list[float]:
            if not m:
                return default
            u = m["uniforms"].get(uname)
            if not u or not u["raw"]:
                return default
            n = len(u["raw"]) // 4
            if n == len(default):
                return [float(v) for v in struct.unpack_from(f"<{n}f", u["raw"])]
            return default

        by_sampler_all = {t["sampler"]: resolve_tex(t) for t in (m["textures"] if m else [])}
        ti = None
        normal_ti = None
        emissive_ti = None
        ao_ti = None
        ao_texcoord = 0
        spatial_water: dict | None = None
        spatial_flipbook: dict | None = None
        spatial_cloud: dict | None = None
        keep_pbr_slots = False
        is_flow_cloud = is_cloud and m is not None and any(
            t["sampler"] in ("mask_tex", "MaskTex") for t in m.get("textures", [])
        )

        if is_glass:
            if spec["id"] == "beachfront-cinema":
                factor = [0.08, 0.11, 0.16, 0.14]
            else:
                factor = [0.76, 0.84, 0.90, 0.14]
            mode = "TRANSPARENT"
            need_alpha = True
        elif is_shadow_flipbook and base_entry is not None:
            src_png = tex_dir / f"{base_entry['guid']}.png"
            tiles = _u_floats("ShadowDecalTiles", [9.0, 10.0])
            sc_cols, sc_rows = max(1, int(round(tiles[0]))), max(1, int(round(tiles[1])))
            anim_rate = _u_floats("ShadowDecalAnimationScale", [0.1])[0]
            sh_col = _u_floats("ShadowColor", [0.0904, 0.123, 0.1708, 0.87])
            ti = add_texture_deferred(
                ("shadow_flipbook", base_entry["guid"], use_ktx2),
                lambda p=src_png, sc=sc_cols, sr=sc_rows, uk=use_ktx2: encode_shadow_flipbook_bytes(p, sc, sr, 4, 4, 512, use_ktx2=uk),
                f"flip_{base_entry['guid']}",
                sampler=1,
            )
            factor = [1.0, 1.0, 1.0, 1.0]
            mode = "TRANSPARENT"
            need_alpha = True
            spatial_flipbook = {"cols": 4, "rows": 4, "rate": anim_rate, "color": sh_col}
        elif is_yangshuo_water and base_entry is not None:
            # Exact port of YangShuo 11.shader_origin_mtlx.data
            keep_pbr_slots = True
            mode = "OPAQUE"
            need_alpha = False
            b_png = tex_dir / f"{base_entry['guid']}.png"
            ti = add_texture_deferred(
                ("ys_base", base_entry["guid"], use_ktx2),
                lambda p=b_png, md=spec["maxOpaqueTex"], kk=("etc1s" if use_ktx2 else None): encode_image_bytes(p, False, md, ktx_kind=kk),
                f"ys_base_{base_entry['guid']}",
            )
            n1_e = by_sampler_all.get("main_wave_bump_tex")
            n2_e = by_sampler_all.get("detail_wave_bump_tex")
            mk_e = by_sampler_all.get("mask_tex")
            if n1_e and (tex_dir / f"{n1_e['guid']}.png").exists():
                p1 = tex_dir / f"{n1_e['guid']}.png"
                normal_ti = add_texture_deferred(
                    ("ys_n1", n1_e["guid"], use_ktx2),
                    lambda p=p1, uk=use_ktx2: encode_normal_bytes(p, 512, use_ktx2=uk, is_normal=True),
                    f"ys_n1_{n1_e['guid']}",
                )
            if n2_e and (tex_dir / f"{n2_e['guid']}.png").exists():
                p2 = tex_dir / f"{n2_e['guid']}.png"
                emissive_ti = add_texture_deferred(
                    ("ys_n2", n2_e["guid"], use_ktx2),
                    lambda p=p2, uk=use_ktx2: encode_normal_bytes(p, 512, use_ktx2=uk, is_normal=True),
                    f"ys_n2_{n2_e['guid']}",
                )
            if mk_e and (tex_dir / f"{mk_e['guid']}.png").exists():
                pmk = tex_dir / f"{mk_e['guid']}.png"
                ao_ti = add_texture_deferred(
                    ("ys_mk", mk_e["guid"], use_ktx2),
                    lambda p=pmk, uk=use_ktx2: encode_normal_bytes(p, 1024, use_ktx2=uk, is_normal=False),
                    f"ys_mk_{mk_e['guid']}",
                )
                ao_texcoord = 1
            spatial_water = {
                "mode": "yangshuo",
                "mainTile": _u_floats("main_wave_tilling_offset", [400.0, 200.0, -1.0, 2.0]),
                "detailTile": _u_floats("detail_wave_tilling_offset", [120.0, 120.0, -1.0, 1.5]),
                "mainScale": _u_floats("main_wave_bump_scale", [0.7])[0],
                "detailScale": _u_floats("detail_wave_bump_scale", [0.4])[0],
                "baseNoise": _u_floats("base_noise", [0.02])[0],
                "atten": _u_floats("water_attenuation", [500.0])[0],
            }
        elif is_mada_water:
            # Exact port of MadagascarIsland 85.shader_origin_mtlx.data
            keep_pbr_slots = True
            mode = "OPAQUE"
            need_alpha = False
            pr_e = by_sampler_all.get("ProxyMainTex")
            ev_e = by_sampler_all.get("EnvironmentCube")
            n1_e = by_sampler_all.get("WaveBumpTex1")
            n2_e = by_sampler_all.get("WaveBumpTex2")
            if pr_e and (tex_dir / f"{pr_e['guid']}.png").exists():
                ppr = tex_dir / f"{pr_e['guid']}.png"
                ti = add_texture_deferred(
                    ("mada_proxy", pr_e["guid"], use_ktx2),
                    lambda p=ppr, kk=("etc1s" if use_ktx2 else None): encode_image_bytes(p, True, 2048, ktx_kind=kk),
                    f"mada_proxy_{pr_e['guid']}",
                )
            if ev_e and (tex_dir / f"{ev_e['guid']}.png").exists():
                pev = tex_dir / f"{ev_e['guid']}.png"
                env_max = 4096 if use_ktx2 else 2048
                emissive_ti = add_texture_deferred(
                    ("mada_env", ev_e["guid"], use_ktx2, env_max),
                    lambda p=pev, md=env_max, kk=("uastc_nomip_srgb" if use_ktx2 else None): encode_image_bytes(p, False, md, jpeg_quality=90, ktx_kind=kk),
                    f"mada_env_{ev_e['guid']}",
                    sampler=2,
                )
            if n1_e and (tex_dir / f"{n1_e['guid']}.png").exists():
                p1 = tex_dir / f"{n1_e['guid']}.png"
                normal_ti = add_texture_deferred(
                    ("mada_n1", n1_e["guid"], use_ktx2),
                    lambda p=p1, uk=use_ktx2: encode_normal_bytes(p, 512, use_ktx2=uk, is_normal=True),
                    f"mada_n1_{n1_e['guid']}",
                )
            if n2_e and (tex_dir / f"{n2_e['guid']}.png").exists():
                p2 = tex_dir / f"{n2_e['guid']}.png"
                ao_ti = add_texture_deferred(
                    ("mada_n2", n2_e["guid"], use_ktx2),
                    lambda p=p2, uk=use_ktx2: encode_normal_bytes(p, 512, use_ktx2=uk, is_normal=True),
                    f"mada_n2_{n2_e['guid']}",
                )
            spatial_water = {
                "mode": "box-pano",
                "tiling1": _u_floats("WaveBumpUVTiling1", [0.06, 0.1]),
                "speed1": _u_floats("WaveBumpUVSpeed1", [0.01, 0.1]),
                "dist1": _u_floats("WaveDistortion1", [0.2])[0],
                "tiling2": _u_floats("WaveBumpUVTiling2", [0.08, 0.08]),
                "speed2": _u_floats("WaveBumpUVSpeed2", [0.0, -0.02]),
                "dist2": _u_floats("WaveDistortion2", [0.03])[0],
                "falloff": _u_floats("WaveDistanceFalloff", [35.0])[0],
                "envIntensity": _u_floats("EnvironCubeIntensity", [0.8])[0],
                "proxyDist": _u_floats("RefelctionProxyDistortion", [0.4])[0],
                "probePos": _u_floats("ReflectionProbePosition", [0.0, 1.85, 0.0]),
                "boxMin": _u_floats("ProbeBBoxMin", [-100.0, -98.15, -208.0]),
                "boxMax": _u_floats("ProbeBBoxMax", [100.0, 101.85, 118.0]),
                "shift": list(spec["shift"]),
                "seToU3D": False,
                "panoForwardNegZ": True,
                "hasProxy": ti is not None,
                "hasEnv": emissive_ti is not None,
            }
        elif is_coastal_water or is_coastal_fanshe:
            # Exact port of CoastalRetreat 18.shader_origin_mtlx.data
            keep_pbr_slots = True
            n1_e = by_sampler_all.get("WaveBumpTex1")
            n2_e = by_sampler_all.get("WaveBumpTex2")
            ev_e = by_sampler_all.get("EnvironmentCube")
            pr_e = by_sampler_all.get("ProxyMainTex")
            if is_coastal_water:
                mode = "OPAQUE"
                need_alpha = False
                if ev_e and (tex_dir / f"{ev_e['guid']}_f0.png").exists():
                    pw, ph = (2048, 1024) if use_ktx2 else (1024, 512)
                    emissive_ti = add_texture_deferred(
                        ("cr_env_pano", ev_e["guid"], use_ktx2, pw),
                        lambda g=ev_e["guid"], w=pw, h=ph, uk=use_ktx2: encode_cubemap_faces_to_pano_bytes(tex_dir, g, w, h, use_ktx2=uk),
                        f"cr_env_{ev_e['guid']}",
                        sampler=2,
                    )
            else:
                mode = "TRANSPARENT"
                need_alpha = True
                if pr_e and (tex_dir / f"{pr_e['guid']}.png").exists():
                    ppr = tex_dir / f"{pr_e['guid']}.png"
                    ti = add_texture_deferred(
                        ("cr_proxy", pr_e["guid"], use_ktx2),
                        lambda p=ppr, md=(2048 if use_ktx2 else 1024), kk=("etc1s" if use_ktx2 else None): encode_image_bytes(p, True, md, ktx_kind=kk),
                        f"cr_proxy_{pr_e['guid']}",
                    )
            if n1_e and (tex_dir / f"{n1_e['guid']}.png").exists():
                p1 = tex_dir / f"{n1_e['guid']}.png"
                normal_ti = add_texture_deferred(
                    ("cr_n1", n1_e["guid"], use_ktx2),
                    lambda p=p1, uk=use_ktx2: encode_normal_bytes(p, 512, use_ktx2=uk, is_normal=True),
                    f"cr_n1_{n1_e['guid']}",
                )
            if n2_e and (tex_dir / f"{n2_e['guid']}.png").exists():
                p2 = tex_dir / f"{n2_e['guid']}.png"
                ao_ti = add_texture_deferred(
                    ("cr_n2", n2_e["guid"], use_ktx2),
                    lambda p=p2, uk=use_ktx2: encode_normal_bytes(p, 512, use_ktx2=uk, is_normal=True),
                    f"cr_n2_{n2_e['guid']}",
                )
            spatial_water = {
                "mode": "box-pano",
                "tiling1": _u_floats("WaveBumpUVTiling1", [-0.1, 0.1]),
                "speed1": _u_floats("WaveBumpUVSpeed1", [-0.035, 0.0]),
                "dist1": _u_floats("WaveDistortion1", [0.2 if is_coastal_water else 0.1])[0],
                "tiling2": _u_floats("WaveBumpUVTiling2", [0.1, 0.1]),
                "speed2": _u_floats("WaveBumpUVSpeed2", [-0.04, 0.0]),
                "dist2": _u_floats("WaveDistortion2", [0.2 if is_coastal_water else 0.1])[0],
                "falloff": _u_floats("WaveDistanceFalloff", [40.0 if is_coastal_water else 150.0])[0],
                "envIntensity": _u_floats("EnvironCubeIntensity", [1.0 if is_coastal_water else 0.0])[0],
                "proxyDist": _u_floats("RefelctionProxyDistortion", [0.0 if is_coastal_water else 0.35])[0],
                "probePos": _u_floats("ReflectionProbePosition", [0.0, 1.55, 0.0]),
                "boxMin": _u_floats("ProbeBBoxMin", [-212.94, -48.45, -347.34]),
                "boxMax": _u_floats("ProbeBBoxMax", [270.483, 51.55, 152.66]),
                "shift": list(spec["shift"]),
                "seToU3D": False,
                "hasProxy": ti is not None,
                "hasEnv": emissive_ti is not None,
            }
        elif is_beachfront_sea:
            factor = [1.0, 1.0, 1.0, 1.0]
            mode = "OPAQUE"
            need_alpha = False
            spatial_water = {"mode": "twilight-sea", "shift": list(spec["shift"])}
        elif is_flow_cloud and base_entry is not None:
            # Authentic SpatialSystemEnv.apk dual-phase flowmap drifting cloud (YangShuo 48.shader_origin_mtlx.data)
            keep_pbr_slots = True
            mode = "TRANSPARENT"
            need_alpha = True
            src_png = tex_dir / f"{base_entry['guid']}.png"
            if src_png.exists():
                kk = "uastc_srgb" if use_ktx2 else None
                ti = add_texture_deferred(
                    ("cloud_main", base_entry["guid"], use_ktx2),
                    lambda p=src_png, md=spec["maxAlphaTex"], k=kk: encode_image_bytes(p, True, md, ktx_kind=k),
                    f"cloud_{base_entry['guid']}",
                )
            flow_e = by_sampler_all.get("mask_tex") or by_sampler_all.get("MaskTex")
            if flow_e and (tex_dir / f"{flow_e['guid']}.png").exists():
                pflow = tex_dir / f"{flow_e['guid']}.png"
                emissive_ti = add_texture_deferred(
                    ("cloud_flow", flow_e["guid"], use_ktx2),
                    lambda p=pflow, uk=use_ktx2: encode_normal_bytes(p, 512, use_ktx2=uk, is_normal=False),
                    f"cloud_flow_{flow_e['guid']}",
                )
            flow_v = _u_floats("flow", [2.0, 1.0, 0.0, 0.0])
            spatial_cloud = {
                "flow": [flow_v[0], flow_v[1]],
                "timeScale": _u_floats("time_scale", [0.05])[0],
                "flowOffset": _u_floats("flow_offset", [0.5])[0],
                "flowStrength": _u_floats("flow_strength", [0.05])[0],
                "driftSpeed": [0.018, 0.002],
                "hasFlowMap": emissive_ti is not None,
            }
        elif base_entry is not None:
            src_png = tex_dir / f"{base_entry['guid']}.png"
            op_png = (tex_dir / f"{opacity_entry['guid']}.png") if opacity_entry else None
            if src_png.exists():
                is_shadow_decal = any(t["sampler"] == "ShadowDecal" for t in (m["textures"] if m else []))
                use_alpha_tex = need_alpha or (opacity_entry is not None) or (base_entry["guid"] in alpha_guids) or is_shadow_decal
                if is_sky:
                    max_dim = spec.get("maxSkyTex", max(spec["maxOpaqueTex"], 2048))
                    ktx_kind = ("uastc_srgb" if spec.get("skyCodec") == "uastc" else "etc1s") if use_ktx2 else None
                else:
                    max_dim = spec["maxAlphaTex"] if use_alpha_tex else spec["maxOpaqueTex"]
                    tname = (base_entry.get("name") or "").lower()
                    hero_tokens = spec.get("hero4kTokens")
                    if hero_tokens and any(tok in tname or tok in ml for tok in hero_tokens):
                        max_dim = max(max_dim, 4096)
                    uastc_tokens = spec.get("heroUastcTokens")
                    use_uastc = bool(uastc_tokens and any(tok in tname or tok in ml for tok in uastc_tokens))
                    ktx_kind = ("uastc_srgb" if use_uastc else "etc1s") if use_ktx2 else None
                cache_key = (base_entry["guid"], opacity_entry["guid"] if opacity_entry else None, use_alpha_tex, max_dim, is_shadow_decal, ktx_kind)
                ti = add_texture_deferred(
                    cache_key,
                    lambda p=src_png, ua=use_alpha_tex, md=max_dim, op=op_png, sm=is_shadow_decal, kk=ktx_kind: encode_image_bytes(
                        p, ua, md, opacity_path=op, shadow_multiply_to_alpha=sm, ktx_kind=kk
                    ),
                    f"tex_{base_entry['guid']}",
                )

        extras: dict = {}
        if is_sky:
            extras["spatialSky"] = True
            extras["spatialSkyLayer"] = 1 if mode == "ADD" else 0
        if mode == "ADD":
            extras["spatialBlend"] = "add"
        if spatial_water is not None:
            extras["spatialWater"] = spatial_water
        if spatial_flipbook is not None:
            extras["spatialFlipbook"] = spatial_flipbook
        if spatial_cloud is not None:
            extras["spatialCloud"] = spatial_cloud
        if is_cloud or is_shadow or is_glass or is_coastal_fanshe:
            extras["spatialSoftOverlay"] = True

        mat: dict = {
            "name": mat_name or "DefaultBaked",
            "pbrMetallicRoughness": {
                "baseColorFactor": factor,
                "metallicFactor": 0.0,
                "roughnessFactor": 1.0,
            },
            "doubleSided": True if (mode != "OPAQUE" or is_sky or spatial_water is not None) else False,
        }
        if not keep_pbr_slots:
            mat["extensions"] = {"KHR_materials_unlit": {}}
        if ti is not None:
            mat["pbrMetallicRoughness"]["baseColorTexture"] = {"index": ti, "texCoord": 0}
        if normal_ti is not None:
            mat["normalTexture"] = {"index": normal_ti, "texCoord": 0}
        if emissive_ti is not None:
            mat["emissiveTexture"] = {"index": emissive_ti, "texCoord": 0}
            mat["emissiveFactor"] = [1.0, 1.0, 1.0]
        if ao_ti is not None:
            mat["occlusionTexture"] = {"index": ao_ti, "texCoord": ao_texcoord}
        if mode == "MASKED":
            mat["alphaMode"] = "MASK"
            cutoff = 0.45
            u_th = m["uniforms"].get("opacityThreshold") if m else None
            if u_th and u_th["raw"] and u_th["type"] == "FLOAT":
                tv = struct.unpack_from("<f", u_th["raw"])[0]
                if 0.05 <= tv <= 0.95:
                    cutoff = float(tv)
            mat["alphaCutoff"] = cutoff
        elif mode in ("TRANSPARENT", "ADD"):
            mat["alphaMode"] = "BLEND"
        if extras:
            mat["extras"] = extras

        gl_mat_index[key] = len(gl_materials)
        gl_materials.append(mat)
        return gl_mat_index[key]

    xform = build_transform_fn(spec["shift"], spec["yawDeg"])
    skip_tokens = [s.lower() for s in spec.get("skipNames", [])]
    vx, vy, vz = VIEWER_SEAT

    nodes: list[dict] = []
    opaque_buckets: dict[tuple[int, bool, bool], dict] = {}
    tri_total = 0
    sky_count = 0

    for e in sc["entities"]:
        if not is_enabled(e["id"]):
            continue
        mc = comp(e, "ModelComponent")
        if not mc:
            continue
        ename_l = e["name"].lower()
        mref = mc.get("m_Mesh", {})
        mpath = mref.get("location", {}).get("path") or mref.get("name") or ""
        mlist = mc.get("m_Materials", {}).get("__elements", [])
        mat_names_l = " ".join((mm.get("name") or "").lower() for mm in mlist)
        if any(tok in ename_l or tok in mpath.lower() or tok in mat_names_l for tok in skip_tokens):
            continue

        guid, meshname, arrays, idx, parts = get_mesh(mpath)
        if "POSITION" not in arrays or not idx:
            continue

        is_sky = "sky" in (meshname or "").lower() or "sky" in ename_l
        W = world(e["id"])
        pos_raw = arrays["POSITION"][1]
        vc = len(pos_raw) // 3

        # Transform vertices to StageRoot world space (baking node matrix directly so radial horizon
        # compression is exact per vertex and glTF node transforms stay clean identity!)
        world_pos = [0.0] * len(pos_raw)
        if is_sky:
            sky_count += 1
            max_r = 1e-6
            tmp = [0.0] * len(pos_raw)
            for vi in range(vc):
                x, y, z = pos_raw[vi * 3], pos_raw[vi * 3 + 1], pos_raw[vi * 3 + 2]
                wx = W[0][0] * x + W[0][1] * y + W[0][2] * z + W[0][3]
                wy = W[1][0] * x + W[1][1] * y + W[1][2] * z + W[1][3]
                wz = W[2][0] * x + W[2][1] * y + W[2][2] * z + W[2][3]
                tx, ty, tz = xform(wx, wy, wz, False)
                tmp[vi * 3] = tx
                tmp[vi * 3 + 1] = ty
                tmp[vi * 3 + 2] = tz
                r = math.sqrt((tx - vx) ** 2 + (ty - vy) ** 2 + (tz - vz) ** 2)
                if r > max_r:
                    max_r = r
            is_add_sky = any(
                (mats.get(mm.get("name") or "") or {}).get("mode") == "ADD" for mm in mlist
            )
            target_r = 178.0 if is_add_sky else 188.0
            sk = target_r / max_r
            for vi in range(vc):
                world_pos[vi * 3] = vx + (tmp[vi * 3] - vx) * sk
                world_pos[vi * 3 + 1] = vy + (tmp[vi * 3 + 1] - vy) * sk
                world_pos[vi * 3 + 2] = vz + (tmp[vi * 3 + 2] - vz) * sk
        else:
            # Apply rigid bone-0 rest-pose skinning for YangShuo zhufa_mesh boat/net/lantern parts
            # (keeps boat grounded flush on water & its baked reflection directly under the cormorant bird).
            skin_bone0 = None
            if (
                spec["id"] == "yangshuo-karst"
                and comp(e, "AnimGraphComponent") is not None
                and "BONE_INDICES" in arrays
                and "bird" not in ename_l
            ):
                bi_vals = arrays["BONE_INDICES"][1]
                bw_vals = arrays.get("BONE_WEIGHTS", (0, None))[1]
                stride = arrays["BONE_INDICES"][0]
                is_rigid_b0 = True
                for k in range(0, min(len(bi_vals), stride * 64), stride):
                    for j in range(stride):
                        w_val = bw_vals[k + j] if bw_vals is not None else 1.0
                        if w_val > 0.001 and abs(bi_vals[k + j]) > 1e-4:
                            is_rigid_b0 = False
                            break
                    if not is_rigid_b0:
                        break
                if is_rigid_b0:
                    skin_bone0 = get_skeleton_bone0_skin(e["name"])

            y_lift = 0.016 if "dibiao_shadow" in ename_l else 0.0
            for vi in range(vc):
                x, y, z = pos_raw[vi * 3], pos_raw[vi * 3 + 1], pos_raw[vi * 3 + 2]
                if skin_bone0 is not None:
                    M, bp = skin_bone0
                    sx = x * M[0][0] + y * M[1][0] + z * M[2][0] + M[3][0] + bp[0]
                    sy = x * M[0][1] + y * M[1][1] + z * M[2][1] + M[3][1] + bp[1]
                    sz = x * M[0][2] + y * M[1][2] + z * M[2][2] + M[3][2] + bp[2]
                    x, y, z = sx, sy, sz
                wx = W[0][0] * x + W[0][1] * y + W[0][2] * z + W[0][3]
                wy = W[1][0] * x + W[1][1] * y + W[1][2] * z + W[1][3]
                wz = W[2][0] * x + W[2][1] * y + W[2][2] * z + W[2][3]
                tx, ty, tz = xform(wx, wy, wz, True)
                world_pos[vi * 3] = tx
                world_pos[vi * 3 + 1] = ty + y_lift
                world_pos[vi * 3 + 2] = tz

        # Compute mean distance from viewer SEAT for deterministic far-to-near transparent sorting
        mean_x = sum(world_pos[0::3]) / vc
        mean_y = sum(world_pos[1::3]) / vc
        mean_z = sum(world_pos[2::3]) / vc
        mean_dist = math.sqrt((mean_x - vx) ** 2 + (mean_y - vy) ** 2 + (mean_z - vz) ** 2)

        # Flip OpenGL V -> glTF V (v = 1.0 - v) on UV0/UV1
        uv0_flipped = None
        uv1_flipped = None
        if "UV0" in arrays and arrays["UV0"][0] == 2:
            vals = arrays["UV0"][1]
            uv0_flipped = [0.0] * len(vals)
            for k in range(0, len(vals), 2):
                uv0_flipped[k] = vals[k]
                uv0_flipped[k + 1] = 1.0 - vals[k + 1]
        if "UV1" in arrays and arrays["UV1"][0] == 2:
            vals = arrays["UV1"][1]
            uv1_flipped = [0.0] * len(vals)
            for k in range(0, len(vals), 2):
                uv1_flipped[k] = vals[k]
                uv1_flipped[k + 1] = 1.0 - vals[k + 1]

        # Negative-determinant mirror check (flip triangle winding if scale mirrored)
        det = (
            W[0][0] * (W[1][1] * W[2][2] - W[1][2] * W[2][1])
            - W[0][1] * (W[1][0] * W[2][2] - W[1][2] * W[2][0])
            + W[0][2] * (W[1][0] * W[2][1] - W[1][1] * W[2][0])
        )
        flip_wind = det < 0.0

        # Separate non-sky opaque/masked parts into unified OpaqueWorld mesh (guarantees 0.000mm
        # shared quantization grid across all terrain rings/tiles -> zero hairline seams!)
        separate_parts = []
        part_list = parts if parts else [{1: 0, 2: len(idx), 5: 0}]
        for part in part_list:
            p_off = part.get(1, 0)
            p_cnt = part.get(2, len(idx))
            p_mat = part.get(5, 0)
            sub = idx[p_off : p_off + p_cnt]
            if len(sub) < 3:
                continue
            if flip_wind:
                sub = list(sub)
                for k in range(0, len(sub) - 2, 3):
                    sub[k + 1], sub[k + 2] = sub[k + 2], sub[k + 1]
            mat_name = None
            mat_path = None
            for mm in mlist:
                if mm.get("materialIndex", 0) == p_mat:
                    mat_name = mm.get("name")
                    mat_path = (mm.get("location") or {}).get("path")
                    break
            if mat_name is None and mlist:
                mm = mlist[min(p_mat, len(mlist) - 1)]
                mat_name = mm.get("name")
                mat_path = (mm.get("location") or {}).get("path")
            if mat_name and any(tok in mat_name.lower() for tok in skip_tokens):
                continue

            mi = material_index(mat_name, mat_path, is_sky)
            is_blend = gl_materials[mi].get("alphaMode") == "BLEND"
            if (not is_sky) and (not is_blend):
                has_u0 = uv0_flipped is not None
                has_u1 = uv1_flipped is not None and (gl_materials[mi].get("extras", {}).get("spatialWater", {}).get("mode") == "yangshuo")
                bkey = (mi, has_u0, has_u1)
                b = opaque_buckets.get(bkey)
                if b is None:
                    b = {"pos": [], "uv0": [] if has_u0 else None, "uv1": [] if has_u1 else None, "idx": []}
                    opaque_buckets[bkey] = b
                # Compact only referenced vertices of this part to avoid wasting vertex memory
                remap: dict[int, int] = {}
                base_v = len(b["pos"]) // 3
                for vi in sub:
                    nv = remap.get(vi)
                    if nv is None:
                        nv = base_v + len(remap)
                        remap[vi] = nv
                        b["pos"].extend(world_pos[vi * 3 : vi * 3 + 3])
                        if has_u0:
                            b["uv0"].extend(uv0_flipped[vi * 2 : vi * 2 + 2])
                        if has_u1:
                            b["uv1"].extend(uv1_flipped[vi * 2 : vi * 2 + 2])
                    b["idx"].append(nv)
                tri_total += len(sub) // 3
            else:
                separate_parts.append((mi, sub))

        if separate_parts:
            gl_attrs: dict[str, int] = {}
            pdata = struct.pack(f"<{len(world_pos)}f", *world_pos)
            poff = add_bin(pdata)
            buffer_views.append({"buffer": 0, "byteOffset": poff, "byteLength": len(pdata), "target": 34962})
            xs, ys, zs = world_pos[0::3], world_pos[1::3], world_pos[2::3]
            accessors.append(
                {
                    "bufferView": len(buffer_views) - 1,
                    "componentType": 5126,
                    "count": vc,
                    "type": "VEC3",
                    "min": [min(xs), min(ys), min(zs)],
                    "max": [max(xs), max(ys), max(zs)],
                }
            )
            gl_attrs["POSITION"] = len(accessors) - 1
            for gl_sem, uv_arr in (("TEXCOORD_0", uv0_flipped), ("TEXCOORD_1", uv1_flipped)):
                if uv_arr is None:
                    continue
                uv_data = struct.pack(f"<{len(uv_arr)}f", *uv_arr)
                uv_off = add_bin(uv_data)
                buffer_views.append({"buffer": 0, "byteOffset": uv_off, "byteLength": len(uv_data), "target": 34962})
                accessors.append(
                    {
                        "bufferView": len(buffer_views) - 1,
                        "componentType": 5126,
                        "count": len(uv_arr) // 2,
                        "type": "VEC2",
                    }
                )
                gl_attrs[gl_sem] = len(accessors) - 1

            primitives = []
            for mi, sub in separate_parts:
                if vc <= 65535:
                    idata = struct.pack(f"<{len(sub)}H", *sub)
                    ctype = 5123
                else:
                    idata = struct.pack(f"<{len(sub)}I", *sub)
                    ctype = 5125
                ioff = add_bin(idata)
                buffer_views.append({"buffer": 0, "byteOffset": ioff, "byteLength": len(idata), "target": 34963})
                accessors.append(
                    {
                        "bufferView": len(buffer_views) - 1,
                        "componentType": ctype,
                        "count": len(sub),
                        "type": "SCALAR",
                    }
                )
                primitives.append({"attributes": gl_attrs, "indices": len(accessors) - 1, "material": mi, "mode": 4})
                tri_total += len(sub) // 3

            gl_meshes.append({"name": meshname, "primitives": primitives})
            node_extras = {"spatialDist": round(mean_dist, 2)}
            dog = comp(e, "DrawOrderGroupComponent")
            if dog is not None and dog.get("path"):
                node_extras["spatialDrawOrder"] = int(dog.get("order", 0))
            if is_sky:
                node_extras["spatialSky"] = True
            nodes.append({"name": e["name"], "mesh": len(gl_meshes) - 1, "extras": node_extras})

    # Emit ONE unified OpaqueWorld mesh containing all non-sky opaque/masked primitives
    if opaque_buckets:
        ow_primitives = []
        for (mi, has_u0, has_u1), b in opaque_buckets.items():
            b_pos = b["pos"]
            b_vc = len(b_pos) // 3
            if b_vc == 0 or not b["idx"]:
                continue
            attrs: dict[str, int] = {}
            pdata = struct.pack(f"<{len(b_pos)}f", *b_pos)
            poff = add_bin(pdata)
            buffer_views.append({"buffer": 0, "byteOffset": poff, "byteLength": len(pdata), "target": 34962})
            xs, ys, zs = b_pos[0::3], b_pos[1::3], b_pos[2::3]
            accessors.append(
                {
                    "bufferView": len(buffer_views) - 1,
                    "componentType": 5126,
                    "count": b_vc,
                    "type": "VEC3",
                    "min": [min(xs), min(ys), min(zs)],
                    "max": [max(xs), max(ys), max(zs)],
                }
            )
            attrs["POSITION"] = len(accessors) - 1
            for gl_sem, uv_arr in (("TEXCOORD_0", b["uv0"]), ("TEXCOORD_1", b["uv1"])):
                if uv_arr is None:
                    continue
                uv_data = struct.pack(f"<{len(uv_arr)}f", *uv_arr)
                uv_off = add_bin(uv_data)
                buffer_views.append({"buffer": 0, "byteOffset": uv_off, "byteLength": len(uv_data), "target": 34962})
                accessors.append(
                    {
                        "bufferView": len(buffer_views) - 1,
                        "componentType": 5126,
                        "count": len(uv_arr) // 2,
                        "type": "VEC2",
                    }
                )
                attrs[gl_sem] = len(accessors) - 1
            b_idx = b["idx"]
            if b_vc <= 65535:
                idata = struct.pack(f"<{len(b_idx)}H", *b_idx)
                ctype = 5123
            else:
                idata = struct.pack(f"<{len(b_idx)}I", *b_idx)
                ctype = 5125
            ioff = add_bin(idata)
            buffer_views.append({"buffer": 0, "byteOffset": ioff, "byteLength": len(idata), "target": 34963})
            accessors.append(
                {
                    "bufferView": len(buffer_views) - 1,
                    "componentType": ctype,
                    "count": len(b_idx),
                    "type": "SCALAR",
                }
            )
            ow_primitives.append({"attributes": attrs, "indices": len(accessors) - 1, "material": mi, "mode": 4})
        if ow_primitives:
            gl_meshes.append({"name": "OpaqueWorld", "primitives": ow_primitives})
            nodes.append({"name": "OpaqueWorld", "mesh": len(gl_meshes) - 1, "extras": {"spatialDist": 0}})

    # Encode all unique textures in parallel (cached by SHA-256 on disk)
    if pending_images:
        workers = min(6, max(1, os.cpu_count() or 4), len(pending_images))
        with ThreadPoolExecutor(max_workers=workers) as pool:
            encoded_list = list(pool.map(lambda item: item[1](), pending_images))
        for (img_idx, _), (img_bytes, mime) in zip(pending_images, encoded_list):
            off = add_bin(img_bytes)
            buffer_views.append({"buffer": 0, "byteOffset": off, "byteLength": len(img_bytes)})
            images[img_idx]["bufferView"] = len(buffer_views) - 1
            images[img_idx]["mimeType"] = mime

    for tex in textures:
        img_idx = tex.pop("_img")
        mime = images[img_idx]["mimeType"]
        if mime == "image/ktx2":
            tex["extensions"] = {"KHR_texture_basisu": {"source": img_idx}}
        elif mime == "image/webp":
            tex["extensions"] = {"EXT_texture_webp": {"source": img_idx}}
        else:
            tex["source"] = img_idx

    blob = b"".join(bin_parts)
    blob += b"\0" * ((-len(blob)) % 4)
    ext_used = ["KHR_materials_unlit"]
    ext_req = []
    if any(im.get("mimeType") == "image/ktx2" for im in images):
        ext_used.append("KHR_texture_basisu")
        ext_req.append("KHR_texture_basisu")
    if any(im.get("mimeType") == "image/webp" for im in images):
        ext_used.append("EXT_texture_webp")
    gltf = {
        "asset": {"version": "2.0", "generator": "lumina-spatial-env-converter"},
        "extensionsUsed": ext_used,
        **({"extensionsRequired": ext_req} if ext_req else {}),
        "scene": 0,
        "scenes": [{"name": spec["id"], "nodes": list(range(len(nodes)))}],
        "nodes": nodes,
        "meshes": gl_meshes,
        "materials": gl_materials,
        "textures": textures,
        "images": images,
        "samplers": [
            {"magFilter": 9729, "minFilter": 9987, "wrapS": 10497, "wrapT": 10497},
            {"magFilter": 9729, "minFilter": 9987, "wrapS": 33071, "wrapT": 33071},
            {"magFilter": 9729, "minFilter": 9729, "wrapS": 10497, "wrapT": 33071},
        ],
        "accessors": accessors,
        "bufferViews": buffer_views,
        "buffers": [{"byteLength": len(blob)}],
    }
    jbytes = json.dumps(gltf, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    jbytes += b" " * ((-len(jbytes)) % 4)
    total = 12 + 8 + len(jbytes) + 8 + len(blob)

    raw_glb.parent.mkdir(parents=True, exist_ok=True)
    with raw_glb.open("wb") as f:
        f.write(struct.pack("<4sII", b"glTF", 2, total))
        f.write(struct.pack("<I4s", len(jbytes), b"JSON"))
        f.write(jbytes)
        f.write(struct.pack("<I4s", len(blob), b"BIN\0"))
        f.write(blob)

    return {
        "nodes": len(nodes),
        "rawTriangles": tri_total,
        "materials": len(gl_materials),
        "images": len(images),
        "skyMeshes": sky_count,
        "rawBytes": total,
    }


def optimize_glb(raw_glb: Path, out_glb: Path, simplify_ratio: float | None) -> tuple[int, int]:
    out_glb.parent.mkdir(parents=True, exist_ok=True)
    cmd = [
        str(GLTF_TRANSFORM),
        "optimize",
        str(raw_glb),
        str(out_glb),
        "--compress",
        "meshopt",
        "--texture-compress",
        "false",
        "--join",
        "false",
        "--flatten",
        "false",
    ]
    if simplify_ratio is not None:
        cmd.extend([
            "--simplify", "true",
            "--simplify-ratio", str(simplify_ratio),
            "--simplify-error", "0.0025",
            "--simplify-lock-border", "true",
        ])
    else:
        cmd.extend(["--simplify", "false"])
    subprocess.run(cmd, check=True, cwd=str(ROOT), stdout=subprocess.PIPE, stderr=subprocess.STDOUT)

    # Read exact triangle count from final GLB
    with out_glb.open("rb") as f:
        magic, version, size, jlen, jkind = struct.unpack("<4sIII4s", f.read(20))
        assert magic == b"glTF" and version == 2 and jkind == b"JSON"
        data = json.loads(f.read(jlen))
    tris = sum(
        data["accessors"][p["indices"]]["count"]
        for m in data["meshes"]
        for p in m["primitives"]
    ) // 3
    return tris, out_glb.stat().st_size


def write_stage_metadata(spec: dict) -> None:
    stage_dir = STAGES_DIR / spec["id"]
    stage_dir.mkdir(parents=True, exist_ok=True)

    show = {
        "schemaVersion": 2,
        "stage": spec["id"],
        "programme": {
            "title": spec["name"],
            "key": spec["key"],
            "instrument": spec["instrument"],
            "acts": spec["acts"],
            "tint": spec["tint"],
            "gold": spec["gold"],
            "entryMode": "first-light",
            "predawn": 0.08,
            "silhouette": 0.14,
            "rimBoost": 1.35,
        },
        "shortForm": {
            "duration": 28,
            "bpm": 120,
            "clipPeriod": 10,
            "awakenAtSec": 6,
            "firstDownbeatSec": 6,
            "freezeAtSec": 16,
            "releaseAtSec": 18,
            "dissolveAtSec": 26.2,
            "petalAtSec": 12,
            "openingDuration": 10.5,
            "continuous": True,
        },
        "audio": {
            "main": "main",
            "duration": 28,
            "stingers": [f"phrase-0{i}" for i in range(1, 9)],
            "ir": "space.wav",
            "rate": 48000,
            "gain": 0.9,
            "sourceStageId": spec["audioBank"],
        },
        "fullSymphony": {"minDuration": 45, "maxDuration": 180, "acts": 5},
        "opening": {
            "enabled": True,
            "variant": "antigravity",
            "startMode": "interactive",
            "title": spec["name"],
            "subtitle": spec["subtitle"].upper(),
        },
        "interactions": {
            "allowIgnite": False,
            "allowPetalPick": False,
            "allowWaveRipple": False,
            "allowPalmMode": True,
            "allowTelekinesis": True,
            "allowXrayLens": True,
            "allowPropGrab": False,
        },
    }
    (stage_dir / "show.json").write_text(json.dumps(show, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    lic = (
        f"Stage: {spec['id']} ({spec['name']})\n"
        f"Source: Internal SpatialSystemEnv scene package ({spec['source']})\n"
        "Converted for Lumina WebXR Premiere via tools/stages/build-spatial-env-stages.py.\n"
        "Audio bank reused from existing signed stage resource.\n"
    )
    (stage_dir / "LICENSE.txt").write_text(lic, encoding="utf-8")

    # Initial review cover from source preview PNG (can be replaced by live rendered cover later)
    src_prev = SYSTEM_DIR / spec["source"] / spec["preview"]
    cover_dst = REVIEW_DIR / f"{spec['id']}.jpg"
    if src_prev.exists():
        im = Image.open(src_prev).convert("RGB")
        if max(im.size) > 1280:
            scale = 1280.0 / max(im.size)
            im = im.resize((int(im.size[0] * scale), int(im.size[1] * scale)), Image.Resampling.LANCZOS)
        im.save(cover_dst, format="JPEG", quality=88, optimize=True)


def update_catalog(built_results: dict[str, int]) -> None:
    cat_path = STAGES_DIR / "catalog.json"
    cat = json.loads(cat_path.read_text(encoding="utf-8"))
    items_by_id = {it["id"]: it for it in cat["items"]}
    files_by_path = {f["path"]: f for f in cat["files"]}

    for spec in SCENE_SPECS:
        sid = spec["id"]
        if sid not in built_results:
            continue
        tris = built_results[sid]
        bank = spec["audioBank"]
        audio_res = [
            f"{bank}/audio/main.ogg",
            f"{bank}/audio/main.m4a",
            *[f"{bank}/audio/phrase-0{i}.{ext}" for i in range(1, 9) for ext in ("ogg", "m4a")],
            f"{bank}/audio/space.wav",
        ]
        stage_files = [
            f"{sid}/show.json",
            f"{sid}/premiere/stage.glb",
            f"{sid}/premiere/house.hdr",
        ]
        item = {
            "id": sid,
            "name": spec["name"],
            "resources": audio_res + stage_files,
            "show": f"{sid}/show.json",
            "premiere": {
                "model": f"{sid}/premiere/stage.glb",
                "environment": f"{sid}/premiere/house.hdr",
                "triangles": tris,
            },
            "model": f"{sid}/premiere/stage.glb",
            "environment": f"{sid}/premiere/house.hdr",
            "triangles": tris,
        }
        if sid in items_by_id:
            idx = next(i for i, it in enumerate(cat["items"]) if it["id"] == sid)
            cat["items"][idx] = item
        else:
            cat["items"].append(item)

        lic_rel = f"{sid}/LICENSE.txt"
        for rel in (*stage_files, lic_rel):
            fp = STAGES_DIR / rel
            entry = {
                "path": rel,
                "bytes": fp.stat().st_size,
                "sha256": sha256_file(fp),
                "license": lic_rel,
            }
            if rel in files_by_path:
                idx = next(i for i, f in enumerate(cat["files"]) if f["path"] == rel)
                cat["files"][idx] = entry
            else:
                cat["files"].append(entry)
            files_by_path[rel] = entry

    cat_path.write_text(json.dumps(cat, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def build_one(spec: dict) -> tuple[int, int]:
    t0 = time.time()
    sid = spec["id"]
    sdir = SYSTEM_DIR / spec["source"]
    bdir = sdir / "bundle_unpacked"
    stage_dir = STAGES_DIR / sid
    prem_dir = stage_dir / "premiere"
    work_dir = WORK_ROOT / sid
    prem_dir.mkdir(parents=True, exist_ok=True)
    work_dir.mkdir(parents=True, exist_ok=True)

    assets = load_asset_elements(str(bdir))
    hdr_path = prem_dir / "house.hdr"
    decode_ibl_to_hdr(bdir, assets, hdr_path)

    raw_glb = work_dir / "stage-raw.glb"
    info = build_raw_glb(spec, raw_glb)

    out_glb = prem_dir / "stage.glb"
    tris, final_bytes = optimize_glb(raw_glb, out_glb, spec["simplifyRatio"])

    write_stage_metadata(spec)
    dt = time.time() - t0
    print(
        f"[{sid:18s}] OK in {dt:4.1f}s | nodes={info['nodes']:3d} sky={info['skyMeshes']} "
        f"mats={info['materials']:2d} imgs={info['images']:2d} | "
        f"tris={info['rawTriangles']:,}->{tris:,} | "
        f"glb={final_bytes / 1024 / 1024:.2f} MiB | hdr={hdr_path.stat().st_size / 1024:.0f} KB",
        flush=True,
    )
    return tris, final_bytes


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--scene", action="append", help="Stage id(s) to build (default: all 9)")
    parser.add_argument("--skip-catalog", action="store_true", help="Do not update stages/catalog.json")
    args = parser.parse_args()

    selected = SCENE_SPECS
    if args.scene:
        wanted = set(args.scene)
        selected = [s for s in SCENE_SPECS if s["id"] in wanted or s["source"] in wanted]
        if not selected:
            raise SystemExit(f"No matching scene for {args.scene}")

    built: dict[str, int] = {}
    for spec in selected:
        tris, _ = build_one(spec)
        built[spec["id"]] = tris

    if not args.skip_catalog:
        update_catalog(built)
        print(f"[catalog] Updated ar/content/stages/catalog.json for {len(built)} stage(s).", flush=True)


if __name__ == "__main__":
    main()
