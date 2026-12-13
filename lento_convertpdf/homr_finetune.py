"""Runs inside homr's environment, from homr's own folder, with homr's training packages installed:

    python homr_finetune.py --train train.txt --val val.txt --base base.pth --out RUN_FOLDER [--epochs 6]

Retrains homr's reader (the transformer that turns a staff picture into notes) a little further on Daniel's own
staff pictures and their corrected notes, starting from homr's published weights. It learns gently (a small
learning rate, the encoder's backbone held fixed, a few passes, early stopping on the held-out staves), so that it
picks up his editions' engraving and his instruments' habits without forgetting what homr already reads well.
Then it exports the result the way homr runs it (ONNX, full and half precision) into RUN_FOLDER/model with a
model.json that homr_bridge.py understands.

Whether the new model is kept is decided outside, by reading whole held-out scores with both models
(homr_training.evaluate): a lower training loss is not enough.
"""

import argparse
import json
import os
import shutil
import sys
import time
from pathlib import Path

sys.path.insert(0, os.getcwd())  # run with -I from homr's folder: its training code isn't installed as a package


def lines(path: str) -> list[str]:
    return [line.strip() for line in Path(path).read_text(encoding="utf-8").splitlines() if line.strip()]


def point_paths(base: str, out: Path) -> None:
    """Make homr's Config() read the base weights and write the ONNX files into out."""
    from homr.transformer import configs

    original = configs.FilePaths.__init__

    def init(self) -> None:
        original(self)
        self.checkpoint = base
        self.encoder_path = str(out / "encoder.onnx")
        self.decoder_path = str(out / "decoder.onnx")
        self.encoder_path_fp16 = str(out / "encoder_fp16.onnx")
        self.decoder_path_fp16 = str(out / "decoder_fp16.onnx")

    configs.FilePaths.__init__ = init


def train(args: argparse.Namespace, out: Path) -> Path:
    import torch
    from transformers import EarlyStoppingCallback, TrainingArguments

    from homr.transformer.configs import Config
    from training.architecture.transformer.tromr_arch import load_model
    from training.transformer.data_loader import collate_trimmed, label_names, load_dataset
    from training.transformer.distribute import Distribute
    from training.transformer.metrics import HomrTrainer

    config = Config()
    train_set = load_dataset(lines(args.train), config)["train"]
    val_set = load_dataset(lines(args.val), config, val_split=1.0, validation_cache_dir=str(out / "val_cache"))["validation"]
    print(f"LENTO training on {len(train_set)} staves, checking on {len(val_set)}", flush=True)
    model = load_model(config)
    model.freeze_backbone()  # the picture features stay as homr learned them on a large dataset
    targs = TrainingArguments(
        str(out / "checkpoints"),
        eval_strategy="epoch",
        save_strategy="epoch",
        save_total_limit=2,
        learning_rate=args.lr,
        optim="adamw_torch",
        per_device_train_batch_size=args.batch,
        per_device_eval_batch_size=args.batch,
        gradient_accumulation_steps=max(1, 16 // args.batch),
        num_train_epochs=args.epochs,
        weight_decay=0.05,
        warmup_ratio=0.1,
        lr_scheduler_type="cosine",
        load_best_model_at_end=True,
        metric_for_best_model="eval_accuracy",
        greater_is_better=True,
        report_to=[],
        label_names=label_names,
        bf16=torch.cuda.is_available() and torch.cuda.is_bf16_supported(),
        dataloader_num_workers=0 if os.name == "nt" else 4,  # Windows starts workers slowly and they break often
    )
    trainer = HomrTrainer(model, targs, train_dataset=train_set, eval_dataset=val_set, data_collator=collate_trimmed,
                          callbacks=[EarlyStoppingCallback(early_stopping_patience=2)], distribute=Distribute())
    trainer.train()
    weights = out / "model.pth"
    torch.save(model.state_dict(), weights)
    shutil.rmtree(out / "checkpoints", ignore_errors=True)
    history = [h for h in trainer.state.log_history if "eval_accuracy" in h]
    (out / "training.json").write_text(json.dumps({"history": history}, indent=1), encoding="utf-8")
    return weights


def export(weights: Path, out: Path) -> None:
    """ONNX files the way homr's own release makes them (training/onnx/main.py), into out."""
    from training.onnx import main as onnx_main

    point_paths(str(weights), out)
    cwd = os.getcwd()
    os.chdir(out)  # homr's converter leaves its split weights in the working folder
    try:
        onnx_main.tromr_to_onnx(overwrite=True)
    finally:
        os.chdir(cwd)
    for leftover in ("encoder_weights.pt", "decoder_weights.pt"):
        (out / leftover).unlink(missing_ok=True)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--train", required=True)
    ap.add_argument("--val", required=True)
    ap.add_argument("--base", required=True, help="homr's published weights (.pth)")
    ap.add_argument("--out", required=True)
    ap.add_argument("--epochs", type=int, default=6)
    ap.add_argument("--batch", type=int, default=8)
    ap.add_argument("--lr", type=float, default=1e-5)
    args = ap.parse_args()
    out = Path(args.out)
    model_dir = out / "model"
    model_dir.mkdir(parents=True, exist_ok=True)
    point_paths(args.base, model_dir)
    start = time.time()
    weights = train(args, out)
    export(weights, model_dir)
    info = {"name": out.name, "encoder": "encoder.onnx", "decoder": "decoder.onnx",
            "encoder_fp16": "encoder_fp16.onnx" if (model_dir / "encoder_fp16.onnx").is_file() else "",
            "decoder_fp16": "decoder_fp16.onnx" if (model_dir / "decoder_fp16.onnx").is_file() else "",
            "base": Path(args.base).name, "minutes": round((time.time() - start) / 60, 1)}
    (model_dir / "model.json").write_text(json.dumps(info, indent=1), encoding="utf-8")
    print(f"LENTO model saved in {model_dir}", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
