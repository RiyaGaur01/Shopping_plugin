"""Derive aggregate measurements from an archived run; never contacts a provider."""

import json
import sys
from pathlib import Path


def measurements(report):
    rows = report["rows"]
    metadata = report.get("http_metadata", [])
    observed = [row for row in metadata if "usage" in row]
    return {
        "planned_cases": report["case_count"],
        "attempted_cases": len(rows),
        "unattempted_cases": report["case_count"] - len(rows),
        "pass_rate_attempted": sum(r["layer"] == "passed" for r in rows) / len(rows)
        if rows
        else None,
        "http_200": sum(r["http_status"] == 200 for r in metadata),
        "http_429": sum(r["http_status"] == 429 for r in metadata),
        "schema_valid": sum(r["schema_valid"] for r in rows),
        "truncated": sum(r.get("category") == "truncated_output" for r in rows),
        "total_prompt_tokens_reported": sum(r["usage"].get("prompt_tokens", 0) for r in observed),
        "total_completion_tokens_reported": sum(
            r["usage"].get("completion_tokens", 0) for r in observed
        ),
        "total_tokens_reported": sum(r["usage"].get("total_tokens", 0) for r in observed),
        "http_responses_without_usage": len(metadata) - len(observed),
        "warning": (
            "Token totals can include categories absent from the retained compatibility metadata. "
            "Do not equate completion_tokens with total billed output/thinking usage."
        ),
        "live_broad_reasoning_score": None,
        "executor_or_durable_database_accuracy": None,
        "source_summary": report["summary"],
    }


if __name__ == "__main__":
    source = Path(sys.argv[1])
    result = measurements(json.loads(source.read_text(encoding="utf-8")))
    if len(sys.argv) > 2:
        with Path(sys.argv[2]).open("x", encoding="utf-8") as target:
            json.dump(result, target, indent=2)
    print(json.dumps(result, indent=2))
