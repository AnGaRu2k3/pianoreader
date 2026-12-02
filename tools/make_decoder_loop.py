"""Rewrites homr's decoder so one call decodes a whole staff. Weights are unchanged.

homr runs the decoder once per symbol and passes ~46 MB of attention cache out of and back
into the session each time, which is slow in a browser. Two changes:

* The greedy decoding loop becomes an ONNX Loop.
* Cross-attention keys/values are computed once, outside the loop. The original appends a
  copy of context[0] to them at every step; n identical entries in a softmax equal one entry
  with log(n) added to its score, so a single extra entry and a bias replace the copies.

    python tools/make_decoder_loop.py <homr decoder.onnx> <output.onnx>
"""
import sys

import numpy as np
import onnx
from onnx import TensorProto as T
from onnx import helper as h
from onnx import numpy_helper

EOS, BOS, NONOTE, MAX_STEPS = 2, 1, 0, 608
HEADS, HEAD_DIM, CONTEXT = 8, 64, 1280
TOKENS = {"rhythms": BOS, "pitchs": NONOTE, "lifts": NONOTE, "articulations": NONOTE, "slurs": NONOTE}
OUTPUTS = ["rhythms", "pitchs", "lifts", "positions", "articulations", "slurs"]


def build(model):
    nodes = list(model.graph.node)
    node = h.make_node

    # Nodes that only turn the context into cross-attention keys and values.
    from_context, projection = {"context"}, []
    for n in nodes:
        if n.op_type != "MultiHeadAttention" and from_context & set(n.input):
            from_context |= set(n.output)
            projection.append(n)

    outer = [node("Slice", ["encoder_output", "axis0", "one", "one"], ["first_context"])]  # [:, :1]
    for suffix, context in (("_full", "encoder_output"), ("_first", "first_context")):
        for n in projection:
            clone = onnx.NodeProto()
            clone.CopyFrom(n)
            clone.name += suffix
            rename = lambda x: context if x == "context" else x + suffix if x in from_context else x
            clone.input[:] = [rename(x) for x in n.input]
            clone.output[:] = [x + suffix for x in n.output]
            outer.append(clone)

    body = [n for n in nodes if n not in projection]
    self_caches = []  # cache indices that still grow: the self-attention ones
    cross = {}  # cache_out name -> static tensor
    for n in body:
        if n.op_type != "MultiHeadAttention":
            continue
        i = int(n.input[6].removeprefix("cache_in"))
        if n.input[1] not in from_context:
            self_caches += [i, i + 1]
            continue
        static = []
        for x, cache in ((n.input[1], i), (n.input[2], i + 1)):
            name = f"cross{cache}"
            outer += [
                node("Concat", [x + "_full", x + "_first"], [name + "_flat"], axis=1),
                node("Reshape", [name + "_flat", "split_heads"], [name + "_split"]),
                node("Transpose", [name + "_split"], [name], perm=[0, 2, 1, 3]),
            ]
            cross[f"cache_out{cache}"] = name
            static.append(name)
        n.input[:] = [n.input[0], *static, "", "", "cross_bias"]
        n.output[:] = n.output[:1]

    # The attention map for note coordinates recomputes the softmax, so it needs the bias too.
    maps = [n for n in body if n.op_type == "Einsum" and n.input[1] in cross]
    for n in maps:
        n.input[1] = cross[n.input[1]]
        softmax = next(s for s in body if s.op_type == "Softmax" and s.input[0] == n.output[0].replace("Einsum", "Mul"))
        biased = softmax.input[0] + "_biased"
        body.insert(body.index(softmax), node("Add", [softmax.input[0], "cross_bias"], [biased]))
        softmax.input[0] = biased

    start = [
        node("Unsqueeze", ["step", "axis0"], ["cache_len"]),
        node("Cast", ["step"], ["step_float"], to=T.FLOAT),
        node("Max", ["step_float", "tiny"], ["copies"]),  # no copy yet at step 0
        node("Log", ["copies"], ["log_copies"]),
        node("Reshape", ["log_copies", "shape1111"], ["last_bias"]),
        node("Concat", ["zero_bias", "last_bias"], ["cross_bias"], axis=3),
    ]
    end = [node("ArgMax", [f"out_{n}"], [f"next_{n}"], axis=2, keepdims=0) for n in OUTPUTS]
    end += [
        node("Equal", ["next_rhythms", "eos"], ["is_eos_2d"]),
        node("Squeeze", ["is_eos_2d"], ["is_eos"]),
        node("Not", ["is_eos"], ["continue"]),
        node("Identity", ["attention"], ["scan_attention"]),
    ]
    end += [node("Identity", [f"next_{n}"], [f"scan_{n}"]) for n in OUTPUTS]

    info = h.make_tensor_value_info
    cache_shape = [1, HEADS, None, HEAD_DIM]
    body_in = [info("step", T.INT64, []), info("cond_in", T.BOOL, [])]
    body_in += [info(n, T.INT64, [1, 1]) for n in TOKENS]
    body_in += [info(f"cache_in{i}", T.FLOAT, cache_shape) for i in self_caches]
    body_out = [info("continue", T.BOOL, [])]
    body_out += [info(f"next_{n}", T.INT64, [1, 1]) for n in TOKENS]
    body_out += [info(f"cache_out{i}", T.FLOAT, cache_shape) for i in self_caches]
    body_out += [info(f"scan_{n}", T.INT64, [1, 1]) for n in OUTPUTS]
    body_out += [info("scan_attention", T.FLOAT, [2])]

    loop = node(
        "Loop",
        ["max_steps", "true", *[f"start_{n}" for n in TOKENS], *["empty_cache"] * len(self_caches)],
        [*[f"last_{n}" for n in TOKENS], *[f"last_cache{i}" for i in self_caches],
         *[f"symbols_{n}" for n in OUTPUTS], "attention_xy"],
        body=h.make_graph(start + body + end, "decode_step", body_in, body_out),
    )
    constants = {
        "axis0": np.array([0]), "one": np.array([1]), "eos": np.array([[EOS]]),
        "max_steps": np.array(MAX_STEPS), "true": np.array(True), "tiny": np.float32(1e-30),
        "split_heads": np.array([1, -1, HEADS, HEAD_DIM]), "shape1111": np.array([1, 1, 1, 1]),
        "zero_bias": np.zeros((1, 1, 1, CONTEXT), np.float32),
        "empty_cache": np.zeros((1, HEADS, 0, HEAD_DIM), np.float32),
        **{f"start_{n}": np.array([[v]]) for n, v in TOKENS.items()},
    }
    graph = h.make_graph(
        [*outer, loop], "decoder_loop",
        [info("encoder_output", T.FLOAT, [1, CONTEXT, 512])],
        [info(f"symbols_{n}", T.INT64, [None, 1, 1]) for n in OUTPUTS] + [info("attention_xy", T.FLOAT, [None, 2])],
        [*model.graph.initializer, *[numpy_helper.from_array(np.asarray(v), k) for k, v in constants.items()]],
    )
    return h.make_model(graph, opset_imports=model.opset_import, ir_version=model.ir_version)


if __name__ == "__main__":
    onnx.save(build(onnx.load(sys.argv[1])), sys.argv[2])
