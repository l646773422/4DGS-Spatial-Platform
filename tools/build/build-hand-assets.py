#!/usr/bin/env python3
"""Convert Apache-2.0 Ultraleap GenericHand FBX into WebXR 25-joint GLB assets."""

from __future__ import annotations

import json
import math
import os
import struct
import urllib.request
import zlib

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_DIR = os.path.join(ROOT, 'ar', 'vendor', 'hands')
CANDIDATE_CACHE = (
    r'C:\Users\123\.gemini\antigravity-cli\brain\29d8569b-ab04-43f4-a41d-181f79405ce4'
    r'\scratch\hand-prototypes'
)
SOURCE_FBX_URL = (
    'https://media.githubusercontent.com/media/ultraleap/UnityPlugin/develop/'
    'Packages/Tracking/Hands/Runtime/Models/GenericHand/GenericHand.fbx'
)

XR_HAND_JOINTS = [
    'wrist',
    'thumb-metacarpal',
    'thumb-phalanx-proximal',
    'thumb-phalanx-distal',
    'thumb-tip',
    'index-finger-metacarpal',
    'index-finger-phalanx-proximal',
    'index-finger-phalanx-intermediate',
    'index-finger-phalanx-distal',
    'index-finger-tip',
    'middle-finger-metacarpal',
    'middle-finger-phalanx-proximal',
    'middle-finger-phalanx-intermediate',
    'middle-finger-phalanx-distal',
    'middle-finger-tip',
    'ring-finger-metacarpal',
    'ring-finger-phalanx-proximal',
    'ring-finger-phalanx-intermediate',
    'ring-finger-phalanx-distal',
    'ring-finger-tip',
    'pinky-finger-metacarpal',
    'pinky-finger-phalanx-proximal',
    'pinky-finger-phalanx-intermediate',
    'pinky-finger-phalanx-distal',
    'pinky-finger-tip',
]

UL_TO_XR = [
    'Wrist',
    'thumb_meta', 'thumb_a', 'thumb_b', 'thumb_end',
    'index_meta', 'index_a', 'index_b', 'index_c', 'index_end',
    'middle_meta', 'middle_a', 'middle_b', 'middle_c', 'middle_end',
    'ring_meta', 'ring_a', 'ring_b', 'ring_c', 'ring_end',
    'pinky_meta', 'pinky_a', 'pinky_b', 'pinky_c', 'pinky_end',
]

CHILD_OF = {
    1: 2, 2: 3, 3: 4,
    5: 6, 6: 7, 7: 8, 8: 9,
    10: 11, 11: 12, 12: 13, 13: 14,
    15: 16, 16: 17, 17: 18, 18: 19,
    20: 21, 21: 22, 22: 23, 23: 24,
}
PARENT_OF = {v: k for k, v in CHILD_OF.items()}

# Ultraleap GenericHand is authored in cm (16.66 cm wrist->middle_end, 5.80 cm palm width).
# Scaling by 0.0104 (1.04x cm->m) yields a slender 17.33 cm length and 6.03 cm palm width
# aligned to W3C generic-hand wrist anchors.
SCALE = 0.0104
WRIST_ANCHORS = {
    'left': (-0.0373, 0.0560, 0.0081),
    'right': (0.0391, 0.0558, 0.0092),
}
RAW_WRIST_CUTOFF_Y_CM = 0.9


def fetch_source():
    """Return path to cached Ultraleap GenericHand.fbx, downloading if missing."""
    os.makedirs(CANDIDATE_CACHE, exist_ok=True)
    local_path = os.path.join(CANDIDATE_CACHE, 'ultraleap_generic_hand.fbx')
    if os.path.isfile(local_path) and os.path.getsize(local_path) > 10_000:
        return local_path
    print(f'Downloading {SOURCE_FBX_URL} ...')
    req = urllib.request.Request(SOURCE_FBX_URL, headers={'User-Agent': 'Mozilla/5.0'})
    with urllib.request.urlopen(req, timeout=30) as resp:
        data = resp.read()
    if len(data) <= 10_000:
        raise RuntimeError(f'Downloaded GenericHand.fbx unexpectedly small ({len(data)} bytes)')
    with open(local_path, 'wb') as fh:
        fh.write(data)
    return local_path


def read_fbx_binary(path):
    """Parse a Kaydara FBX binary file (supports 32-bit and v7500+ 64-bit offsets)."""
    data = open(path, 'rb').read()
    if data[:20] != b'Kaydara FBX Binary  ':
        raise ValueError(f'Not a binary FBX file: {path}')
    ver = struct.unpack_from('<I', data, 23)[0]
    is64 = ver >= 7500
    pos = 27
    sentinel = b'\x00' * (25 if is64 else 13)

    def read_prop():
        nonlocal pos
        t = chr(data[pos])
        pos += 1
        if t == 'Y':
            val = struct.unpack_from('<h', data, pos)[0]
            pos += 2
            return val
        if t == 'C':
            val = data[pos] != 0
            pos += 1
            return val
        if t == 'I':
            val = struct.unpack_from('<i', data, pos)[0]
            pos += 4
            return val
        if t == 'F':
            val = struct.unpack_from('<f', data, pos)[0]
            pos += 4
            return val
        if t == 'D':
            val = struct.unpack_from('<d', data, pos)[0]
            pos += 8
            return val
        if t == 'L':
            val = struct.unpack_from('<q', data, pos)[0]
            pos += 8
            return val
        if t in ('S', 'R'):
            n = struct.unpack_from('<I', data, pos)[0]
            pos += 4
            raw = data[pos:pos + n]
            pos += n
            return raw.decode('utf-8', 'replace') if t == 'S' else raw
        if t in ('f', 'd', 'l', 'i', 'b', 'c'):
            arr_len, enc, comp_len = struct.unpack_from('<III', data, pos)
            pos += 12
            raw = data[pos:pos + comp_len]
            pos += comp_len
            if enc == 1:
                raw = zlib.decompress(raw)
            fmt = {'f': 'f', 'd': 'd', 'l': 'q', 'i': 'i', 'b': '?', 'c': 'B'}[t]
            return list(struct.unpack(f'<{arr_len}{fmt}', raw))
        raise ValueError(f'Unknown FBX property type {t!r} at byte {pos}')

    def read_node():
        nonlocal pos
        if is64:
            end_off, num_props, prop_len = struct.unpack_from('<QQQ', data, pos)
            pos += 24
        else:
            end_off, num_props, prop_len = struct.unpack_from('<III', data, pos)
            pos += 12
        name_len = data[pos]
        pos += 1
        name = data[pos:pos + name_len].decode('utf-8', 'replace')
        pos += name_len
        if end_off == 0 and num_props == 0 and prop_len == 0 and name_len == 0:
            return None
        props = [read_prop() for _ in range(num_props)]
        children = []
        while pos < end_off:
            if pos + len(sentinel) == end_off and data[pos:end_off] == sentinel:
                pos = end_off
                break
            ch = read_node()
            if ch is None:
                pos = end_off
                break
            children.append(ch)
        pos = end_off
        return (name, props, children)

    roots = []
    while pos < len(data) - 30:
        node = read_node()
        if node is None:
            break
        roots.append(node)
    return ver, roots


def child_node(node, name):
    for ch in node[2]:
        if ch[0] == name:
            return ch
    return None


def vadd(a, b):
    return (a[0] + b[0], a[1] + b[1], a[2] + b[2])


def vsub(a, b):
    return (a[0] - b[0], a[1] - b[1], a[2] - b[2])


def vscale(a, s):
    return (a[0] * s, a[1] * s, a[2] * s)


def vdot(a, b):
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]


def vcross(a, b):
    return (
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    )


def vlen(a):
    return math.sqrt(vdot(a, a))


def vnorm(a):
    length = vlen(a)
    if length <= 1e-9:
        raise ValueError(f'Cannot normalize zero vector {a}')
    return (a[0] / length, a[1] / length, a[2] / length)


def mat4_inv(m):
    a = [
        [m[c * 4 + r] for c in range(4)] + [1.0 if r == i else 0.0 for i in range(4)]
        for r in range(4)
    ]
    for col in range(4):
        piv = max(range(col, 4), key=lambda r: abs(a[r][col]))
        a[col], a[piv] = a[piv], a[col]
        d = a[col][col]
        a[col] = [x / d for x in a[col]]
        for r in range(4):
            if r != col:
                f = a[r][col]
                a[r] = [a[r][k] - f * a[col][k] for k in range(8)]
    return [a[r][4 + c] for c in range(4) for r in range(4)]


def load_ultraleap_source(fbx_path):
    """Extract raw geometry, welded vertex normals, polygons, and skin clusters."""
    _ver, roots = read_fbx_binary(fbx_path)
    objects = next(r for r in roots if r[0] == 'Objects')
    connections = next(r for r in roots if r[0] == 'Connections')

    models = {n[1][0]: n for n in objects[2] if n[0] == 'Model'}
    geom = next(n for n in objects[2] if n[0] == 'Geometry')
    clusters = {
        n[1][0]: n
        for n in objects[2]
        if n[0] == 'Deformer' and len(n[1]) >= 3 and n[1][2] == 'Cluster'
    }

    verts_flat = child_node(geom, 'Vertices')[1][0]
    pvi = child_node(geom, 'PolygonVertexIndex')[1][0]
    nrm_node = child_node(geom, 'LayerElementNormal')
    assert child_node(nrm_node, 'MappingInformationType')[1][0] == 'ByVertice'
    assert child_node(nrm_node, 'ReferenceInformationType')[1][0] == 'Direct'
    nrms_flat = child_node(nrm_node, 'Normals')[1][0]

    num_verts = len(verts_flat) // 3
    assert len(nrms_flat) == num_verts * 3
    positions = [(verts_flat[3 * i], verts_flat[3 * i + 1], verts_flat[3 * i + 2]) for i in range(num_verts)]
    normals = [vnorm((nrms_flat[3 * i], nrms_flat[3 * i + 1], nrms_flat[3 * i + 2])) for i in range(num_verts)]

    polygons = []
    cur = []
    for raw_idx in pvi:
        if raw_idx < 0:
            cur.append(~raw_idx)
            polygons.append(cur)
            cur = []
        else:
            cur.append(raw_idx)
    assert not cur

    # Map Cluster -> LimbNode bone name via OO connections.
    cluster_to_bone = {}
    for conn in connections[2]:
        if conn[0] == 'C' and conn[1][0] == 'OO':
            src, dst = conn[1][1], conn[1][2]
            if dst in clusters and src in models:
                cluster_to_bone[dst] = models[src][1][1].split('\x00')[0]

    assert len(cluster_to_bone) == len(clusters)

    xr_index = {name: i for i, name in enumerate(UL_TO_XR)}
    bone_tl = {}
    vert_weights = [{} for _ in range(num_verts)]
    for cid, cl in clusters.items():
        bname = cluster_to_bone[cid]
        tl = child_node(cl, 'TransformLink')[1][0]
        bone_tl[bname] = tl
        if bname == 'Elbow':
            target_joint = 0
        else:
            assert bname in xr_index, f'Unexpected cluster bone: {bname}'
            target_joint = xr_index[bname]
        idx_node = child_node(cl, 'Indexes')
        wt_node = child_node(cl, 'Weights')
        if idx_node and wt_node:
            for vi, w in zip(idx_node[1][0], wt_node[1][0]):
                if w > 1e-6:
                    vert_weights[vi][target_joint] = vert_weights[vi].get(target_joint, 0.0) + w

    assert all(name in bone_tl for name in UL_TO_XR), 'Missing required Ultraleap bone'
    return positions, normals, polygons, vert_weights, bone_tl


def build_side_glb(side, source, dst_glb_path):
    """Trim cuff, mirror/orient into W3C space, retarget 25 joints, and pack GLB."""
    positions, normals, polygons, vert_weights, bone_tl = source

    kept_old_verts = [i for i, p in enumerate(positions) if p[1] >= RAW_WRIST_CUTOFF_Y_CM]
    old_to_new = {old_i: new_i for new_i, old_i in enumerate(kept_old_verts)}

    # Keep only complete polygons (removes closed forearm cap & forearm ring cleanly)
    # and fan-triangulate quads.
    raw_tris = []
    for poly in polygons:
        if all(vi in old_to_new for vi in poly):
            mapped = [old_to_new[vi] for vi in poly]
            for k in range(1, len(mapped) - 1):
                a, b, c = mapped[0], mapped[k], mapped[k + 1]
                raw_tris.append((a, c, b) if side == 'right' else (a, b, c))

    # Re-index only vertices actually referenced by kept triangles.
    used = sorted({vi for tri in raw_tris for vi in tri})
    compact_map = {old_new: final_i for final_i, old_new in enumerate(used)}
    final_old_verts = [kept_old_verts[u] for u in used]
    new_indices = []
    for a, b, c in raw_tris:
        new_indices.extend((compact_map[a], compact_map[b], compact_map[c]))

    def rot(v):
        # Proper rotation (det=+1) for left hand; X-mirror (det=-1) for right hand.
        return (-v[2], -v[1], -v[0]) if side == 'left' else (v[2], -v[1], -v[0])

    wrist_raw = bone_tl['Wrist'][12:15]
    translation = vsub(WRIST_ANCHORS[side], vscale(rot(wrist_raw), SCALE))

    def xform_p(p):
        return vadd(vscale(rot(p), SCALE), translation)

    def xform_n(n):
        return vnorm(rot(n))

    new_pos = [xform_p(positions[v]) for v in final_old_verts]
    new_nrm = [xform_n(normals[v]) for v in final_old_verts]

    new_joints = []
    new_weights = []
    for v in final_old_verts:
        pairs = sorted(vert_weights[v].items(), key=lambda kv: kv[1], reverse=True)[:4]
        wsum = sum(w for _, w in pairs)
        assert wsum > 1e-5, f'Vertex {v} has zero skin weight after cleanup'
        pairs = [(j, w / wsum) for j, w in pairs]
        while len(pairs) < 4:
            pairs.append((0, 0.0))
        new_joints.append(tuple(j for j, _ in pairs))
        new_weights.append(tuple(w for _, w in pairs))

    # Build exact right-handed W3C rest frames (X = Y x Z, Y = dorsal, -Z = distal).
    jpos = [xform_p(bone_tl[bname][12:15]) for bname in UL_TO_XR]
    sign = -1.0 if side == 'left' else 1.0
    new_ibms = []
    for j in range(25):
        if j == 0:
            neg_z = (0.0, -1.0, 0.0)
            d_hint = (sign, 0.0, 0.0)
        else:
            if j in CHILD_OF:
                neg_z = vnorm(vsub(jpos[CHILD_OF[j]], jpos[j]))
                src_bone = UL_TO_XR[j]
            else:
                p = PARENT_OF[j]
                neg_z = vnorm(vsub(jpos[j], jpos[p]))
                src_bone = UL_TO_XR[p]
            tl = bone_tl[src_bone]
            ul_neg_y = (-tl[4], -tl[5], -tl[6])
            d_hint = vnorm(rot(ul_neg_y))
        z_axis = vscale(neg_z, -1.0)
        y_proj = vsub(d_hint, vscale(z_axis, vdot(d_hint, z_axis)))
        y_axis = vnorm(y_proj)
        x_axis = vnorm(vcross(y_axis, z_axis))
        det = vdot(vcross(x_axis, y_axis), z_axis)
        assert abs(det - 1.0) < 1e-5, f'Non-orthonormal joint frame {j}: det={det}'
        rest_mat = [
            x_axis[0], x_axis[1], x_axis[2], 0.0,
            y_axis[0], y_axis[1], y_axis[2], 0.0,
            z_axis[0], z_axis[1], z_axis[2], 0.0,
            jpos[j][0], jpos[j][1], jpos[j][2], 1.0,
        ]
        new_ibms.append(mat4_inv(rest_mat))

    # Verify winding consistency against vertex normals.
    aligned = 0
    flipped = 0
    for i in range(0, len(new_indices), 3):
        a, b, c = new_indices[i], new_indices[i + 1], new_indices[i + 2]
        fn = vcross(vsub(new_pos[b], new_pos[a]), vsub(new_pos[c], new_pos[a]))
        an = vadd(vadd(new_nrm[a], new_nrm[b]), new_nrm[c])
        if vdot(fn, an) >= 0.0:
            aligned += 1
        else:
            flipped += 1
    assert flipped == 0, f'{side} triangle winding flip detected: {flipped} flipped tris'

    # Pack clean 4-attribute binary GLB (POSITION, NORMAL, JOINTS_0, WEIGHTS_0).
    chunks = bytearray()

    def append_chunk(raw_bytes):
        while len(chunks) % 4 != 0:
            chunks.append(0)
        offset = len(chunks)
        chunks.extend(raw_bytes)
        return offset, len(raw_bytes)

    pos_off, pos_len = append_chunk(b''.join(struct.pack('<3f', *p) for p in new_pos))
    nrm_off, nrm_len = append_chunk(b''.join(struct.pack('<3f', *n) for n in new_nrm))
    jts_off, jts_len = append_chunk(b''.join(struct.pack('<4B', *jj) for jj in new_joints))
    wts_off, wts_len = append_chunk(b''.join(struct.pack('<4f', *ww) for ww in new_weights))
    idx_off, idx_len = append_chunk(struct.pack(f'<{len(new_indices)}H', *new_indices))
    ibm_off, ibm_len = append_chunk(b''.join(struct.pack('<16f', *m) for m in new_ibms))
    while len(chunks) % 4 != 0:
        chunks.append(0)

    pmin = [min(p[k] for p in new_pos) for k in range(3)]
    pmax = [max(p[k] for p in new_pos) for k in range(3)]
    vcount = len(new_pos)

    joint_nodes = [{'name': name} for name in XR_HAND_JOINTS]
    joint_nodes[0]['children'] = [1, 5, 10, 15, 20]
    for parent_idx, child_idx in CHILD_OF.items():
        joint_nodes[parent_idx]['children'] = [child_idx]
    nodes = joint_nodes + [{'name': f'virtual_hand_{side}', 'mesh': 0, 'skin': 0}]

    gltf_doc = {
        'asset': {
            'version': '2.0',
            'generator': '4D-Editing-Results tools/build-hand-assets.py',
        },
        'scene': 0,
        'scenes': [{'nodes': [0, 25]}],
        'nodes': nodes,
        'skins': [{'inverseBindMatrices': 5, 'joints': list(range(25)), 'skeleton': 0}],
        'meshes': [{
            'name': f'hand_{side}',
            'primitives': [{
                'attributes': {
                    'POSITION': 0,
                    'NORMAL': 1,
                    'JOINTS_0': 2,
                    'WEIGHTS_0': 3,
                },
                'indices': 4,
            }],
        }],
        'bufferViews': [
            {'buffer': 0, 'byteOffset': pos_off, 'byteLength': pos_len, 'target': 34962},
            {'buffer': 0, 'byteOffset': nrm_off, 'byteLength': nrm_len, 'target': 34962},
            {'buffer': 0, 'byteOffset': jts_off, 'byteLength': jts_len, 'target': 34962},
            {'buffer': 0, 'byteOffset': wts_off, 'byteLength': wts_len, 'target': 34962},
            {'buffer': 0, 'byteOffset': idx_off, 'byteLength': idx_len, 'target': 34963},
            {'buffer': 0, 'byteOffset': ibm_off, 'byteLength': ibm_len},
        ],
        'accessors': [
            {'bufferView': 0, 'componentType': 5126, 'count': vcount, 'type': 'VEC3', 'min': pmin, 'max': pmax},
            {'bufferView': 1, 'componentType': 5126, 'count': vcount, 'type': 'VEC3'},
            {'bufferView': 2, 'componentType': 5121, 'count': vcount, 'type': 'VEC4'},
            {'bufferView': 3, 'componentType': 5126, 'count': vcount, 'type': 'VEC4'},
            {'bufferView': 4, 'componentType': 5123, 'count': len(new_indices), 'type': 'SCALAR'},
            {'bufferView': 5, 'componentType': 5126, 'count': 25, 'type': 'MAT4'},
        ],
        'buffers': [{'byteLength': len(chunks)}],
    }

    json_bytes = json.dumps(gltf_doc, separators=(',', ':')).encode('utf-8')
    while len(json_bytes) % 4 != 0:
        json_bytes += b' '
    total_len = 12 + 8 + len(json_bytes) + 8 + len(chunks)
    with open(dst_glb_path, 'wb') as out:
        out.write(struct.pack('<III', 0x46546C67, 2, total_len))
        out.write(struct.pack('<II', len(json_bytes), 0x4E4F534A))
        out.write(json_bytes)
        out.write(struct.pack('<II', len(chunks), 0x004E4942))
        out.write(chunks)

    wrist_y = [p[1] for i, p in enumerate(new_pos) if new_joints[i][0] == 0 or p[1] > 0.045]
    palm_center = [p for p in new_pos if abs(p[1] - 0.025) < 0.015 and abs(p[2] - 0.008) < 0.015]
    print(
        f'[{side}] verts={vcount} tris={len(new_indices)//3} aligned={aligned} flipped={flipped} '
        f'size={os.path.getsize(dst_glb_path):,} B | wristY=[{min(wrist_y):.4f},{max(wrist_y):.4f}] '
        f'| cuffMaxY={pmax[1]:.4f} | palmCenterVerts={len(palm_center)}'
    )


def main():
    os.makedirs(OUT_DIR, exist_ok=True)
    fbx_path = fetch_source()
    source = load_ultraleap_source(fbx_path)
    build_side_glb('left', source, os.path.join(OUT_DIR, 'left.glb'))
    build_side_glb('right', source, os.path.join(OUT_DIR, 'right.glb'))


if __name__ == '__main__':
    main()
