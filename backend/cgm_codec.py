"""Binary CGM readers (ISO/IEC 8632-3). Big-endian."""

from __future__ import annotations

import gzip
import struct
from dataclasses import dataclass, field


@dataclass
class Precisions:
    integer: int = 16
    real_mode: str = "fixed"
    real_whole: int = 16
    real_frac: int = 16
    vdc_integer: int = 16
    vdc_real_mode: str = "fixed"
    vdc_real_whole: int = 16
    vdc_real_frac: int = 16
    index: int = 16
    colour: int = 8
    colour_index: int = 8
    vdc_type: str = "integer"
    colour_mode: str = "indexed"
    colour_table: list[tuple[int, int, int]] = field(
        default_factory=lambda: [(255, 255, 255), (0, 0, 0), (255, 0, 0), (0, 255, 0), (0, 0, 255)]
    )


class Reader:
    def __init__(self, data: bytes):
        self.data = data
        self.offset = 0

    @property
    def remaining(self) -> int:
        return len(self.data) - self.offset

    def u8(self) -> int:
        v = self.data[self.offset]
        self.offset += 1
        return v

    def u16(self) -> int:
        v = struct.unpack_from(">H", self.data, self.offset)[0]
        self.offset += 2
        return v

    def slice(self, n: int) -> bytes:
        s = self.data[self.offset : self.offset + n]
        self.offset += n
        return s


class ParamReader:
    def __init__(self, data: bytes, p: Precisions):
        self.data = data
        self.p = p
        self.offset = 0

    @property
    def remaining(self) -> int:
        return len(self.data) - self.offset

    def integer(self) -> int:
        if self.p.integer == 8:
            v = self.data[self.offset]
            self.offset += 1
            return v - 256 if v > 127 else v
        if self.p.integer == 32:
            v = struct.unpack_from(">i", self.data, self.offset)[0]
            self.offset += 4
            return v
        v = struct.unpack_from(">h", self.data, self.offset)[0]
        self.offset += 2
        return v

    def index(self) -> int:
        if self.p.index <= 8:
            v = self.data[self.offset]
            self.offset += 1
            return v
        v = struct.unpack_from(">h", self.data, self.offset)[0]
        self.offset += 2
        return v

    def enumerated(self) -> int:
        v = struct.unpack_from(">h", self.data, self.offset)[0]
        self.offset += 2
        return v

    def real(self) -> float:
        return self._read_real(self.p.real_mode, self.p.real_whole, self.p.real_frac)

    def vdc(self) -> float:
        if self.p.vdc_type == "integer":
            if self.p.vdc_integer == 32:
                v = struct.unpack_from(">i", self.data, self.offset)[0]
                self.offset += 4
                return float(v)
            v = struct.unpack_from(">h", self.data, self.offset)[0]
            self.offset += 2
            return float(v)
        return self._read_real(self.p.vdc_real_mode, self.p.vdc_real_whole, self.p.vdc_real_frac)

    def point(self) -> tuple[float, float]:
        return self.vdc(), self.vdc()

    def colour(self) -> str:
        if self.p.colour_mode == "direct":
            def channel() -> int:
                if self.p.colour <= 8:
                    v = self.data[self.offset]
                    self.offset += 1
                    return v
                v = struct.unpack_from(">H", self.data, self.offset)[0]
                self.offset += 2
                mx = (1 << self.p.colour) - 1
                return round((v / mx) * 255)

            return rgb_hex(channel(), channel(), channel())
        ix = self.data[self.offset] if self.p.colour_index <= 8 else self.index()
        if self.p.colour_index <= 8:
            self.offset += 1
        c = self.p.colour_table[ix] if 0 <= ix < len(self.p.colour_table) else (0, 0, 0)
        return rgb_hex(*c)

    def string(self) -> str:
        if self.offset >= len(self.data):
            return ""
        ln = self.data[self.offset]
        self.offset += 1
        if ln == 255:
            chunks = bytearray()
            more = True
            while more and self.offset + 1 < len(self.data):
                part = self.u16_local()
                more = (part & 0x8000) != 0
                plen = part & 0x7FFF
                chunks.extend(self.data[self.offset : self.offset + plen])
                self.offset += plen
            return chunks.decode("utf-8", errors="replace")
        raw = self.data[self.offset : self.offset + ln]
        self.offset += ln
        return raw.decode("utf-8", errors="replace")

    def u16_local(self) -> int:
        v = struct.unpack_from(">H", self.data, self.offset)[0]
        self.offset += 2
        return v

    def sdr(self) -> list[tuple[int, list[str | float]]]:
        if self.offset >= len(self.data):
            return []
        ln = self.data[self.offset]
        self.offset += 1
        if ln == 255:
            ln = self.u16_local()
        end = min(len(self.data), self.offset + ln)
        inner = ParamReader(self.data[self.offset : end], self.p)
        self.offset = end
        members: list[tuple[int, list[str | float]]] = []
        if inner.remaining < 2:
            return members
        n = inner.integer()
        for _ in range(n):
            if inner.remaining <= 0:
                break
            typ = inner.index()
            count = inner.integer()
            values: list[str | float] = []
            for _j in range(count):
                values.append(read_sdr_value(inner, typ))
            members.append((typ, values))
        return members

    def _read_real(self, mode: str, whole: int, frac: int) -> float:
        if mode == "float":
            if whole + frac <= 32:
                v = struct.unpack_from(">f", self.data, self.offset)[0]
                self.offset += 4
                return float(v)
            v = struct.unpack_from(">d", self.data, self.offset)[0]
            self.offset += 8
            return float(v)
        bits = whole + frac
        if bits <= 32:
            v = struct.unpack_from(">i", self.data, self.offset)[0]
            self.offset += 4
            return v / (2**frac)
        self.offset += 8
        return 0.0


def read_sdr_value(r: ParamReader, typ: int) -> str | float:
    if typ in (13, 14):
        return r.string()
    if typ in (5, 6):
        return float(r.integer())
    if typ in (11, 4, 8):
        return float(r.index())
    if typ == 9:
        return r.real()
    if typ == 16:
        return r.vdc()
    return r.string()


def read_command(r: Reader) -> tuple[int, int, bytes] | None:
    if r.remaining < 2:
        return None
    header = r.u16()
    cls = (header >> 12) & 0xF
    eid = (header >> 5) & 0x7F
    ln = header & 0x1F
    if ln == 31:
        chunks = bytearray()
        more = True
        while more and r.remaining >= 2:
            part = r.u16()
            more = (part & 0x8000) != 0
            plen = part & 0x7FFF
            chunks.extend(r.slice(plen))
            if plen % 2 == 1 and r.remaining:
                r.u8()
        return cls, eid, bytes(chunks)
    params = r.slice(ln)
    if ln % 2 == 1 and r.remaining:
        r.u8()
    return cls, eid, params


def maybe_gunzip(data: bytes) -> bytes:
    if len(data) >= 2 and data[0] == 0x1F and data[1] == 0x8B:
        return gzip.decompress(data)
    return data


def rgb_hex(r: int, g: int, b: int) -> str:
    return f"#{r:02x}{g:02x}{b:02x}"


def vdc_bytes(p: Precisions) -> int:
    if p.vdc_type == "integer":
        return (4 if p.vdc_integer == 32 else 2) * 2
    bits = p.vdc_real_whole + p.vdc_real_frac
    return (4 if bits <= 32 else 8) * 2
