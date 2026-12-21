"""Convert pinned research checkpoints locally. Do not publish the generated assets."""
from pathlib import Path
import hashlib
import json
import sys
import urllib.request

ROOT = Path(__file__).resolve().parents[1] / ".qa"
OUT = ROOT / "models"
OUT.mkdir(parents=True, exist_ok=True)
REV = "b7500b848f84ad7f86e277b4612563b69f4f88f9"
FILES = {
    "LICENSE": "a2d16c386a18fc6c88ce0ff9d4593082f74a041c96e92ca9e2d89731955f1e1c",
    "neural_methods/model/EfficientPhys.py": "384b01b5c99d6d280b5ddb9e2358631f89747e40e3181b6a174e26d6e74798c9",
    "neural_methods/model/TS_CAN.py": "987b7e39be59016b136fc71c146b5a71ba1b22d28695fb1cfe6a7307f6dd5ce1",
    "final_model_release/PURE_EfficientPhys.pth": "e65a962e07bcac32a668e6acb9f8ed43cdb1b01cfb97262654dc5b55c0cf3a49",
    "final_model_release/PURE_TSCAN.pth": "ba02d9c5866779d57923bfe0d6bf0b1652b4de5443193185ac0b74a492a1ae87",
}
for relative, checksum in FILES.items():
    target = OUT / Path(relative).name
    if not target.exists():
        urllib.request.urlretrieve(f"https://raw.githubusercontent.com/ubicomplab/rPPG-Toolbox/{REV}/{relative}", target)
    if hashlib.sha256(target.read_bytes()).hexdigest() != checksum:
        raise ValueError(f"Unexpected content in {target}")

sys.path.insert(0, str(ROOT / "python"))
import torch
import onnx
sys.path.insert(0, str(OUT))
import TS_CAN
import EfficientPhys

torch.set_num_threads(3)
# Export time shifts as slices, padding and concatenation instead of scatter.
def shift(self, x):
    width = x.size(1) // 3
    a, b, c = torch.split(x, (width, width, x.size(1)-2*width), dim=1)
    zero = torch.zeros_like(a[:1])
    return torch.cat((torch.cat((a[1:],zero)), torch.cat((zero,b[:-1])), c), dim=1)

def convert(name, cls, channels):
    model = cls(frame_depth=10, img_size=72).eval()
    weights = torch.load(OUT/f"PURE_{name}.pth",map_location="cpu",weights_only=True)
    model.load_state_dict({k.removeprefix("module."):v for k,v in weights.items()})
    test = (torch.arange((11 if channels==3 else 10)*channels*72*72)%251-125).float().view(-1,channels,72,72)/125
    with torch.no_grad():
        expected = model(test)
        for layer in model.modules():
            if isinstance(layer, (EfficientPhys.TSM,TS_CAN.TSM)):
                layer.forward = shift.__get__(layer)
        original = torch.diff
        try:
            if channels == 3:
                torch.diff = lambda x,dim: x[1:]-x[:-1]
            torch.testing.assert_close(expected,model(test))
            path = OUT/f"{name}.onnx"
            torch.onnx.export(model,test,str(path),opset_version=17,dynamo=False,
                              input_names=["clip"],output_names=["pulse"])
            onnx.checker.check_model(str(path))
        finally:
            torch.diff = original
        print(name,hashlib.sha256(path.read_bytes()).hexdigest(),expected.flatten().tolist())
        return expected.flatten().tolist()

answers = {"EfficientPhys":convert("EfficientPhys", EfficientPhys.EfficientPhys,3),
           "TSCAN":convert("TSCAN", TS_CAN.TSCAN,6)}
(OUT/"expected.json").write_text(json.dumps(answers))
