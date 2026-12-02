"""Runs the whole decoding loop in one call of decoder_loop.onnx (see tools/make_decoder_loop.py).

Same weights and greedy choice as homr's own ScoreDecoder.generate.
"""
from homr.transformer import decoder_inference
from homr.transformer.vocabulary import EncodedSymbol

OUTPUTS = ["rhythms", "pitchs", "lifts", "positions", "articulations", "slurs"]
NAMES = [f"symbols_{n}" for n in OUTPUTS] + ["attention_xy"]


def generate(self, start_tokens, nonote_tokens, *, context, **_):
    self.io_binding.bind_cpu_input("encoder_output", context)
    for name in NAMES:
        self.io_binding.bind_output(name)
    self.net.run_with_iobinding(self.io_binding)
    *tokens, attention = [o.numpy() for o in self.io_binding.get_outputs()]
    vocabs = [self.inv_rhythm_vocab, self.inv_pitch_vocab, self.inv_lift_vocab,
              self.inv_position_vocab, self.inv_articulation_vocab, self.inv_slur_vocab]
    symbols = []
    for i, xy in enumerate(attention):
        if tokens[0][i, 0, 0] == self.eos_token:
            break
        names = [vocab[int(t[i, 0, 0])] for vocab, t in zip(vocabs, tokens)]
        rhythm, pitch, lift, position, articulation, slur = names
        symbols.append(EncodedSymbol(rhythm=rhythm, pitch=pitch, lift=lift, position=position,
                                     articulation=articulation, slur=slur, coordinates=xy))
    return symbols


def install(config):
    config.filepaths.decoder_path = "decoder_loop.onnx"
    decoder_inference.ScoreDecoder.generate = generate
