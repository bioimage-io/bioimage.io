"""The analysis itself, as plain functions: no BioEngine, no Ray, no Hypha.

Keep all logic here so `pytest test_core.py` checks it on your machine before any
upload. object_counter.py only adapts these functions to the service.
"""
import numpy as np


def count_objects(image, threshold=None, min_area=4):
    """Count bright connected objects in a 2D image.

    threshold: pixel value above which a pixel is foreground. Default: the mean
    plus two standard deviations of the image.
    Returns (count, label_image, areas).
    """
    from scipy import ndimage

    image = np.asarray(image, dtype=np.float64)
    if image.ndim != 2:
        raise ValueError(f"expected a 2D image, got shape {image.shape}")
    if threshold is None:
        threshold = image.mean() + 2 * image.std()
    labels, n = ndimage.label(image > threshold)
    areas = np.bincount(labels.ravel())[1:]
    keep = np.flatnonzero(areas >= min_area) + 1
    relabelled = np.zeros_like(labels)
    for new, old in enumerate(keep, start=1):
        relabelled[labels == old] = new
    return int(len(keep)), relabelled, [int(a) for a in areas[keep - 1]]


def synthetic_image(n_objects=5, size=128, radius=6, seed=0):
    """A known answer: n_objects bright discs on a noisy background."""
    rng = np.random.default_rng(seed)
    image = rng.normal(10.0, 1.0, (size, size))
    yy, xx = np.mgrid[:size, :size]
    step = size // (n_objects + 1)
    for i in range(n_objects):
        cy, cx = step * (i + 1), (step * (i + 1) * 3) % (size - 2 * radius) + radius
        image[(yy - cy) ** 2 + (xx - cx) ** 2 <= radius ** 2] += 50.0
    return image
