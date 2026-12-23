"""Write files that hold several images: NetCDF, HDF5 and TIFF."""

from pathlib import Path

import h5py
import netCDF4
import numpy as np
import tifffile

here = Path(__file__).parent
r, c = np.indices((18, 24))
values = (3 * r + c).astype(np.int16)

# A satellite product. Its quality flags come first, and lines of values lie beside the images.
with netCDF4.Dataset(here / "product.nc", "w") as file:
    for name, length in (("y", 18), ("x", 24)):
        file.createDimension(name, length)
        file.createVariable(name, "f4", (name,))[:] = np.arange(length)
    file.createVariable("flags", "u1", ("y", "x"))[:] = r % 4
    file["flags"].units = "1"
    heat = file.createVariable("temperature", "i2", ("y", "x"))
    heat.units = "K"
    heat.set_auto_maskandscale(False)
    heat.setncatts({"scale_factor": np.float64(0.5), "add_offset": np.float64(200)})
    heat[:] = values
    file.createVariable("band", "i4", ())[...] = 13

with h5py.File(here / "volumes.h5", "w", track_order=True) as file:
    file["first/image"] = np.stack([values] * 5)
    file["second/image"] = values.astype(np.float32)[:9, :10]
    file["wavelength"] = np.arange(5.0)

with tifffile.TiffWriter(here / "sizes.tif") as file:
    file.write(values.astype(np.uint16), compression="zlib")
    file.write(values.astype(np.uint8)[:9, :10], compression="zlib")
