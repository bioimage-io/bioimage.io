"""Known-answer tests: run `pytest test_core.py` before every upload."""
import numpy as np
import pytest

from core import count_objects, synthetic_image


@pytest.mark.parametrize("n", [1, 5, 9])
def test_counts_known_number_of_objects(n):
    count, labels, areas = count_objects(synthetic_image(n_objects=n))
    assert count == n
    assert labels.max() == n and len(areas) == n


def test_empty_image_has_no_objects():
    assert count_objects(np.full((64, 64), 10.0), threshold=20.0)[0] == 0


def test_refuses_3d_input():
    with pytest.raises(ValueError):
        count_objects(np.zeros((2, 8, 8)))
