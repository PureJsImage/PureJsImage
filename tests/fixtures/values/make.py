"""Write small grids of numbers with a scale and an offset, and what netCDF4 reads from them.

The number in row r, column c is 40 r + 7 c - 600, and three numbers mean that nothing was measured.
A value is 0.005 x number + 290, in kelvin.
"""

from pathlib import Path

import netCDF4
import numpy as np
import zarr
from scipy.io import netcdf_file

here = Path(__file__).parent
r, c = np.indices((30, 40))
numbers = (40 * r + 7 * c - 600).astype(np.int16)
numbers[3, 4] = numbers[3, 5] = numbers[20, 0] = -32768
packing = {"scale_factor": np.float64(0.005), "add_offset": np.float64(290), "units": "K"}
degrees = {"y": ("degrees_north", 50 - 0.5 * np.arange(30)), "x": ("degrees_east", 5 + 0.5 * np.arange(40))}

with netCDF4.Dataset(here / "packed.nc", "w") as file:
    for name, (unit, values) in degrees.items():
        file.createDimension(name, len(values))
        file.createVariable(name, "f8", (name,))[:] = values
        file[name].units = unit
    made = file.createVariable("temperature", "i2", ("y", "x"), fill_value=-32768, chunksizes=(16, 16), zlib=True)
    made.set_auto_maskandscale(False)
    made.setncatts(packing)
    made[:] = numbers

with netcdf_file(here / "classic.nc", "w") as file:
    for name, (unit, values) in degrees.items():
        file.createDimension(name, len(values))
        file.createVariable(name, "f8", (name,))[:] = values
        file.variables[name].units = unit
    made = file.createVariable("temperature", "i2", ("y", "x"))
    made._FillValue = np.int16(-32768)
    for name, value in packing.items():
        setattr(made, name, value)
    made[:] = numbers

# Two more markers and a range of valid numbers. All three are stored numbers.
with netCDF4.Dataset(here / "ranged.nc", "w") as file:
    for name, (unit, values) in degrees.items():
        file.createDimension(name, len(values))
        file.createVariable(name, "f8", (name,))[:] = values
        file[name].units = unit
    made = file.createVariable("temperature", "i2", ("y", "x"), fill_value=-32768, zlib=True)
    made.set_auto_maskandscale(False)
    made.setncatts(packing | {"missing_value": np.array([-365, 120], np.int16), "valid_range": np.array([-500, 700], np.int16)})
    made[:] = numbers

# 32-bit numbers with the largest value that they have, and a negative scale.
with netCDF4.Dataset(here / "wide.nc", "w") as file:
    file.createDimension("row", 2)
    file.createDimension("column", 3)
    made = file.createVariable("depth", "i4", ("row", "column"), fill_value=-1)
    made.set_auto_maskandscale(False)
    made.setncatts({"scale_factor": np.float64(-0.25), "add_offset": np.float64(1), "units": "m"})
    made[:] = [[2147483647, 2, -1], [0, -2147483648, 5]]

array = zarr.create_array(
    here / "packed.zarr",
    data=numbers,
    chunks=(30, 40),
    fill_value=-32768,
    dimension_names=("y", "x"),
    # xarray writes the marker as an attribute too. The fill value alone is for chunks without data.
    attributes={"_FillValue": -32768, "scale_factor": 0.005, "add_offset": 290.0, "units": "K"},
    overwrite=True,
)

for name in ("packed", "classic", "ranged"):
    with netCDF4.Dataset(here / f"{name}.nc") as file:
        values = np.ma.filled(file["temperature"][:].astype(np.float64), np.nan)
    np.save(here / f"{name}.npy", values.astype(np.float32))
with netCDF4.Dataset(here / "wide.nc") as file:
    np.save(here / "wide.npy", np.ma.filled(file["depth"][:].astype(np.float64), np.nan))
