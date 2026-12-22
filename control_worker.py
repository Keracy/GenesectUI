"""Offline reference processor. Runs in a separate portable Python process."""
from pathlib import Path
import contextlib
import io
import sys
import struct
import json
from PIL import Image, ImageOps, PngImagePlugin

runtime = Path(__file__).resolve().parent / "control_runtime"
sys.path.insert(0, str(runtime / "packages"))
models = runtime / "models"


def person_boxes(bgr):
    from rtmlib import YOLOX

    detector = YOLOX(str(models / "yolox.onnx"), model_input_size=(640, 640),
                     backend="onnxruntime", device="cpu")
    detector.score_thr = 0.45
    detector.det_mode = "multiclass"
    boxes, classes = detector(bgr)
    return boxes[classes == 0][:12].reshape(-1, 4)


def sdpose_points(image, boxes):
    """Run the bundled ComfyUI extractor locally, without queuing a generation."""
    checkpoint = models / "sdpose_wholebody_fp16.safetensors"
    if not checkpoint.is_file():
        raise ValueError("В папке control_runtime/models нет весов SDPose Wholebody.")
    sys.path.insert(0, str(runtime.parent / "Backend" / "ComfyUI"))
    import numpy as np
    import torch
    import comfy.sd
    import comfy.sample
    from comfy_extras.nodes_sdpose import SDPoseKeypointExtractor

    # Leave a margin around each person for hands and feet. With no detections
    # the extractor processes the entire image as one cropped subject.
    crops = []
    for x1, y1, x2, y2 in boxes:
        dx, dy = .1 * (x2-x1), .1 * (y2-y1)
        crops.append(dict(x=x1-dx, y=y1-dy, width=x2-x1+2*dx, height=y2-y1+2*dy))
    with torch.inference_mode():
        model, _, vae, _ = comfy.sd.load_checkpoint_guess_config(
            str(checkpoint), output_clip=False, output_clipvision=False)
        pixels = torch.from_numpy(np.array(image)).float().unsqueeze(0) / 255
        frames = SDPoseKeypointExtractor.execute(
            model, vae, pixels, batch_size=1, bboxes=[crops]).result[0]

    # The editor uses 134 joints. OpenPose also appends the two body eyes
    # to the 68 facial landmarks, so omit those duplicates.
    people = [person["pose_keypoints_2d"] + person["foot_keypoints_2d"] +
              person["face_keypoints_2d"][:68*3] + person["hand_right_keypoints_2d"] +
              person["hand_left_keypoints_2d"] for person in frames[0]["people"]]
    data = np.asarray(people, dtype=np.float32).reshape(-1, 134, 3)
    return data[:, :, :2], data[:, :, 2]


def pose_map(image, edit=False, sdpose=False):
    import numpy as np

    if not (models / "dwpose.onnx").is_file() and (models / "sdpose_wholebody_fp16.safetensors").is_file():
        sdpose = True
    bgr = np.array(image)[:, :, ::-1].copy()
    boxes = person_boxes(bgr)
    if sdpose:
        points, scores = sdpose_points(image, boxes)
    else:
        from rtmlib import RTMPose
        pose = RTMPose(str(models / "dwpose.onnx"), model_input_size=(288, 384),
                       to_openpose=True, backend="onnxruntime", device="cpu")
        points, scores = pose(bgr, bboxes=boxes)
    # Out-of-frame coordinates must not be sent to the canvas or renderer.
    if sdpose:
        x, y = points.transpose(2, 0, 1)
        scores[~((x >= 0) & (x < image.width) & (y >= 0) & (y < image.height))] = 0
    valid = (scores[:, :14] >= .32).sum(axis=1) >= 4
    if edit:
        w,h = image.size
        return dict(w=w, h=h, face=True, hands=True, people=[
            [[min(w-.1,round(float(x),1)),min(h-.1,round(float(y),1))] if sc>=.32 and 0<=x<w and 0<=y<h else None
             for (x,y),sc in zip(person,conf)] for person,conf in zip(points[valid],scores[valid])])
    if not valid.any():
        name = "SDPose Wholebody" if sdpose else "DWPose"
        raise ValueError(f"{name} не распознал позу. Попробуйте другой кадр или загрузите готовую карту.")
    return pose_image(*image.size,points[valid],scores[valid])


def pose_image(w,h,points,scores):
    import numpy as np
    from rtmlib.visualization.draw import draw_openpose
    from rtmlib.visualization.skeleton import openpose134

    # Bundled draw_openpose reverses joint colors but leaves limb colors in RGB.
    # Compensate for joints only, so the complete buffer is RGB for Pillow.
    joints = {i:dict(info,color=info["color"][::-1]) for i,info in openpose134["keypoint_info"].items()}
    rgb = np.zeros((h,w,3),dtype=np.uint8)
    width = max(1,round(max(w,h)/400))*2
    for person,conf in zip(points,scores):
        rgb = draw_openpose(rgb,person,conf,joints,openpose134["skeleton_info"],
                            kpt_thr=.32,alpha=.6,line_width=width)
    return Image.fromarray(rgb)


def depth_map(image):
    import numpy as np
    import onnxruntime as ort

    path = models / "depth-base.onnx"
    if not path.is_file():
        path = models / "depth.onnx"
    session = ort.InferenceSession(str(path), providers=["CPUExecutionProvider"])
    ratio = min(518/min(image.size), 1008/max(image.size))
    size = tuple(max(14, round(side*ratio/14)*14) for side in image.size)
    rgb = np.asarray(image.resize(size, Image.Resampling.BICUBIC), dtype=np.float32)/255
    rgb = (rgb - [.485,.456,.406]) / [.229,.224,.225]
    batch = np.ascontiguousarray(rgb.transpose(2,0,1)[None], dtype=np.float32)
    depth = session.run(None, {session.get_inputs()[0].name: batch})[0][0]
    depth -= depth.min()
    depth *= 255/max(float(depth.max()), 1e-8)
    return Image.fromarray(depth.clip(0,255).astype('uint8')).resize(image.size, Image.Resampling.BICUBIC)


def encode(image, pose=None):
    out = io.BytesIO()
    image.info.clear()
    info = PngImagePlugin.PngInfo()
    if pose is not None:
        # A manually drawn map can travel through scenes and tabs without losing its joints.
        info.add_text("GenesectPose", json.dumps(pose, separators=(",", ":"), allow_nan=False), zip=True)
    image.save(out, format="PNG", compress_level=3, pnginfo=info)
    return out.getvalue()


def render_pose(data):
    import numpy as np

    w,h,people = data["w"],data["h"],data["people"]
    if (type(w) is not int or type(h) is not int or min(w,h)<16 or
            max(w,h)>min(2048,12*min(w,h))):
        raise ValueError("Недопустимый размер холста.")
    if not isinstance(people,list) or not 1<=len(people)<=12:
        raise ValueError("На холсте должно быть от 1 до 12 фигур.")
    points = np.zeros((len(people),134,2),dtype=np.float32)
    scores = np.zeros((len(people),134),dtype=np.float32)
    for i,person in enumerate(people):
        if not isinstance(person,list) or len(person)!=134:
            raise ValueError("Неверный формат скелета.")
        for j,point in enumerate(person):
            if point is None:
                continue
            if (not isinstance(point,list) or len(point)!=2 or
                    any(type(v) not in (int,float) or not 0<=v<limit for v,limit in zip(point,(w,h)))):
                raise ValueError("Точка за пределами холста.")
            points[i,j] = point
            scores[i,j] = 1
        if scores[i,:18].sum()<2:
            raise ValueError("На каждой фигуре нужны хотя бы две точки тела.")
    if not data.get("face",True):
        scores[:,24:92] = 0
    if not data.get("hands",True):
        scores[:,92:] = 0
    return encode(pose_image(w,h,points,scores), dict(w=w, h=h, people=people,
                  face=bool(data.get("face", True)), hands=bool(data.get("hands", True))))


def process(method, raw):
    if method == "pose-render":
        png = render_pose(json.loads(raw))
        return png,png
    with Image.open(io.BytesIO(raw), formats=["PNG","JPEG","WEBP","BMP"]) as src:
        if src.width*src.height > 40000000 or min(src.size)<16 or max(src.size)>12*min(src.size):
            raise ValueError("Слишком большой или узкий референс. Обрежьте его до 40 Мп и пропорций до 12 к 1.")
        image = ImageOps.exif_transpose(src).convert("RGB")
    image.thumbnail((2048,2048),Image.Resampling.LANCZOS)
    preview = encode(image)
    if method == 'ready':
        return preview, preview
    image.thumbnail((1280,1280),Image.Resampling.LANCZOS)
    if method in ("pose-points", "sdpose-points"):
        return preview,json.dumps(pose_map(image,True,method=="sdpose-points"),allow_nan=False).encode()
    if method == "sdpose":
        return preview, encode(pose_map(image, sdpose=True))
    return preview, encode({"openpose":pose_map, "depth":depth_map}[method](image))


if __name__ == "__main__":
    try:
        with contextlib.redirect_stdout(sys.stderr):
            src, result = process(sys.argv[1], sys.stdin.buffer.read())
        sys.stdout.buffer.write(struct.pack(">I",len(src)) + src + result)
    except Exception as exc:
        print(str(exc), file=sys.stderr)
        sys.exit(1)

