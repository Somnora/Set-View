"""Writes one person as a GLB file: one skin, one primitive per material, WebP color textures inside."""
import json
import struct

import numpy as np

FLOAT, U8, I8, U16 = 5126, 5121, 5120, 5123


class Buffers:
    def __init__(self):
        self.data = bytearray()
        self.views, self.accessors = [], []

    def view(self, raw, **extra):
        self.data += b'\0' * (-len(self.data) % 4)
        self.views.append({'buffer': 0, 'byteOffset': len(self.data), 'byteLength': len(raw), **extra})
        self.data += raw
        return len(self.views) - 1

    def accessor(self, a, component, kind, target=None, stride=None, **extra):
        view = self.view(a.tobytes(), **({'target': target} if target else {}), **({'byteStride': stride} if stride else {}))
        self.accessors.append({'bufferView': view, 'componentType': component, 'count': len(a), 'type': kind, **extra})
        return len(self.accessors) - 1


def split(person, material):
    """The triangles of one material as a vertex table: corners that share position, normal and UV share a vertex."""
    pick = person['tri_m'] == material
    v, l = person['tri_v'][pick].ravel(), person['tri_l'][pick].ravel()
    n = np.round(person['loop_n'][l] * 127).astype(np.int8)
    uv = person['loop_uv'][l].copy()
    uv[:, 1] = 1.0 - uv[:, 1]  # glTF counts v from the top
    uv16 = np.round(np.clip(uv, 0, 1) * 65535).astype(np.uint16)
    key = np.column_stack([v, n.astype(np.int64), uv16.astype(np.int64)])
    _, first, index = np.unique(key, axis=0, return_index=True, return_inverse=True)
    order = np.argsort(first)  # keep the artists' vertex order, which is good for the GPU's vertex cache
    rank = np.empty_like(order)
    rank[order] = np.arange(len(order))
    first, index = first[order], rank[index.ravel()]
    return v[first], n[first], uv16[first], index.astype(np.uint16)


def byte_weights(w):
    """Weights as bytes that add up to exactly 255."""
    b = np.floor(w * 255 + 0.5).astype(np.int32)
    b[np.arange(len(b)), np.argmax(b, axis=1)] += 255 - b.sum(axis=1)
    return b.astype(np.uint8)


def write_person(path, person, textures, extras):
    names, parents = [str(n) for n in person['names']], person['parents']
    mats = json.loads(str(person['mats']))
    buf, images, materials, prims = Buffers(), [], [], []
    for i, m in enumerate(mats):
        if not (person['tri_m'] == i).any():
            continue
        v, n, uv, index = split(person, i)
        co = person['co'][v]
        attributes = {
            'POSITION': buf.accessor(co, FLOAT, 'VEC3', 34962, min=co.min(0).tolist(), max=co.max(0).tolist()),
            'NORMAL': buf.accessor(np.column_stack([n, np.zeros(len(n), np.int8)]), I8, 'VEC3', 34962, 4, normalized=True),
            'TEXCOORD_0': buf.accessor(uv, U16, 'VEC2', 34962, 4, normalized=True),
            'JOINTS_0': buf.accessor(person['joints'][v], U8, 'VEC4', 34962, 4),
            'WEIGHTS_0': buf.accessor(byte_weights(person['weights'][v]), U8, 'VEC4', 34962, 4, normalized=True),
        }
        raw, cutout = textures(m['texture'])
        images.append({'bufferView': buf.view(raw), 'mimeType': 'image/webp'})
        kind = m['name'].split('_', 1)[1].lower().replace('a_head', 'head').replace('equpiment', 'equipment').replace('stetoskop', 'stethoscope')
        materials.append({
            'name': 'hair' if kind == 'opacity' else kind,
            'pbrMetallicRoughness': {'baseColorTexture': {'index': len(images) - 1}, 'metallicFactor': 0, 'roughnessFactor': 1},
            **({'alphaMode': 'MASK', 'alphaCutoff': 0.5, 'doubleSided': True} if cutout else {}),
        })
        prims.append({'attributes': attributes, 'indices': buf.accessor(index, U16, 'SCALAR', 34963), 'material': len(materials) - 1})
    # Nodes: 0 the figure, 1 its body, then the bones.
    nodes = [{'name': 'person', 'children': [1, 2]}, {'name': 'body', 'mesh': 0, 'skin': 0}]
    for i, name in enumerate(names):
        nodes.append({'name': name, 'rotation': person['rest_q'][i].tolist(), 'translation': person['rest_p'][i].tolist()})
        kids = [k + 2 for k, p in enumerate(parents) if p == i]
        if kids:
            nodes[-1]['children'] = kids
    inverse = np.linalg.inv(person['rest'].astype(np.float64)).transpose(0, 2, 1).astype(np.float32).reshape(-1, 16)
    inverse[:, [3, 7, 11]], inverse[:, 15] = 0, 1
    gltf = {
        'asset': {'version': '2.0', 'generator': 'SetView scripts/people', 'copyright': 'Microsoft Rocketbox Avatar Library, MIT License, Copyright (c) 2020 Microsoft'},
        'extensionsUsed': ['KHR_mesh_quantization', 'EXT_texture_webp'],
        'extensionsRequired': ['KHR_mesh_quantization', 'EXT_texture_webp'],
        'scene': 0,
        'scenes': [{'nodes': [0]}],
        'nodes': nodes,
        'meshes': [{'name': 'body', 'primitives': prims}],
        'skins': [{'joints': list(range(2, 2 + len(names))), 'skeleton': 2, 'inverseBindMatrices': buf.accessor(inverse, FLOAT, 'MAT4')}],
        'materials': materials,
        'textures': [{'sampler': 0, 'extensions': {'EXT_texture_webp': {'source': i}}} for i in range(len(images))],
        'samplers': [{'magFilter': 9729, 'minFilter': 9987, 'wrapS': 10497, 'wrapT': 10497}],
        'images': images,
        'accessors': buf.accessors,
        'bufferViews': buf.views,
        'extras': extras,
    }
    buf.data += b'\0' * (-len(buf.data) % 4)
    gltf['buffers'] = [{'byteLength': len(buf.data)}]
    head = json.dumps(gltf, separators=(',', ':')).encode()
    head += b' ' * (-len(head) % 4)
    total = 12 + 8 + len(head) + 8 + len(buf.data)
    with open(path, 'wb') as f:
        f.write(struct.pack('<4sII', b'glTF', 2, total) + struct.pack('<I4s', len(head), b'JSON') + head + struct.pack('<I4s', len(buf.data), b'BIN\0') + bytes(buf.data))
    return total, sum(len(split(person, i)[0]) for i in range(len(mats)))
