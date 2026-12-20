from types import SimpleNamespace
from unittest.mock import Mock

import numpy as np
import pytest
from PIL import Image

from immich_ml.models.base import InferenceEntry
from immich_ml.models.orientation import MODEL_NAME, OrientationClassifier, orientation_result, prepare_image
from immich_ml.pipeline import PipelineRequest
from immich_ml.schemas import ModelTask, VisualOptions


@pytest.mark.parametrize("index,angle", list(enumerate([0, 90, 180, 270])))
def test_clockwise_corrections(index: int, angle: int) -> None:
    logits = np.full((1, 4), -20, dtype=np.float32)
    logits[0, index] = 20
    result = orientation_result(logits)
    assert result["angle"] == angle
    assert result["confidence"] > 0.999
    assert result["margin"] > 0.999


def test_abstention_scores() -> None:
    assert orientation_result(np.zeros(4))["confidence"] == 0.25
    assert orientation_result(np.zeros(4))["margin"] == 0


@pytest.mark.parametrize("logits", [np.array([np.nan, 0, 0, 1]), np.array([np.inf, 0, 1, 2]), np.zeros(3)])
def test_invalid_outputs(logits: np.ndarray) -> None:
    with pytest.raises(ValueError, match="four finite logits"):
        orientation_result(logits)


def test_preprocessing_matches_normalized_rgb() -> None:
    image = Image.new("RGB", (100, 200), "red")
    result = prepare_image(image)
    assert result.shape == (1, 3, 384, 384)
    assert result.dtype == np.float32
    assert result.flags.c_contiguous
    np.testing.assert_allclose(result[0, :, 0, 0], [(1 - 0.485) / 0.229, -0.456 / 0.224, -0.406 / 0.225], rtol=1e-5)


def test_transparent_background_is_white() -> None:
    result = prepare_image(Image.new("RGBA", (100, 100), (0, 0, 0, 0)))
    assert np.all(result > 1)


def test_pipeline_validation() -> None:
    from pydantic import TypeAdapter

    pipeline = TypeAdapter(PipelineRequest).validate_python({"orientation": {"visual": {"modelName": MODEL_NAME}}})
    entry = next(pipeline.entries())
    assert entry.model is OrientationClassifier
    assert entry.model.identity[1] == ModelTask.ORIENTATION
    with pytest.raises(ValueError):
        InferenceEntry(OrientationClassifier, "arbitrary-model-url", VisualOptions())


def test_cached_runtime_inference() -> None:
    graph = Mock()
    graph.get_inputs.return_value = [SimpleNamespace(name="input")]
    graph.run.return_value = [np.array([[0, 10, 0, 0]], dtype=np.float32)]
    session = Mock()
    session.for_shape.return_value = graph
    model = OrientationClassifier(MODEL_NAME, session=session)
    assert model.predict(Image.new("RGB", (500, 300)), options=VisualOptions())["angle"] == 90
    assert graph.run.call_args.args[1]["input"].shape == (1, 3, 384, 384)
