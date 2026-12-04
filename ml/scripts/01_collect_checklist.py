"""Generate recording folder structure and HCM dialect checklist for real-data collection."""

from __future__ import annotations

import argparse
import csv
import json
from pathlib import Path


REPO_ROOT = Path(__file__).resolve().parents[2]


def main() -> None:
    parser = argparse.ArgumentParser(description="Create recording checklist folders by signer_id and stage.")
    parser.add_argument("--config", default=str(REPO_ROOT / "ml/config/vsl_hcm_v1.json"))
    parser.add_argument("--words-spec", default=str(REPO_ROOT / "docs/spec/words.json"))
    parser.add_argument("--out", default=str(REPO_ROOT / "ml/data/raw_videos"))
    parser.add_argument("--stage", choices=["stage1", "stage2"], default="stage1")
    parser.add_argument("--signers", type=int, default=15, help="Number of unique signer folders to scaffold.")
    args = parser.parse_args()

    cfg = json.loads(Path(args.config).read_text(encoding="utf-8"))
    words_spec = json.loads(Path(args.words_spec).read_text(encoding="utf-8"))
    vi_map = {w["id"]: w["vi"] for w in words_spec}
    vi_map["none"] = "Khong ky hieu / Nghi tay / Nhieu nen"

    stage_labels = cfg["stages"][args.stage]
    out_root = Path(args.out)
    out_root.mkdir(parents=True, exist_ok=True)

    for s_idx in range(1, args.signers + 1):
        signer_dir = out_root / f"signer_{s_idx:02d}"
        for wid in stage_labels:
            (signer_dir / wid).mkdir(parents=True, exist_ok=True)

    checklist_path = out_root / f"recording_checklist_{args.stage}.csv"
    clips_per_signer = int(cfg["collectionPlan"]["clipsPerWordPerSigner"])
    with checklist_path.open("w", newline="", encoding="utf-8") as fp:
        writer = csv.writer(fp)
        writer.writerow(["word_id", "vietnamese", "dialect", "recommended_clips_per_signer", "total_target_clips", "notes"])
        for wid in stage_labels:
            notes = (
                "Quay ngoi/dung yen, gai dau, cam dien thoai, ha tay hoac nguoi di ngang phia sau."
                if wid == "none"
                else "Quay dung ky hieu TP.HCM; dung giua khung hinh; thay doi goc sang/ao."
            )
            per_s = max(clips_per_signer * 4, 20) if wid == "none" else clips_per_signer
            writer.writerow([wid, vi_map.get(wid, wid), cfg["dialect"], per_s, per_s * args.signers, notes])

    guide = (
        f"HUONG DAN QUAY DU LIEU VSL-{cfg['dialect']} ({args.stage})\n"
        f"- So nguoi ky khac nhau (signer_01..signer_{args.signers:02d}): {args.signers} nguoi\n"
        f"- Giu NGUYEN chieu camera that (khong lat nguoc thu muc khac nhau), do phan giai 480p-720p, 25-30fps.\n"
        f"- Moi clip dai ~1.2 - 2.5 giay cho 1 tu don ro rang; tranh bi cat mất bàn tay ở 2 đầu clip.\n"
        f"- Chi luu video .mp4 vao dung thu muc <signer_id>/<word_id>/ (khong ghi ten that vao ten tep).\n"
    )
    (out_root / "README_QUAY_MAU.txt").write_text(guide, encoding="utf-8")

    print(f"Da tao {args.signers} thu muc nguoi quay tai: {out_root}")
    print(f"Danh sach tu ({len(stage_labels)} lop - {args.stage}): {', '.join(stage_labels)}")
    print(f"File checklist: {checklist_path}")


if __name__ == "__main__":
    main()
