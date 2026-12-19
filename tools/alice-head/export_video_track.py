#!/usr/bin/env python3
"""Exports Alice's per-frame GNM track from a video fit as JSON for the orb head.

Same video fitting pipeline as gnm/prediction/examples/fit_gnm_to_video.py, but
instead of only rendering the mesh overlay it dumps what the fitter solved:
per-frame expression coefficients (mapped to the orb's morph channels, scaled
the same way the browser scales alice-head.bin morph deltas), plus the head
joint's rotation relative to the first frame.

Output: alice-head-track.json
  {"fps": 25, "duration": 3.0,
   "names": ["mouthOpen", ..., "browDown"],
   "rotNames": ["x", "y", "z"],
   "frames": [[7 morph influences, 3 axis-angle rotation values], ...]}
"""
import json
import os
import pathlib
import sys

GNM_DIR = pathlib.Path(os.environ.get("GNM_DIR", "/Users/ioanganton/Desktop/alice/gnm"))
sys.path.insert(0, str(GNM_DIR))
os.environ.setdefault("DRJIT_LIBLLVM_PATH", "/opt/homebrew/opt/llvm@21/lib/libLLVM.dylib")

import numpy as np  # noqa: E402

from gnm.prediction import gnm_loader  # noqa: E402
from gnm.prediction.fitter import collection as collection_module  # noqa: E402
from gnm.prediction.fitter import first_order_fitter  # noqa: E402
from gnm.prediction.fitter import forward  # noqa: E402
from gnm.prediction.fitter import parameters as parameters_module  # noqa: E402
from gnm.prediction.fitter import routing  # noqa: E402
from gnm.prediction.fitter import parameter_container  # noqa: E402
from gnm.prediction.fitter import sample_data_loader  # noqa: E402
from gnm.prediction.fitter.losses import face_losses  # noqa: E402
from gnm.prediction.fitter.processors import box as box_processor  # noqa: E402
from gnm.prediction.fitter.processors import gmr as gmr_processor  # noqa: E402
from gnm.prediction.fitter.processors import intrinsics  # noqa: E402
from gnm.prediction.fitter.processors import landmark_weights  # noqa: E402
from gnm.prediction.fitter.processors import landmarks as landmarks_processor  # noqa: E402
from gnm.prediction.fitter.processors import pipeline as pipeline_module  # noqa: E402
from gnm.prediction.fitter.processors import pnp_initializer  # noqa: E402
from gnm.prediction.fitter.scenarios import collection_builder  # noqa: E402
from gnm.prediction.fitter.scenarios import presets  # noqa: E402
from gnm.prediction.fitter.scenarios import scenario  # noqa: E402
from gnm.prediction.fitter.visualization import gnm_mesh  # noqa: E402
from gnm.prediction.models import catalog  # noqa: E402
from gnm.prediction.predictors import gmr, landmarks  # noqa: E402
from gnm.prediction.predictors.detectors import sliding_window_detector  # noqa: E402
from gnm.prediction.predictors.trackers import landmark_tracker  # noqa: E402
from gnm.shape import gnm_jax, gnm_numpy  # noqa: E402

INPUT = pathlib.Path(sys.argv[1])
OUT = pathlib.Path(sys.argv[2])
FPS = float(sys.argv[3]) if len(sys.argv) > 3 else 25.0

# The same expression morph channels AliceHead.tsx drives (see export_mesh.py).
MORPHS = [
    ("mouthOpen", [(201, 1.0)]),
    ("mouthWide", [(216, 1.0)]),
    ("mouthSpread", [(206, 1.0)]),
    ("smile", [(200, 1.0)]),
    ("blink", [(0, -0.5), (100, -0.5)]),
    ("browsUp", [(0, 1.0), (100, 1.0)]),
    ("browDown", [(1, 1.0), (101, 1.0)]),
]


def _rodrigues(v):
    """Axis-angle vector -> 3x3 rotation matrix."""
    theta = float(np.linalg.norm(v))
    if theta < 1e-9:
        return np.eye(3)
    k = np.asarray(v, dtype=np.float64) / theta
    K = np.array([[0, -k[2], k[1]], [k[2], 0, -k[0]], [-k[1], k[0], 0]])
    return np.eye(3) + np.sin(theta) * K + (1 - np.cos(theta)) * (K @ K)


def _axis_angle(R):
    """3x3 rotation matrix -> axis-angle vector."""
    cos = np.clip((np.trace(R) - 1) / 2, -1.0, 1.0)
    theta = float(np.arccos(cos))
    if theta < 1e-9:
        return np.zeros(3)
    axis = np.array([R[2, 1] - R[1, 2], R[0, 2] - R[2, 0], R[1, 0] - R[0, 1]])
    n = np.linalg.norm(axis)
    if n < 1e-9:  # theta ~ pi: derive the axis from the diagonal
        axis = np.sqrt(np.maximum((np.diag(R) + 1) / 2, 0))
    return axis / (np.linalg.norm(axis) or 1.0) * theta


# 1. Load video frames.
sample = sample_data_loader.load_sample(str(INPUT))
num_frames, height, width = sample.images.shape[:3]
print(f"Loaded {num_frames} frames {width}x{height}", flush=True)

# 2. Load GLR, GMR, and GNM Head models.
landmark_model = landmarks.LandmarkModel.from_remote(
    version=gnm_numpy.GNMMajorVersion.V4,
    variant=gnm_numpy.GNMVariant.HEAD,
    preset=catalog.LandmarkModelPreset("vit_large"),
)
gmr_model = gmr.GMRModel.from_remote(
    version=gnm_numpy.GNMMajorVersion.V4,
    variant=gnm_numpy.GNMVariant.HEAD,
    preset=catalog.GMRModelPreset("vit_large"),
    signature="inference_with_camera_to_image",
)
gnm_np = gnm_loader.load_gnm_from_remote(
    gnm_numpy.GNM, version=gnm_numpy.GNMMajorVersion.V4, variant=gnm_numpy.GNMVariant.HEAD
)
gnm_jnp = gnm_jax.GNM.from_gnm(gnm_np)

# 3. The same video fitting pipeline as the example.
detector = sliding_window_detector.SlidingWindowDetector(model=landmark_model)
tracker = landmark_tracker.LandmarkTracker(model=landmark_model, detector=detector, verbose=True)
builder = collection_builder.CollectionBuilder.from_scenario(
    scenario.Scenario.SINGLE_PERSON_VIDEO,
    gnm_np=gnm_np,
    image_processor=sample.image_processor,
)
fitter = first_order_fitter.FirstOrderFitter(
    stages=presets.video_preset(),
    forward_fn=lambda parameters, collection: forward.landmark_fitting_forward(
        gnm_jnp=gnm_jnp, parameters=parameters, collection=collection
    ),
    losses=face_losses.build_face_loss(gnm_np=gnm_np),
    verbose=True,
)
pipeline = pipeline_module.ProcessorPipeline(
    processors=(
        builder.processors[0],
        box_processor.DetectorTrackerBoxProcessor(tracker=tracker),
        landmarks_processor.DenseLandmarksProcessor(model=landmark_model, refinement_steps=1),
        *builder.processors[1:],
        landmark_weights.OutOfFrameWeightsProcessor(),
        intrinsics.IntrinsicsFromImageSizeProcessor(),
        gmr_processor.GMRProcessor(model=gmr_model, gnm_np=gnm_np),
        pnp_initializer.GNMPnPInitializer(gnm_np=gnm_np),
        fitter,
    )
)
print("Running video GNM Head fitting...", flush=True)
_, fitted_parameters = pipeline.process(collection_module.Collection(), parameters_module.FittingParameters())

# 4. Resolve the fitted parameters per frame.
def _key(name):
    return routing.Key(
        f"parameters.gnm.{name}",
        access=routing.Access.READ,
        payload_type=parameter_container.Parameter,
        optional=True,
    )


gnm_parameters = gnm_mesh._resolve_gnm_parameters(  # pylint: disable=protected-access
    parameters=fitted_parameters,
    gnm_np=gnm_np,
    identity_key=_key("identity"),
    expression_key=_key("expression"),
    rotations_key=_key("rotations"),
    translation_key=_key("translation"),
)
expr = np.asarray(gnm_parameters.expression[0].value, dtype=np.float32).reshape(-1, gnm_np.expression_dim)
rot = np.asarray(gnm_parameters.rotations[0].value, dtype=np.float32).reshape(-1, gnm_np.num_joints, 3)
identity = np.asarray(gnm_parameters.identity[0].value, dtype=np.float32).reshape(-1)
translation = np.asarray(gnm_parameters.translation[0].value, dtype=np.float32).reshape(-1, 3)
print(f"expression {expr.shape}  rotations {rot.shape}", flush=True)

# The raw fit, kept: every later tweak of the track is instant from this file.
np.savez(
    OUT.with_name("alice-head-fit-raw.npz"),
    expression=expr,
    rotations=rot,
    translation=translation,
    identity=identity,
    fps=np.float32(FPS),
)

# 5. Morph scale: what influence 1 means in the browser (2 cm max vertex travel).
basis = np.asarray(gnm_np.expression_basis, dtype=np.float32).reshape(gnm_np.expression_dim, -1)
names, scales = [], []
for name, parts in MORPHS:
    unit = np.zeros(basis.shape[1], dtype=np.float64)
    for i, w in parts:
        unit += w * basis[i].astype(np.float64)
    max_disp = float(np.linalg.norm(unit.reshape(-1, 3), axis=1).max())
    names.append(name)
    scales.append(max_disp / 0.02)  # coefficient -> browser influence
print("morph scales:", dict(zip(names, [round(s, 4) for s in scales])), flush=True)

# The head chain: neck and head carry the turn together.
joint_names = list(getattr(gnm_np, "joint_names", ()) or ())
def _joint(*wanted):
    return next((i for i, n in enumerate(joint_names) if str(n).lower() in wanted), None)
head_chain = [j for j in (_joint("neck"), _joint("head")) if j is not None] or [gnm_np.num_joints - 1]
print(f"joints: {joint_names} -> head chain {head_chain}", flush=True)

def _chain_rotation(rot_frame):
    R = np.eye(3)
    for j in head_chain:
        R = R @ _rodrigues(rot_frame[j])
    return R

# Rotations relative to the first frame (the head's rest pose in this clip).
R0 = _chain_rotation(rot[0])

# The video fit smooths blinks almost flat in the expression PCA, so measure
# them where they live: the eyelid aperture of the fitted mesh per frame.
template = np.asarray(gnm_np.template_vertex_positions)
group_names = list(gnm_np.vertex_group_names)
eyeball = np.zeros(template.shape[0], dtype=bool)
for name in ("left_eye", "right_eye"):
    if name in group_names:
        eyeball |= np.asarray(gnm_np.vertex_groups[group_names.index(name)]) > 0.5
eye_center = template[eyeball].mean(axis=0)
near = (np.linalg.norm(template - eye_center, axis=1) < 0.09) & ~eyeball
upper_lid = near & (template[:, 1] > eye_center[1])
lower_lid = near & (template[:, 1] < eye_center[1])

def _aperture(expr_vec):
    verts = np.asarray(gnm_np(identity=identity, expression=expr_vec))
    return float(verts[upper_lid][:, 1].mean() - verts[lower_lid][:, 1].mean())

ap = np.array([_aperture(expr[f]) for f in range(expr.shape[0])])
open_ref, closed_ref = float(np.percentile(ap, 75)), float(ap.min())
if open_ref - closed_ref > 0.003:
    blink_curve = np.clip((open_ref - ap) / (open_ref - closed_ref), 0, 1) * 0.85
else:
    blink_curve = np.zeros_like(ap)
print(f"aperture: open {open_ref:.4f} closed {closed_ref:.4f} max blink {blink_curve.max():.2f}", flush=True)

frames = []
for f in range(expr.shape[0]):
    coeffs = {name: sum(w * float(expr[f, i]) for i, w in parts) for name, parts in MORPHS}
    values = [coeffs[name] * scales[k] for k, name in enumerate(names)]
    values[names.index("blink")] = float(blink_curve[f])
    R = _chain_rotation(rot[f]) @ R0.T
    values.extend(float(v) for v in _axis_angle(R))
    frames.append([round(v, 5) for v in values])

track = {
    "fps": FPS,
    "duration": round(expr.shape[0] / FPS, 4),
    "names": names,
    "rotNames": ["x", "y", "z"],
    "frames": frames,
}
OUT.parent.mkdir(parents=True, exist_ok=True)
OUT.write_text(json.dumps(track, separators=(",", ":")))
print(f"Saved {len(frames)} frames to {OUT}", flush=True)
