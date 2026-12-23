"""Write small arrays with NumPy, SciPy and h5py. The files name no axes.

Value of row r, column c and color k: (7 r + 3 c + 50 k) % 256.
"""

from pathlib import Path

import h5py
import numpy as np
from scipy.io import savemat

here = Path(__file__).parent
r, c, k = np.indices((12, 16, 3))
colors = ((7 * r + 3 * c + 50 * k) % 256).astype(np.uint8)

np.save(here / "rows.npy", colors[:, :, 0])
np.save(here / "columns.npy", np.asfortranarray(colors[:, :, 0].astype(np.float32)))
np.save(here / "one.npy", colors[:, :, :1])
np.save(here / "colors.npy", colors)
np.save(here / "colors-fortran.npy", np.asfortranarray(colors))
np.save(here / "colors-first.npy", colors.transpose(2, 0, 1))
np.save(here / "colors-uint16.npy", colors.astype(np.uint16))
np.save(here / "colors-float.npy", colors.astype(np.float32))
np.save(here / "opacity.npy", np.dstack([colors, np.full((12, 16), 200, np.uint8)]))
np.save(here / "frames.npy", np.stack([colors[:, :, 0]] * 6))
savemat(here / "colors.mat", {"image": colors})
savemat(here / "frames.mat", {"image": np.stack([colors[:, :, 0]] * 6, axis=2)})
with h5py.File(here / "colors.h5", "w") as file:
    file["image"] = colors
