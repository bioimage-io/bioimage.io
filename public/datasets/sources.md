# Large public image sources worth indexing

Ranked by how much of each can be annotated in the Colab page today, without copying anything.
"Browser access" was measured on 2026-12-06 with an HTTP request carrying
`Origin: https://bioimage.io` and reading `Access-Control-Allow-Origin`; re-measure before relying
on it. "Ground truth" means labels for the same pixels already exist, which is what makes a
source usable for evaluation and for simulated-annotation experiments.

| # | Source | Format | Licence | Browser access | Ground truth | Indexer | Status |
|---|---|---|---|---|---|---|---|
| 1 | [OpenOrganelle / CellMap](https://openorganelle.janelia.org) FIB-SEM volumes (`s3://janelia-cosem-datasets`) | OME-Zarr 0.4, Zarr v2, zstd and blosc, 128-voxel chunks | CC-BY-4.0 | `*` | yes: per-class instance and semantic label crops, aligned to the EM grid | `openorganelle` | example shipped: [`examples/openorganelle-jrc_hela-2.yaml`](examples/openorganelle-jrc_hela-2.yaml) |
| 2 | [Allen Cell](https://www.allencell.org/data-downloading.html) hiPSC colony timelapses, nuc-morph dataset (`s3://allencell/aics/nuc-morph-dataset`) | OME-Zarr, 5D `tczyx`, blosc | Allen Institute terms of use (index it as `LicenseRef-AllenInstitute-TermsOfUse` with `--license-url https://www.allencell.org/terms-of-use.html`) | `*` | a `seg.ome.zarr` nuclear segmentation sits beside each `raw.ome.zarr`, but on a 2.5x finer grid (4560x3120 against 1824x1248), so it cannot be attached as ground truth pixel for pixel | `ngff` with `--slices 3 --slice-axis t --plane z=21` (5D `tczyx`: fix z, sample t) | example shipped: [`examples/allencell-nucmorph-baseline-colonies.yaml`](examples/allencell-nucmorph-baseline-colonies.yaml) |
| 3 | [Allen Institute for Neural Dynamics](https://registry.opendata.aws/allen-nd-open-data/) light-sheet brains (`s3://aind-open-data`) | OME-Zarr, very large 3D | CC-BY-4.0 | `*` | no | `ngff` with a region and planes, e.g. SmartSPIM `.../processed/OMEZarr/Ex_488_Em_525.zarr/` with `--slices 3 --region 2500,4750,500,500` (250-pixel chunks, region on the grid) | indexes as it stands; slices must be regions (read cost). On SmartSPIM, look at each channel first: one is mostly autofluorescence |
| 4 | [JUMP Cell Painting](https://registry.opendata.aws/cellpainting-gallery/) cpg0016 (`s3://cellpainting-gallery`) | 1080x1080 16-bit TIFF, LZW, one file per channel per field | CC0-1.0 | `*` | no (CellProfiler outlines exist for some sources) | `jump`, from a plate's `load_data.csv` | example shipped: [`examples/jump-cpg0016-source_4-BR00117035.yaml`](examples/jump-cpg0016-source_4-BR00117035.yaml); needs a per-channel file reader in the page before it opens |
| 5 | [CAMELYON16 and 17](https://registry.opendata.aws/camelyon/) H&E whole-slide images (`s3://camelyon-dataset`) | pyramidal tiled TIFF, JPEG, RGB, about 100000x220000 pixels and 1 to 2 GB per slide | CC0-1.0 | `*` | yes: tumour region annotations (XML) and masks | `files` | indexes as it stands; needs a tiled TIFF reader over HTTP ranges in the page before it opens |
| 6 | [Human Protein Atlas](https://www.proteinatlas.org) subcellular images (`images.proteinatlas.org`) | JPEG, one file per channel | CC-BY-SA-3.0 | `*` | no | `files` (URLs from the HPA API) | needs the per-channel file reader, as JUMP |
| 7 | [IDR](https://idr.openmicroscopy.org) and [BioImage Archive](https://www.ebi.ac.uk/bioimage-archive/) OME-NGFF conversions (`uk1s3.embassy.ebi.ac.uk`) | OME-Zarr | mostly CC-BY-4.0, per study | not measurable: the host did not answer from our test machine | per study | `ngff` | re-test the host; the format is already supported |
| 8 | [CZ cryoET Data Portal](https://cryoetdataportal.czscience.com) tomograms (`s3://cryoet-data-portal-public`) | OME-Zarr | CC-BY-4.0 | no header on the bucket listing; objects not yet measured | yes: segmentation masks for many runs | `ngff` | measure an object's CORS before indexing |
| 9 | [EMPIAR](https://www.ebi.ac.uk/empiar/) EM datasets (`ftp.ebi.ac.uk/empiar`, HTTPS) | mostly MRC stacks and raw movies | CC0-1.0 | `*` | rarely | none | MRC is not readable in the page; would need converting, which is a copy |

Not ranked: the EMBL NGFF example store on `s3.embl.de` answers requests but sends no CORS header,
so a browser cannot read it.

## What the ranking rests on

- Rows 1 to 3 are OME-Zarr in a public bucket that a browser may read, which is everything the page
  needs today. Rows 1 and 2 also have labels.
- Rows 4 to 6 are image files. The format and the indexer support them, but the page can only show
  an OME-Zarr image from an index so far: it has no reader that stacks one file per channel
  (rows 4 and 6) or that reads a gigapixel TIFF a tile at a time over the network (row 5).
- Rows 7 and 8 would rank with rows 1 to 3 once their access is confirmed.
