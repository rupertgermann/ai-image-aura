"""Derive Metal image-only VAEs for the launcher's two pinned Wan-style checkpoints."""

import hashlib
import json
import struct
import sys
import tempfile
from pathlib import Path


# SHA-256 of the original and of an independently exported single-frame reference.
CHECKSUMS = {
    "wan_2.1_vae.safetensors": (
        "2fc39d31359a4b0a64f55876d8ff7fa8d780956ae2cb13463b0223e15148976b",
        "e102e482195151ea91feee35b8586a758baecd3a074950faa18171c1d234bae3",
    ),
    "qwen_image_layered_vae.safetensors": (
        "c5320595fc61859ccdd0282184208f7b781c983b8ce4c6bc3e7723a807d3d28d",
        "76d51e1c2e4de386b94f4d012863c0aec2bf29ce5cfc886079b957b66005e817",
    ),
}


def cache_path(directory, name):
    return directory / f"{Path(name).stem}.single-frame-v1.safetensors"


def convert(source):
    offset = 8 + int.from_bytes(source[:8], "little")
    header = json.loads(source[8:offset])
    header.pop("__metadata__", None)
    weights = memoryview(source)[offset:]
    output = bytearray()
    for tensor in header.values():
        start, end = tensor["data_offsets"]
        data = weights[start:end]
        position = len(output)
        if tensor["shape"][2:] == [3, 3, 3]:
            # Each image (including each Qwen layer) has two zero-padded past frames.
            # Keep the final 3x3 BF16 plane per channel pair to select sd.cpp's 2D path.
            tensor["shape"][2] = 1
            for (plane,) in struct.iter_unpack("36x18s", data):
                output.extend(plane)
        else:
            output.extend(data)
        tensor["data_offsets"] = [position, len(output)]
    encoded = json.dumps(header, separators=(",", ":")).encode()
    encoded += b" " * (-len(encoded) % 8)
    return struct.pack("<Q", len(encoded)) + encoded + output


def prepare(source, directory):
    original, expected = CHECKSUMS[source.name]
    target = cache_path(directory, source.name)
    data = source.read_bytes()
    if hashlib.sha256(data).hexdigest() != original:
        raise ValueError(f"unrecognized {source.name}")
    if target.is_file() and hashlib.sha256(target.read_bytes()).hexdigest() == expected:
        return target
    result = convert(data)
    if hashlib.sha256(result).hexdigest() != expected:
        raise ValueError(f"unexpected conversion result for {source.name}")
    directory.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=directory) as tmp:
        staged = Path(tmp) / target.name
        staged.write_bytes(result)
        staged.replace(target)
    return target


if __name__ == "__main__":
    try:
        print(prepare(Path(sys.argv[1]), Path(sys.argv[2])))
    except (OSError, ValueError) as error:
        sys.exit(str(error))
