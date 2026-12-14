"""BioEngine service around core.py. Keep this file thin."""
import sys
from typing import Any, Dict, Optional

from pydantic import Field

import bioengine



@bioengine.app(
    num_cpus=1,
    # CPU-only: omit gpu_memory_mb. For a GPU app pass the VRAM you measured, in MB.
    memory_mb=1024,
    # Pin exact versions before writing logic: changing them later rebuilds the environment.
    pip=["numpy==1.26.4", "scipy==1.13.1"],
    max_ongoing_requests=10,
)
class ObjectCounter:
    @bioengine.smoke_test
    async def known_answer(self) -> None:
        """Runs once when a replica starts. Calls core directly with an image whose
        answer is known, so a broken pipeline shows up in the logs at deploy time.
        Do not call this class's own @bioengine.method from here: a parameter left at
        its Field default would arrive as a FieldInfo object."""
        import core

        for n in (1, 5):
            count = core.count_objects(core.synthetic_image(n_objects=n))[0]
            assert count == n, f"known-answer test failed: counted {count} of {n} objects"
        # print to stderr with flush: these lines reliably reach `bioengine apps status --logs`
        print("known-answer smoke test passed", file=sys.stderr, flush=True)

    @bioengine.method
    async def health(self) -> Dict[str, Any]:
        """No arguments: what a caller (and scripts/verify_app.py) uses to check the service."""
        import core

        count = core.count_objects(core.synthetic_image(n_objects=3))[0]
        return {"status": "ok" if count == 3 else "wrong answer", "known_answer_count": count}

    @bioengine.method
    async def count(
        self,
        image: Any = Field(..., description="2D image as a numpy array (Y, X)."),
        threshold: Optional[float] = Field(None, description="Foreground threshold. Default: mean + 2 SD."),
        return_labels: bool = Field(False, description="Also return the label image."),
    ) -> Dict[str, Any]:
        """Count bright objects in one 2D image."""
        import numpy as np

        import core

        n, labels, areas = core.count_objects(np.asarray(image), threshold=threshold)
        result = {"count": n, "areas": areas}
        if return_labels:
            # Return builtin types only: a numpy object can fail on the caller's side.
            result["labels"] = labels.astype(int).tolist()
        return result
