"""Generate multi-size .ico icons and Windows amd64 COFF .syso resource file."""

import json
import math
import os
import struct
import zlib
from pathlib import Path


def clamp(v: float, lo: float = 0.0, hi: float = 255.0) -> int:
    return int(max(lo, min(hi, round(v))))


def blend(dst: tuple[int, int, int, int], src: tuple[int, int, int, int]) -> tuple[int, int, int, int]:
    sr, sg, sb, sa = src
    if sa == 0:
        return dst
    if sa == 255:
        return src
    dr, dg, db, da = dst
    fa = sa / 255.0
    ba = da / 255.0
    out_a = fa + ba * (1.0 - fa)
    if out_a <= 1e-6:
        return (0, 0, 0, 0)
    r = (sr * fa + dr * ba * (1.0 - fa)) / out_a
    g = (sg * fa + dg * ba * (1.0 - fa)) / out_a
    b = (sb * fa + db * ba * (1.0 - fa)) / out_a
    return (clamp(r), clamp(g), clamp(b), clamp(out_a * 255.0))


def smoothstep(edge0: float, edge1: float, x: float) -> float:
    if edge1 == edge0:
        return 0.0
    t = max(0.0, min(1.0, (x - edge0) / (edge1 - edge0)))
    return t * t * (3.0 - 2.0 * t)


def render_icon_rgba(size: int, badge: str | None) -> bytes:
    """Render an anti-aliased Microsoft Rewards Assistant icon at `size`x`size` RGBA."""
    px = bytearray(size * size * 4)
    cx = (size - 1) / 2.0
    cy = (size - 1) / 2.0
    scale = size / 64.0

    # Badge position (bottom-right)
    bx = 49.0 * scale
    by = 49.0 * scale
    br_outer = 13.0 * scale
    br_inner = 9.5 * scale

    for y in range(size):
        for x in range(size):
            # Normalized coords around 64x64 design grid
            nx = (x + 0.5) / scale
            ny = (y + 0.5) / scale

            col = (0, 0, 0, 0)

            # Rounded square / squircle background (#4F46E5 -> #2563EB gradient)
            dx = abs(nx - 32.0) - 18.0
            dy = abs(ny - 32.0) - 18.0
            sdf_bg = math.hypot(max(dx, 0.0), max(dy, 0.0)) + min(max(dx, dy), 0.0) - 10.0
            if sdf_bg < 1.0:
                alpha_bg = smoothstep(0.8, -0.8, sdf_bg)
                t = max(0.0, min(1.0, (nx + ny) / 128.0))
                r = int(79 * (1 - t) + 37 * t)
                g = int(70 * (1 - t) + 99 * t)
                b = int(229 * (1 - t) + 235 * t)
                # Subtle inner highlight ring
                if sdf_bg > -2.0:
                    r = min(255, r + 24)
                    g = min(255, g + 24)
                    b = min(255, b + 15)
                col = blend(col, (r, g, b, clamp(alpha_bg * 255)))

            # Ribbon tails under medal
            if 34.0 <= ny <= 53.0:
                if abs((nx - 24.5) + (ny - 38.0) * 0.25) < 4.0 and nx < 32.0:
                    col = blend(col, (239, 68, 68, 255))
                if abs((nx - 39.5) - (ny - 38.0) * 0.25) < 4.0 and nx >= 32.0:
                    col = blend(col, (220, 38, 38, 255))

            # Gold medal outer circle
            dist_medal = math.hypot(nx - 32.0, ny - 28.0)
            sdf_medal = dist_medal - 15.0
            if sdf_medal < 1.0:
                alpha_m = smoothstep(0.8, -0.8, sdf_medal)
                # Warm gold gradient
                gt = max(0.0, min(1.0, (ny - 13.0) / 30.0))
                mr = int(253 * (1 - gt) + 245 * gt)
                mg = int(224 * (1 - gt) + 158 * gt)
                mb = int(71 * (1 - gt) + 11 * gt)
                col = blend(col, (mr, mg, mb, clamp(alpha_m * 255)))

            # Inner medal ring
            if 10.2 <= dist_medal <= 12.2:
                ring_a = 1.0 - abs(dist_medal - 11.2)
                col = blend(col, (180, 83, 9, clamp(ring_a * 160)))

            # 4-point sparkle star in medal center
            sx = abs(nx - 32.0)
            sy = abs(ny - 28.0)
            star_d = (sx / 7.5) ** 0.65 + (sy / 7.5) ** 0.65
            if star_d < 1.05:
                sa = smoothstep(1.05, 0.85, star_d)
                col = blend(col, (255, 255, 255, clamp(sa * 245)))

            # Status badge
            if badge in ("running", "alert"):
                db = math.hypot((x + 0.5) - bx, (y + 0.5) - by)
                if db < br_outer + 1.0:
                    oa = smoothstep(br_outer + 0.8, br_outer - 0.8, db)
                    col = blend(col, (255, 255, 255, clamp(oa * 255)))
                if db < br_inner + 1.0:
                    ia = smoothstep(br_inner + 0.8, br_inner - 0.8, db)
                    bc = (16, 185, 129) if badge == "running" else (245, 158, 11)
                    col = blend(col, (bc[0], bc[1], bc[2], clamp(ia * 255)))

            idx = (y * size + x) * 4
            px[idx : idx + 4] = bytes(col)
    return bytes(px)


def encode_png(size: int, rgba: bytes) -> bytes:
    raw = bytearray()
    stride = size * 4
    for y in range(size):
        raw.append(0)  # filter type 0
        raw.extend(rgba[y * stride : (y + 1) * stride])

    def chunk(tag: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    ihdr = struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)
    idat = zlib.compress(bytes(raw), 9)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", idat) + chunk(b"IEND", b"")


def encode_dib_icon(size: int, rgba: bytes) -> bytes:
    """Encode a 32-bit BGRA DIB icon image (BITMAPINFOHEADER + bottom-up BGRA + 1bpp AND mask)."""
    header = struct.pack(
        "<IIIHHIIIIII",
        40,  # biSize
        size,  # biWidth
        size * 2,  # biHeight (XOR + AND)
        1,  # biPlanes
        32,  # biBitCount
        0,  # biCompression (BI_RGB)
        0,  # biSizeImage
        0,
        0,
        0,
        0,
    )
    xor_rows = bytearray()
    and_rows = bytearray()
    and_stride = ((size + 31) // 32) * 4
    for y in range(size - 1, -1, -1):
        row_and = bytearray(and_stride)
        for x in range(size):
            r, g, b, a = rgba[(y * size + x) * 4 : (y * size + x) * 4 + 4]
            xor_rows.extend((b, g, r, a))
            if a == 0:
                row_and[x >> 3] |= 0x80 >> (x & 7)
        and_rows.extend(row_and)
    return header + bytes(xor_rows) + bytes(and_rows)


def build_ico_and_entries(badge: str | None) -> tuple[bytes, list[tuple[int, bytes]]]:
    sizes = [16, 32, 48, 256]
    images: list[tuple[int, bytes]] = []
    for sz in sizes:
        rgba = render_icon_rgba(sz, badge)
        if sz == 256:
            images.append((sz, encode_png(sz, rgba)))
        else:
            images.append((sz, encode_dib_icon(sz, rgba)))

    # Write standalone .ico file
    header = struct.pack("<HHH", 0, 1, len(images))
    dir_entries = bytearray()
    offset = 6 + 16 * len(images)
    for sz, data in images:
        w = 0 if sz == 256 else sz
        h = 0 if sz == 256 else sz
        dir_entries.extend(struct.pack("<BBBBHHII", w, h, 0, 0, 1, 32, len(data), offset))
        offset += len(data)
    ico_bytes = header + bytes(dir_entries) + b"".join(data for _, data in images)
    return ico_bytes, images


def build_coff_rsrc_syso(icon_groups: list[tuple[int, list[tuple[int, bytes]]]], manifest_bytes: bytes) -> bytes:
    """Build a valid Windows amd64 COFF .syso containing RT_ICON, RT_GROUP_ICON, and RT_MANIFEST."""
    # Flatten icons into individual RT_ICON entries
    rt_icon_items: list[tuple[int, bytes]] = []
    rt_group_items: list[tuple[int, bytes]] = []
    next_icon_id = 1

    for group_id, images in icon_groups:
        grp_header = struct.pack("<HHH", 0, 1, len(images))
        grp_entries = bytearray()
        for sz, img_data in images:
            icon_id = next_icon_id
            next_icon_id += 1
            rt_icon_items.append((icon_id, img_data))
            w = 0 if sz == 256 else sz
            h = 0 if sz == 256 else sz
            grp_entries.extend(struct.pack("<BBBBHHIH", w, h, 0, 0, 1, 32, len(img_data), icon_id))
        rt_group_items.append((group_id, grp_header + bytes(grp_entries)))

    # Resource tree: type_id -> [(item_id, lang_id, payload)]
    tree: list[tuple[int, list[tuple[int, int, bytes]]]] = [
        (3, [(item_id, 0x0409, data) for item_id, data in sorted(rt_icon_items, key=lambda x: x[0])]),
        (14, [(item_id, 0x0409, data) for item_id, data in sorted(rt_group_items, key=lambda x: x[0])]),
        (24, [(1, 0x0409, manifest_bytes)]),
    ]
    tree.sort(key=lambda x: x[0])

    def dir_header(n_id: int) -> bytes:
        return struct.pack("<IIHHHH", 0, 0, 0, 0, 0, n_id)

    def dir_entry(name_or_id: int, offset: int, is_dir: bool) -> bytes:
        val = (0x80000000 | offset) if is_dir else offset
        return struct.pack("<II", name_or_id, val)

    # Calculate directory table sizes first
    root_size = 16 + 8 * len(tree)
    type_dirs_offset = root_size
    type_dirs_size = sum(16 + 8 * len(items) for _, items in tree)
    lang_dirs_offset = type_dirs_offset + type_dirs_size
    total_items = sum(len(items) for _, items in tree)
    lang_dirs_size = total_items * (16 + 8)
    data_entries_offset = lang_dirs_offset + lang_dirs_size
    data_entries_size = total_items * 16
    payloads_offset = (data_entries_offset + data_entries_size + 7) & ~7

    rsrc = bytearray()
    # 1. Root directory
    rsrc.extend(dir_header(len(tree)))
    cur_type_dir = type_dirs_offset
    for type_id, items in tree:
        rsrc.extend(dir_entry(type_id, cur_type_dir, True))
        cur_type_dir += 16 + 8 * len(items)

    # 2. Type directories
    cur_lang_dir = lang_dirs_offset
    for _, items in tree:
        rsrc.extend(dir_header(len(items)))
        for item_id, _, _ in items:
            rsrc.extend(dir_entry(item_id, cur_lang_dir, True))
            cur_lang_dir += 16 + 8

    # 3. Lang directories
    cur_data_entry = data_entries_offset
    for _, items in tree:
        for _, lang_id, _ in items:
            rsrc.extend(dir_header(1))
            rsrc.extend(dir_entry(lang_id, cur_data_entry, False))
            cur_data_entry += 16

    # 4. Data entries + payloads + relocations
    relocs = bytearray()
    payloads = bytearray()
    cur_payload = payloads_offset
    for _, items in tree:
        for _, _, data in items:
            entry_pos = len(rsrc)
            rsrc.extend(struct.pack("<IIII", cur_payload, len(data), 0, 0))
            # IMAGE_RELOCATION: VirtualAddress (OffsetToData field), SymbolTableIndex=0 (.rsrc), Type=3 (ADDR32NB)
            relocs.extend(struct.pack("<IIH", entry_pos, 0, 3))
            payloads.extend(data)
            pad = (8 - (len(data) % 8)) % 8
            payloads.extend(b"\x00" * pad)
            cur_payload += len(data) + pad

    while len(rsrc) < payloads_offset:
        rsrc.append(0)
    rsrc.extend(payloads)

    # COFF file layout: FileHeader(20) + SectionHeader(40) + RawData + Relocs + SymbolTable(18) + StringTable(4)
    raw_offset = 60
    reloc_offset = raw_offset + len(rsrc)
    symtab_offset = reloc_offset + len(relocs)

    coff_hdr = struct.pack(
        "<HHIIIHH",
        0x8664,  # IMAGE_FILE_MACHINE_AMD64
        1,  # NumberOfSections
        0,
        symtab_offset,
        1,  # 1 symbol (.rsrc)
        0,
        0,
    )
    sec_hdr = struct.pack(
        "<8sIIIIIIHHI",
        b".rsrc\x00\x00\x00",
        0,
        0,
        len(rsrc),
        raw_offset,
        reloc_offset,
        0,
        total_items,
        0,
        0x40000040,  # INITIALIZED_DATA | MEM_READ
    )
    # Symbol 0: .rsrc static section symbol (18 bytes)
    sym = struct.pack("<8sIHHBB", b".rsrc\x00\x00\x00", 0, 1, 0, 3, 0)
    strtab = struct.pack("<I", 4)

    return coff_hdr + sec_hdr + bytes(rsrc) + bytes(relocs) + sym + strtab


def main() -> None:
    here = Path(__file__).resolve().parent
    tray_dir = here.parent
    raw_version = json.loads((tray_dir.parents[1] / 'package.json').read_text(encoding='utf-8'))['version']
    version = '.'.join((raw_version.split('.') + ['0', '0', '0'])[:4])

    icons = [
        (1, "idle", None),
        (2, "running", "running"),
        (3, "alert", "alert"),
    ]

    icon_groups: list[tuple[int, list[tuple[int, bytes]]]] = []
    for gid, name, badge in icons:
        ico_bytes, entries = build_ico_and_entries(badge)
        (here / f"{name}.ico").write_bytes(ico_bytes)
        icon_groups.append((gid, entries))

    manifest = f"""<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<assembly xmlns="urn:schemas-microsoft-com:asm.v1" manifestVersion="1.0" xmlns:asmv3="urn:schemas-microsoft-com:asm.v3">
  <assemblyIdentity version="{version}" processorArchitecture="amd64" name="MicrosoftRewardsAssistant.Tray" type="win32"/>
  <description>Microsoft Rewards 自动化助手</description>
  <dependency>
    <dependentAssembly>
      <assemblyIdentity type="win32" name="Microsoft.Windows.Common-Controls" version="6.0.0.0" processorArchitecture="*" publicKeyToken="6595b64144ccf1df" language="*"/>
    </dependentAssembly>
  </dependency>
  <asmv3:application>
    <asmv3:windowsSettings>
      <dpiAware xmlns="http://schemas.microsoft.com/SMI/2005/WindowsSettings">true/pm</dpiAware>
      <dpiAwareness xmlns="http://schemas.microsoft.com/SMI/2016/WindowsSettings">PerMonitorV2</dpiAwareness>
    </asmv3:windowsSettings>
  </asmv3:application>
  <trustInfo xmlns="urn:schemas-microsoft-com:asm.v3">
    <security>
      <requestedPrivileges>
        <requestedExecutionLevel level="asInvoker" uiAccess="false"/>
      </requestedPrivileges>
    </security>
  </trustInfo>
</assembly>
""".encode("utf-8")

    syso = build_coff_rsrc_syso(icon_groups, manifest)
    (tray_dir / "rsrc_windows_amd64.syso").write_bytes(syso)
    print(f"Generated icons and {tray_dir / 'rsrc_windows_amd64.syso'} ({len(syso)} bytes)")


if __name__ == "__main__":
    main()
