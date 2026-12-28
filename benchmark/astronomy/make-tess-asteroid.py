"""Astropy's side of the TESS asteroid check. See TESS-ASTEROID.md.

make FOLDER         write the small test files, what Astropy reads in them, and the facts that
                    identify the original files below FOLDER
reference FILE...   print what Astropy reads in whole files, as JSON

This script never runs PureJsImage.
"""

import argparse
import gzip
import hashlib
import io
import json
import platform
import statistics
import textwrap
import time
import warnings
from pathlib import Path

import astropy
import numpy as np
from astropy.io import fits
from astropy.wcs import WCS
from astropy.wcs.wcs import WCSLIB_VERSION

HERE = Path(__file__).resolve().parent
TESTS = HERE.parents[1] / "tests/fixtures/tess-asteroid"
FIELDS = ["TIME", "TIMECORR", "TGT_RA", "TGT_DEC", "QUALITY", "TGT_X", "TGT_Y", "FLUX", "FLUX_ERR"]

# Rows count from zero and the end is not included.
PIECES = {
    # Camera 4, CCD 2. The asteroid leaves the detector. All 16 columns.
    "sector72-ccd2": {
        "start": "Algunde_3260.",
        "rows": [
            (26, 29),  # quality flags 2048, 2176 and 2048
            (2529, 2533),  # no flag, 40, 32, no flag
            (2945, 2949),  # two rows with some missing numbers, two with only missing numbers
        ],
        "columns": None,
    },
    # Camera 4, CCD 3. The asteroid enters the detector. The nine fields in more than one batch.
    "sector72-ccd3": {
        "start": "Algunde_3267.",
        "rows": [
            (240, 385),  # 46 rows with only missing numbers, 91 with some, 8 complete
            (2378, 2384),  # two without a flag, 168, 32, two without a flag
        ],
        "columns": FIELDS,
    },
    # Camera 4, CCD 4. All 16 columns.
    "sector92-ccd4": {
        "start": "Algunde_3802.",
        "rows": [
            (2789, 2794),  # no flag, 168, 32, 32, no flag
            (5253, 5254),  # y - TGT_Y is 485.4998, the closest to a half in all files
            (5540, 5545),  # quality flags 2048, 2216, 2080, 2080 and 2048
            (7744, 7748),  # the crop starts below the first detector row, some missing numbers
        ],
        "columns": None,
    },
}


def digest(values):
    """SHA-256 of little-endian float64 numbers with one form of NaN, in the order of the file."""
    values = np.array(values, dtype="<f8", order="C")
    values[np.isnan(values)] = np.nan
    return hashlib.sha256(values.tobytes()).hexdigest()


def reference(data, header):
    """What Astropy finds in the rows of one table."""
    x, y = WCS(header).celestial.world_to_pixel_values(data["TGT_RA"], data["TGT_DEC"])
    missing = np.isnan(data["FLUX"]).sum(axis=(1, 2))
    return {
        "rows": len(data),
        "flagged": int((data["QUALITY"] != 0).sum()),
        "partlyMissing": int(((missing > 0) & (missing < 225)).sum()),
        "allMissing": int((missing == 225).sum()),
        "fields": {name: digest(data[name]) for name in FIELDS},
        "x": x.tolist(),
        "y": y.tolist(),
        "cornerX": np.rint(x - data["TGT_X"]).astype(int).tolist(),
        "cornerY": np.rint(y - data["TGT_Y"]).astype(int).tolist(),
    }


def software():
    return {
        "python": platform.python_version(),
        "astropy": astropy.__version__,
        "numpy": np.__version__,
        "wcslib": WCSLIB_VERSION,
    }


def whole_file(path, runs):
    seconds = []
    for _ in range(runs):
        start = time.perf_counter()
        with fits.open(path, memmap=False) as hdus:
            result = reference(hdus[1].data, hdus[2].header)
            seconds.append(time.perf_counter() - start)
            first = hdus[0].header
            # The checksum cards hold the time of the download in their comments.
            cards = [c.image for c in hdus[2].header.cards if c.keyword not in ("CHECKSUM", "DATASUM")]
    return {
        "name": path.name,
        "target": first["OBJECT"],
        "sector": first["SECTOR"],
        "camera": first["CAMERA"],
        "ccd": first["CCD"],
        "madeBy": f"{first['ORIGIN']}, {first['CREATOR']} {first['PROCVER']}",
        "madeOn": first["DATE"],
        "skyHeader": hashlib.sha256("".join(cards).encode("ascii")).hexdigest(),
        "seconds": statistics.median(seconds),
        **result,
    }


def row_names(ranges):
    return [f"{start} to {end - 1}" if end - start > 1 else str(start) for start, end in ranges]


def table_piece(table, rows, columns):
    """Selected rows and columns of the table with their stored bytes unchanged."""
    header = table.header.copy()
    if columns is not None:
        for card in list(header.cards):
            if card.keyword.rstrip("0123456789") in ("TTYPE", "TFORM", "TUNIT", "TDIM", "TDISP", "TNULL"):
                del header[card.keyword]
    header.add_history(f"Rows {', '.join(row_names(rows))} of {len(table.data)}, counted from 0.")
    header.add_history("Cut with Astropy as a test file. The other HDUs are complete.")
    index = np.concatenate([np.arange(start, end) for start, end in rows])
    names = [name for name in table.columns.names if columns is None or name in columns]
    # A new column for each piece: Astropy changes the arrays of columns that two tables share.
    made = fits.BinTableHDU.from_columns(
        [
            fits.Column(
                name=c.name, format=c.format, unit=c.unit, dim=c.dim, disp=c.disp, null=c.null,
                array=np.array(table.data[c.name][index]),
            )
            for c in (table.columns[name] for name in names)
        ],
        header=header,
    )
    # Astropy writes the current time here. A fixed text gives the same file each time.
    made.add_checksum(when="for the rows of this test file")
    return made, index


def make(folder):
    warnings.simplefilter("error")  # Astropy only warns about a wrong checksum.
    TESTS.mkdir(parents=True, exist_ok=True)
    pieces = {}
    originals = []
    for name, piece in PIECES.items():
        (path,) = folder.rglob(piece["start"] + "*.fits")
        original = path.read_bytes()
        with fits.open(path, memmap=False) as hdus:
            table, index = table_piece(hdus[1], piece["rows"], piece["columns"])
            first, second = (hdus[i].fileinfo() for i in (1, 2))
            # The first and the last HDU are copied byte for byte.
            content = (
                original[: first["hdrLoc"]]
                + table_bytes(table)
                + original[second["hdrLoc"] : second["datLoc"] + second["datSpan"]]
            )
            result = reference(hdus[1].data[index], hdus[2].header)
            with fits.open(io.BytesIO(content), checksum=True) as made:
                for column in made[1].columns.names:
                    if made[1].data[column].tobytes() != hdus[1].data[column][index].tobytes():
                        raise ValueError(f"{name} {column} is not a copy of the original")
                if reference(made[1].data, made[2].header) != result:
                    raise ValueError(f"{name} does not give the values of the original")
        # Without a name and a time the same input gives the same file.
        (TESTS / f"{name}.fits.gz").write_bytes(gzip.compress(content, 9, mtime=0))
        pieces[name] = {
            "source": path.name,
            "sourceRows": row_names(piece["rows"]),
            "columns": len(table.columns),
            **result,
        }
        whole = whole_file(path, 1)
        originals.append(
            {key: whole[key] for key in ("name", "sector", "camera", "ccd", "rows", "skyHeader", "fields")}
        )
    save(TESTS / "expected.json", {"software": software(), "pieces": pieces})
    save(HERE / "tess-asteroid-source.json", {"software": software(), "files": originals})


def save(path, value):
    path.write_text(layout(value, 0, 0) + "\n")


def layout(value, indent, used):
    """JSON in the layout that the formatter of this repository expects."""
    line = json.dumps(value)
    inside = " " * (indent + 2)
    if isinstance(value, dict):
        parts = []
        for key, item in value.items():
            name = f"{json.dumps(key)}: "
            parts.append(f"{inside}{name}{layout(item, indent + 2, indent + 2 + len(name))}")
        return "{\n" + ",\n".join(parts) + "\n" + " " * indent + "}"
    if not isinstance(value, list) or used + len(line) < 100:
        return line
    if all(isinstance(item, (int, float)) for item in value):
        rows = textwrap.fill(line[1:-1], 100, initial_indent=inside, subsequent_indent=inside)
    else:
        rows = ",\n".join(inside + layout(item, indent + 2, indent + 2) for item in value)
    return "[\n" + rows + "\n" + " " * indent + "]"


def table_bytes(table):
    buffer = io.BytesIO()
    fits.HDUList([fits.PrimaryHDU(), table]).writeto(buffer)
    return buffer.getvalue()[2880:]


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawTextHelpFormatter)
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("make").add_argument("folder", type=Path)
    whole = commands.add_parser("reference")
    whole.add_argument("--runs", type=int, default=1)
    whole.add_argument("files", nargs="+", type=Path)
    options = parser.parse_args()
    if options.command == "make":
        make(options.folder)
    else:
        files = [whole_file(path, options.runs) for path in options.files]
        print(json.dumps({"software": software(), "files": files}))


if __name__ == "__main__":
    main()
