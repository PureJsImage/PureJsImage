# Count nuclei that touch

This program counts bright cell nuclei on a dark background and measures each one. It runs on the
engine in `src/engine`. The published `purejsimage/blocks` does not have these steps yet.

```json
[
  { "subtractBackground": { "size": 128 } },
  { "threshold": { "above": "li" } },
  { "fillHoles": {} },
  { "split": {} },
  { "objects": {} },
  { "keep": { "area": { "min": 50 } } }
]
```

The table has one row for each nucleus. As pixels, the result holds the number of the nucleus at
each pixel, and 0 for the background. Add `{ "outline": {} }` at the end and look at the picture
before you trust a count.

## What to change for your images

| Step | What it does here | When to change it |
| --- | --- | --- |
| `blur` | Not used | Put `{ "blur": { "sigma": 1 } }` first when single pixels are noisy and one nucleus falls into pieces |
| `subtractBackground` | Removes uneven light. Half of the nuclei were wider than 28 pixels | Use at least twice the width of an object. Add `"percentile": 10` when objects cover half of a cell or more. Use smaller cells when the light changes by more than the brightness of a nucleus within a few cells. A large object along one side of the image is the sign of that. For a steady tilt, use `{ "surface": 1 }` instead |
| `threshold` | `li` finds dim nuclei too | Use `otsu` when dim objects should not count |
| `split` | Separates nuclei that touch. The depth is 1 pixel | Use 2 or 3 when one object is cut into parts |
| `keep` | Drops objects smaller than 50 pixels | Use about a third of the area of a small object. Add `"touchingEdge": false` when you compare sizes |

## How well it works

A nucleus counts as found when it shares more than half of its pixels with one in the published labels.
F1 is 1 when every nucleus is found and nothing else is.

| Images | Program | F1 | The same images with Otsu and watershed in Python |
| --- | --- | ---: | ---: |
| BBBC039, 50 fields that were not used to choose the settings | As above | median 0.932, mean 0.917 | median 0.902, mean 0.887 |
| StarDist `image76`, 209 nuclei | With `blur` first | 0.874 | Not measured |
| StarDist `image76`, 209 nuclei | As above | 0.826 | Not measured |

The settings were chosen on 10 other fields of BBBC039. With `blur` first, the median on those 10
fields falls from 0.960 to 0.943, so use it only for noisy images. The same steps in scikit-image
find the same 219 objects on `image76` and give the same F1.

Two of the 50 fields are below 0.85. The lowest is 0.31, and the Python program gets 0.30 there.
Check the outline of every image that matters.
