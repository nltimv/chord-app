"""Vendored inference path of BTC (Bi-directional Transformer for Chord recognition).

Source: https://github.com/jayg996/BTC-ISMIR19 (MIT, see LICENSE in this directory),
commit 2682317be668032e6e4b269ded36adaa2ad57df0. Only the modules needed for inference are
kept; the training code, CRF and data loaders are not. Module and parameter names are kept as
they were so the published checkpoints load unchanged.
"""

from .model import BTCModel, CONFIG_LARGE_VOCAB

__all__ = ["BTCModel", "CONFIG_LARGE_VOCAB"]
