"""Four-way photographic orientation; model inputs/labels follow the upstream v2 export."""

import hashlib
from pathlib import Path
from typing import Any

import numpy as np
import onnxruntime as ort
from huggingface_hub import hf_hub_download
from PIL import Image, ImageOps

from immich_ml.models.base import InferenceModel
from immich_ml.schemas import ModelFormat, ModelSource, ModelTask, ModelType, Shape, VisualOptions

MODEL_NAME = "EfficientNetV2-Orientation-v2"
MODEL_REPO = "DuarteBarbosa/deep-image-orientation-detection"
MODEL_REVISION = "9bc7687b9fd5152e220084ca23e13e7fa1daec38"
MODEL_FILE = "orientation_model_v2_0.9882.onnx"
MODEL_SHA256 = "cffe911c1dff47fbfbbd90110aaab9c07134645c460d35b3ae8832079bea91ba"
SIZE = 384
CORRECTIONS_CLOCKWISE = (0, 90, 180, 270)


def prepare_image(image: Image.Image) -> np.ndarray:
    image = ImageOps.exif_transpose(image)
    if image.mode not in ("RGB", "L"):
        rgba = image.convert("RGBA")
        image = Image.new("RGB", rgba.size, "white")
        image.paste(rgba, mask=rgba.getchannel("A"))
    else:
        image = image.convert("RGB")
    # Upstream v2 validation transform: square resize to 416, then central 384 crop.
    image = image.resize((SIZE + 32, SIZE + 32), Image.Resampling.BILINEAR)
    image = image.crop((16, 16, SIZE + 16, SIZE + 16))
    array = np.asarray(image, dtype=np.float32) / 255.0
    array = (array - np.array([0.485, 0.456, 0.406], dtype=np.float32)) / np.array(
        [0.229, 0.224, 0.225], dtype=np.float32
    )
    return np.ascontiguousarray(array.transpose(2, 0, 1)[None])


def orientation_result(logits: np.ndarray) -> dict[str, float | int]:
    values = np.asarray(logits, dtype=np.float64).reshape(-1)
    if values.shape != (4,) or not np.isfinite(values).all():
        raise ValueError("Orientation model must return four finite logits")
    probabilities = np.exp(values - values.max())
    probabilities /= probabilities.sum()
    order = np.argsort(probabilities)
    best, second = int(order[-1]), int(order[-2])
    return {
        "angle": CORRECTIONS_CLOCKWISE[best],
        "confidence": float(probabilities[best]),
        "margin": float(probabilities[best] - probabilities[second]),
    }


class OrientationSession:
    """Use the model's original ONNX graph, without CLIP-specific graph rewrites."""

    shapes = (Shape(batch=1, height=SIZE, width=SIZE),)
    batches = (1,)
    normalizes_input = False

    def __init__(self, path: Path) -> None:
        options = ort.SessionOptions()
        options.intra_op_num_threads = 2
        options.inter_op_num_threads = 1
        self.session = ort.InferenceSession(str(path), sess_options=options, providers=["CPUExecutionProvider"])

    def for_shape(self, shape: Shape) -> Any:
        return self

    def get_inputs(self) -> Any:
        return self.session.get_inputs()

    def get_outputs(self) -> Any:
        return self.session.get_outputs()

    def get_metadata(self) -> dict[str, str]:
        return self.session.get_modelmeta().custom_metadata_map

    def run(self, output_names: Any, input_feed: Any, run_options: Any = None) -> Any:
        return self.session.run(output_names, input_feed, run_options)

    def warm(self) -> None:
        self.run(None, {self.get_inputs()[0].name: np.zeros((1, 3, SIZE, SIZE), dtype=np.float32)})


class OrientationClassifier(InferenceModel[VisualOptions]):
    depends = []
    identity = (ModelType.VISUAL, ModelTask.ORIENTATION)
    sources = (ModelSource.ORIENTATION,)

    @property
    def _model_format_default(self) -> ModelFormat:
        return ModelFormat.ONNX

    @property
    def model_path(self) -> Path:
        return self.model_dir / MODEL_FILE

    def download(self) -> None:
        if not self.cached:
            self.model_dir.mkdir(parents=True, exist_ok=True)
            hf_hub_download(MODEL_REPO, MODEL_FILE, revision=MODEL_REVISION, local_dir=self.model_dir)
        with self.model_path.open("rb") as stream:
            actual = hashlib.file_digest(stream, "sha256").hexdigest()
        if actual != MODEL_SHA256:
            raise ValueError("Orientation model checksum mismatch; remove the cached model and download it again")

    def _load(self) -> OrientationSession:
        return OrientationSession(self.model_path)

    def _predict(self, image: Image.Image, options: VisualOptions) -> dict[str, float | int]:
        session = self.session.for_shape(Shape(batch=1, height=SIZE, width=SIZE))
        logits = session.run(None, {session.get_inputs()[0].name: prepare_image(image)})[0]
        return orientation_result(logits)
