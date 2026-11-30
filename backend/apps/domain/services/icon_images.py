"""Server-side validation and normalization of activity icon images (Pillow).

Only PNG bytes are decoded: ``formats=("PNG",)`` keeps every other Pillow decoder unreachable from an upload. Nothing the client says
(file name, type, size, dimensions) is used. The stored image is a new PNG built from the decoded pixels only, so metadata, text
chunks, colour profiles and any bytes hidden after the image never survive. The original upload is not kept.

Maintenance: check Pillow's security advisories before each deployment (backend/README.md).
"""

import hashlib
from dataclasses import dataclass
from io import BytesIO

from PIL import Image, PngImagePlugin

MAX_ICON_BYTES = 300 * 1024
MAX_ICON_SIDE = 256
_MODES = frozenset({"1", "L", "LA", "P", "PA", "RGB", "RGBA"})

# Compressed text and colour-profile chunks are the only parts of a PNG Pillow inflates before the pixels. This process reads no
# other images, so the library-wide ceilings are lowered to what an icon could ever need.
PngImagePlugin.MAX_TEXT_CHUNK = 64 * 1024
PngImagePlugin.MAX_TEXT_MEMORY = 256 * 1024


class InvalidIconImage(Exception):
    """The bytes are not an acceptable icon. Deliberately carries no decoder detail."""


@dataclass(frozen=True)
class NormalizedIcon:
    data: bytes
    sha256: str
    width: int
    height: int


def _decode(raw):
    with Image.open(BytesIO(raw), formats=("PNG",)) as image:  # reads the header only
        if not (1 <= image.width <= MAX_ICON_SIDE and 1 <= image.height <= MAX_ICON_SIDE):
            raise InvalidIconImage
        if image.mode not in _MODES or getattr(image, "n_frames", 1) != 1:
            raise InvalidIconImage
        image.load()  # decodes every pixel; truncated or corrupted data raises
        return image.convert("RGBA")


def normalize_icon_image(raw):
    """Return a ``NormalizedIcon`` or raise ``InvalidIconImage``. Size, aspect ratio and transparency are preserved."""
    if not 0 < len(raw) <= MAX_ICON_BYTES:
        raise InvalidIconImage
    try:
        decoded = _decode(raw)
    except InvalidIconImage:
        raise
    except Exception as exc:  # any decoder failure means "not an acceptable icon"; never a server error
        raise InvalidIconImage from exc
    clean = Image.frombytes("RGBA", decoded.size, decoded.tobytes())
    if clean.getchannel("A").getextrema()[1] == 0:
        raise InvalidIconImage  # fully transparent: nothing would be visible
    output = BytesIO()
    clean.save(output, "PNG", optimize=True)
    data = output.getvalue()
    if len(data) > MAX_ICON_BYTES:
        raise InvalidIconImage
    return NormalizedIcon(data, hashlib.sha256(data).hexdigest(), clean.width, clean.height)
