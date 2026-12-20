"""Filter an extracted 210-word 30x310 .npz down to the 158 highest-separability Southern VSL words."""

from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Any, Dict, Iterable, List, Tuple

import numpy as np


# 52 non-core VSL400 words empirically confirmed <85% accuracy due to overlapping hand shapes
# (e.g., do<->con_heo, banh_chung<->banh_tet, khong_nen<->nen, chi<->co_2, thu_hai..thu_sau).
DEFAULT_AMBIGUOUS_NON_CORE_WORDS: Tuple[str, ...] = (
    "do",
    "khong_nen",
    "thu_ba",
    "xoi",
    "khoc",
    "nhat",
    "chu_y",
    "con_heo",
    "chi",
    "banh_chung",
    "du",
    "thu_vi",
    "ba_noi",
    "thu_tu",
    "tiep_tuc",
    "cau",
    "xem",
    "mau_hong",
    "bay_gio",
    "de",
    "mua_he",
    "thu_nam",
    "nem",
    "noi",
    "on_ao",
    "rong",
    "ca_si",
    "thu_sau",
    "cai_ban",
    "tinh",
    "banh_tet",
    "co_2",
    "nen",
    "taxi",
    "dien_thoai",
    "mau_vang",
    "rua_tay",
    "nghi_ngoi",
    "nhe",
    "uot",
    "may_chieu",
    "them",
    "nha_hang",
    "rua_chen",
    "thang_mot",
    "cai_noi",
    "luoi_bieng",
    "bac",
    "do_dung",
    "ong_noi",
    "som",
    "thu_hai",
)


def filter_npz_to_clean_words(
    in_npz: Path,
    in_cfg: Path,
    out_npz: Path,
    out_cfg: Path,
    in_display_labels: Path | None = None,
    out_display_labels: Path | None = None,
    excluded_words: Iterable[str] = DEFAULT_AMBIGUOUS_NON_CORE_WORDS,
) -> Dict[str, Any]:
    """Prune ambiguous non-core words from an existing .npz without re-running MediaPipe extraction.

    Preserves `none` (index 0), all 20 core contract words (indices 1..20), and original train/test
    `split_hints` with zero leakage.
    """
    cfg = json.loads(in_cfg.read_text(encoding="utf-8"))
    old_labels: List[str] = list(cfg["labels"])
    if len(old_labels) < 21 or old_labels[0] != "none":
        raise ValueError(f"Invalid source labels in {in_cfg}")

    core20 = set(old_labels[1:21])
    excl = {w for w in excluded_words if w != "none" and w not in core20}
    new_labels = [w for w in old_labels if w not in excl]
    old_to_new = {old_i: new_labels.index(w) for old_i, w in enumerate(old_labels) if w not in excl}

    data = np.load(in_npz, allow_pickle=False)
    y_old = np.asarray(data["y"], dtype=np.int64)
    keep_mask = np.isin(y_old, list(old_to_new.keys()))
    y_new = np.array([old_to_new[int(v)] for v in y_old[keep_mask]], dtype=np.int64)

    out_arrays: Dict[str, Any] = {}
    for key in data.files:
        arr = data[key]
        if key == "y":
            out_arrays[key] = y_new
        elif key == "labels":
            out_arrays[key] = np.asarray(new_labels)
        elif arr.ndim >= 1 and arr.shape[0] == len(y_old):
            out_arrays[key] = arr[keep_mask]
        else:
            out_arrays[key] = arr

    out_npz.parent.mkdir(parents=True, exist_ok=True)
    np.savez_compressed(out_npz, **out_arrays)

    word_count = len(new_labels) - 1
    new_cfg = json.loads(json.dumps(cfg))
    new_cfg["labels"] = new_labels
    new_cfg["bundleVersion"] = f"3.1.0-south{word_count}-final"
    new_cfg["dialect"] = "SOUTH_VSL"
    new_cfg["dialectNote"] = (
        f"100% ngôn ngữ ký hiệu Miền Nam ({word_count} từ tinh tuyển tách biệt cao từ VSL400 Lâm Đồng - TP.HCM, "
        "loại trừ hoàn toàn biến thể Miền Bắc và các cặp trùng động tác tay)."
    )
    new_cfg["glossMap"] = {g: wid for g, wid in cfg.get("glossMap", {}).items() if wid in set(new_labels)}
    stages = dict(cfg.get("stages", {}))
    stages["stage_final"] = list(new_labels)
    new_cfg["stages"] = stages
    tuning = dict(cfg.get("trainingTuning", {}))
    tuning["noneClassWeight"] = 1.75
    tuning["hardNoneCount"] = 500
    new_cfg["trainingTuning"] = tuning

    out_cfg.parent.mkdir(parents=True, exist_ok=True)
    out_cfg.write_text(json.dumps(new_cfg, ensure_ascii=False, indent=2), encoding="utf-8")

    if in_display_labels is not None and in_display_labels.is_file() and out_display_labels is not None:
        old_dl = json.loads(in_display_labels.read_text(encoding="utf-8"))
        new_dl = {wid: old_dl[wid] for wid in new_labels if wid != "none" and wid in old_dl}
        out_display_labels.parent.mkdir(parents=True, exist_ok=True)
        out_display_labels.write_text(json.dumps(new_dl, ensure_ascii=False, indent=2), encoding="utf-8")

    return {
        "oldWords": len(old_labels) - 1,
        "newWords": word_count,
        "droppedWords": len(old_labels) - len(new_labels),
        "keptClips": int(np.sum(keep_mask)),
        "noneClips": int(np.sum(y_new == 0)),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Filter 210-word 30x310 .npz to 158 clean Southern VSL words.")
    parser.add_argument("--in-npz", required=True)
    parser.add_argument("--in-cfg", required=True)
    parser.add_argument("--in-display-labels", default="")
    parser.add_argument("--out-npz", required=True)
    parser.add_argument("--out-cfg", required=True)
    parser.add_argument("--out-display-labels", default="")
    args = parser.parse_args()

    summary = filter_npz_to_clean_words(
        in_npz=Path(args.in_npz),
        in_cfg=Path(args.in_cfg),
        out_npz=Path(args.out_npz),
        out_cfg=Path(args.out_cfg),
        in_display_labels=Path(args.in_display_labels) if args.in_display_labels else None,
        out_display_labels=Path(args.out_display_labels) if args.out_display_labels else None,
    )
    print(json.dumps(summary, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
