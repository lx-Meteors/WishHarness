# Experiment Result Analysis (WishHarness Example Project)

This example workspace simulates a real ML/data engineering project with multiple experiment runs stored in heterogeneous formats:

- `runs/run_baseline/`: `config.yaml` + `metrics.csv` (`epoch`, `val_acc`, `loss`, `latency_ms`)
- `runs/run_lr_tune/`: `config.json` + `results.csv` (`step`, `accuracy`, `eval_loss`, `p50_ms`)
- `runs/run_dropout_ablation/`: `config.yaml` + `eval_scores.csv` (`ep`, `acc`, `val_loss`, `infer_ms`) — contains missing values!

## Typical Workflow
1. Ask WishHarness to inspect `runs/` and summarize experiment metrics into `report/comparison.md`.
2. Correct the assistant when column names aren't normalized or missing data isn't explicitly flagged (`MISSING`).
3. Click **进化 (Evolve)** to distill a reusable project skill + project rules for experiment comparison tables.
4. Apply the candidate capability version and run a new analysis task — the assistant automatically produces standardized comparison tables with missing values marked.
