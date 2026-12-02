"""Stand-in for the parts of `onnxruntime` that homr uses, backed by ort-worker.js."""
import json
import os

import js
import numpy as np
from pyodide.ffi import to_js

def _call(message: dict, buffers: list[bytes] = ()) -> tuple:
    reply = js.ortCall(json.dumps(message), to_js(list(buffers))).to_bytes()
    size = int.from_bytes(reply[:4], "little")
    return json.loads(reply[4 : 4 + size]), reply[4 + size :]


def set_default_logger_severity(level):
    pass


def get_available_providers():
    return ["CPUExecutionProvider"]


class OrtValue:
    def __init__(self, array):
        self.array = array

    @staticmethod
    def ortvalue_from_numpy(array, device="cpu", device_id=0):
        return OrtValue(array)

    def numpy(self):
        return self.array


class _Named:
    def __init__(self, name):
        self.name = name


class IOBinding:
    def __init__(self):
        self.inputs, self.outputs, self.results = {}, [], []

    def bind_cpu_input(self, name, array):
        self.inputs[name] = OrtValue(array)

    def bind_ortvalue_input(self, name, value):
        self.inputs[name] = value

    def bind_output(self, name, device="cpu", device_id=0):
        if name not in self.outputs:
            self.outputs.append(name)

    def get_outputs(self):
        return self.results


class InferenceSession:
    def __init__(self, path, providers=None):
        info, _ = _call({"op": "create", "url": "models/" + os.path.basename(path)})
        self.id, self.input_names, self.output_names = info["id"], info["inputs"], info["outputs"]

    def get_inputs(self):
        return [_Named(n) for n in self.input_names]

    def get_outputs(self):
        return [_Named(n) for n in self.output_names]

    def get_providers(self):
        return get_available_providers()

    def io_binding(self):
        return IOBinding()

    def run_with_iobinding(self, iobinding):
        inputs, buffers = [], []
        for name, value in iobinding.inputs.items():
            array = np.ascontiguousarray(value.array)
            inputs.append({"name": name, "dtype": str(array.dtype), "dims": array.shape})
            buffers.append(array.tobytes())
        header, data = _call(
            {"op": "run", "session": self.id, "inputs": inputs, "outputs": iobinding.outputs},
            buffers,
        )
        results, at = [], 0
        for item in header:
            part = data[at : at + item["bytes"]]
            at += item["bytes"]
            results.append(OrtValue(np.frombuffer(part, item["dtype"]).reshape(item["dims"])))
        iobinding.results = results
