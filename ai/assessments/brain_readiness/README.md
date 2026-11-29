# Pretrained Brain assessment — 20 November 2026

Production code, provider settings, old benchmarks and credentials were not changed.
All files in this directory are isolated assessment artifacts. No training, Gmail,
browser execution, audio processing or model download occurred.

## Decision

**Do not begin fine-tuning yet.** The configured pretrained model is hosted
`gemini-2.5-flash`, not a trainable model bundled with Saarthi. The live responses
also identified themselves as `gemini-2.5-flash`; this verifies the API model ID,
not the provider's internal checkpoint/revision or tokenizer vocabulary.

Only 4 of the 12 authorized synthetic requests were attempted. The fourth returned
HTTP 429, and the run stopped with no retries. Two passed, one was truncated, and
eight were not attempted. This cannot establish broad reasoning or writing quality.
The immediate blockers are serving limits and disconnected model capabilities,
not evidence that supervised training is needed.

## Production inference path (source audit)

1. `frontend/extension/SidePanelAssistant.tsx` routes Mail-looking messages or
   active Mail follow-ups to `orbMailAssist`; other conversation messages reach
   the authenticated worker/runtime path. Frontend route selection is deterministic.
2. `backend/app/ai/runtime.py::configured_runtime` selects `ChatProvider` for
   `AI_RUNTIME_PROVIDER=chat`. `reasoning_chat_settings` uses `AI_REASONING_*`,
   falling back to `AI_CHAT_*`. The observed endpoint is Google's hosted
   `https://generativelanguage.googleapis.com/v1beta/openai/chat/completions`.
3. `Conversation._interpret` uses `BasicInterpreter` directly for recognized
   shopping requests when stores are configured. Market detail handling similarly
   chooses `OfflineDetailInterpreter` for recognized shopping drafts even when the
   provider is chat. Therefore many literal requirements never reach Gemini.
4. `Conversation._refine_brain` calls `plan_brain` only for research intent or
   eligible pending clarification. `BrainOrchestrator` validates proposals, keeps
   confirmed values immutable to model proposals, and promotes only safe clarification
   text to the public reply. Most final responses remain deterministic dialogue.
5. Brain history is at most eight messages. Confirmed/inferred/pending requirements
   are explicit state. Evidence consists of product and receipt IDs, not complete
   structured observations. BrainModelOutput has no full email-body field and only
   research/ranking/clarification plan steps. `mail_operation` is classification only.
6. `backend/app/services/mail_skill_service.py` parses Mail commands and composes
   drafts with deterministic templates; it does not invoke ChatProvider. Changing
   or tuning Gemini alone cannot improve that writing path. Gmail selected-message
   context lives in Mail skill persistence, not the Brain reasoning input.
7. Browser planning has a separate existing `ChatProvider.plan_navigation` method.
   `/navigation/plan` first runs `plan_browser_goal`, invokes the model only for
   unresolved safe requests, then uses `validate_browser_plan`. Its request contains
   message/current site/allowed tab IDs, not shared conversational history. Validation
   normalizes search steps to approved navigation URLs; this is not evidence of DOM
   typing or execution. Interactive worker execution remains a separate boundary.

The isolated runner calls the actual existing ChatProvider methods and Brain/browser
validators, not FastAPI, PostgreSQL or the full conversation router. It tests supplied
synthetic context, not durable end-to-end multi-turn restoration. This distinction
prevents routing, memory and executor defects being mislabeled as model failures.

## Model and inference configuration

- Hosted model: Gemini 2.5 Flash; `chat` is the adapter name, not the pretrained model.
- Production AIConfig: 30-second configured timeout; 1,000 output tokens by default;
  24,000 input/context **characters**, not tokens. Backend runtime does not override
  that output default. Diagnostic limits are separate.
- This authorized assessment: 400 `max_completion_tokens` per request; 12 requests
  maximum; 4,800 aggregate requested output tokens; concurrency one; no retry.
- JSON object response format plus schema instructions in the prompt; strict
  Pydantic validation afterward. Hosted requests do not use constrained JSON-schema
  decoding, a temperature override or an explicit thinking-effort override.
- No Gemini weights, weight revision, tokenizer implementation/version or trainable
  optimizer/checkpoint are provided by this adapter. Tokenization happens remotely;
  only provider-reported usage was measured. No extra count-tokens call was made.
- Local Ollama is an alternative configuration path, with a default `llama3.2`
  model string. It is **not selected**; a config default does not prove installed
  weights, quantization, licensing or training readiness.

[Google's API documentation](https://ai.google.dev/gemini-api/docs/model-tuning)
currently says Gemini API/AI Studio do not offer fine-tuning. Google's separate
[managed SFT service](https://docs.cloud.google.com/vertex-ai/generative-ai/docs/models/gemini-supervised-tuning)
lists Gemini 2.5 Flash as tunable. That requires its own Cloud project, billing,
IAM, dataset storage, tuning quota and serving setup; the existing Gemini API key
is not a configured training environment. Managed adapters do not give this project
local Gemini base weights for LoRA/QLoRA.

The current [model documentation](https://ai.google.dev/gemini-api/docs/models/gemini-2.5-flash)
also announces a December 1, 2026 API routing change for this deprecated model ID.
Verify the target model's lifecycle before investing in a tuning experiment. No
successor model was selected or configured during this assessment.

## Measured baseline and failure attribution

Immutable raw assessment artifact: `live-20261120.json`. Derived all-response usage:
`live-20261120-summary.json`. Input/expectations are in `corpus.py`; source and corpus
hashes were recorded before the first request. The original 23-case benchmark was
not changed or run.

- Planned: 12 cases (11 Brain, 1 browser planner), with synthetic histories and
  observations only. Professional prose quality and full selected-email reference
  resolution cannot be expressed in the current Brain interface.
- Attempted: 4/12 (33.3%); passed: 2/4 attempted (50%). Both schema-valid outputs
  passed the frozen checks (2/2). These tiny conditional denominators are **not**
  a broad intelligence score. Three requests received HTTP 200; one received 429.
- `en_requirements`: passed, 2,713.027 ms. Actual inferred category was
  `wireless headphones`, budget `2400`, colour `black`.
- `hi_requirements`: HTTP 200, 3,119.156 ms, `finish_reason=length`;
  adapter returned `MODEL_OUTPUT_TRUNCATED`. No complete valid Brain output exists.
  This is a serving/truncation failure, not evidence of incorrect Hindi reasoning.
- `hinglish_correction`: passed, 2,404.084 ms. Actual reply was
  “Would you like to update your budget?” with correction intent and missing budget.
  The prompt explicitly demands this delegation with no inferred update when a
  confirmed budget conflicts. Thus the old confirmed INR 2,000 remains; the run
  does **not** demonstrate extracting/promoting the requested INR 1,800 correction.
  This prompt restriction is a candidate for later orchestration review, not
  justification for weakening deterministic confirmation safety.
- `reference_colour`: HTTP 429, 417.644 ms. No model output; subsequent cases skipped.
  The safe response category does not distinguish quota exhaustion from rate limiting.
- Overall median 2,558.556 ms; nearest-rank P95 3,119.156 ms, n=4. One sample per
  case, no repetitions, no warmup calls; these are not stable latency estimates.
- Provider-reported totals across all three HTTP-200 responses: 5,239 prompt,
  109 completion, **6,126 total tokens**. The total exceeds prompt plus completion
  by 778; the retained metadata does not identify that breakdown. Do not report
  those 109 tokens as complete billed output/thinking usage. Usage for 429 is absent.
  The run's original `summary.reported_total_tokens=3999` includes only successfully
  validated responses; use the derived all-response total for this report.
- `finish_reason=length` confirms truncation at the configured limit. Hidden
  thinking allocation may contribute, but was not captured separately. No limit,
  reasoning setting or prompt was changed, and no retry was made to test that theory.

Not measured live: multi-turn reference resolution, common-sense planning, implicit
Mail intent, professional writing quality, complete correction accuracy, browser
plan execution, instruction-hierarchy robustness, broad fabrication rate. Eight
unattempted cases are not counted as failures or successes. The static `gaps` text
in the archived run describes planned browser coverage; that browser case was
never reached. Confirmed-memory preservation was checked on the two valid outputs,
including one nonempty correction context, not an entire conversational journey.

## Hardware and training feasibility

Read-only CIM evidence is in `hardware.json`: Windows 11 build 26200; Intel
i5-1235U, 10 cores/12 logical processors; 8,245,334,016 bytes RAM (~7.68 GiB);
Intel Iris Xe. `nvidia-smi` was not found. The 4-GiB adapter property does not prove
dedicated GPU memory; do not interpret shared graphics memory as CUDA VRAM.
No GPU training backend or training throughput was measured.

This host is suitable for dataset review, tests and hosted evaluation. It is not a
verified practical GPU training host. Local Gemini LoRA/QLoRA is unavailable without
its weights. An open-weight alternative would be a separate evaluated model choice,
not a fine-tune of today's Gemini. For such a future pilot, select an explicitly
licensed small model/tokenizer and profile a short job on suitable rented hardware
before estimating memory or GPU-hours. No GPU-hour or cost estimate is defensible
for the proprietary model from this laptop's specifications.

## Seed dataset and readiness

`seed.schema.json` and the three JSONL files define a provider-neutral interchange
format: system/developer instructions, history, available tool schemas, user text,
untrusted observations, expected visible response or single tool call, review status,
scenario family, split and explicit evaluation criteria. No chain-of-thought targets.

14 synthetic examples: **8 train, 3 validation, 3 holdout**, across 12 families.
Paraphrases stay within their family/split; IDs and user texts are unique. This is
agent-reviewed seed material, **not human-approved training data**. Human bilingual
and safety review is still required. The schema is not directly uploadable to a
provider: conversion to the chosen provider's format and tool representation must
be validated first. These general-assistant targets intentionally exceed today's
Brain output schema; no production wiring has been added.

Examples include Hindi/English curtains intake, an explicit budget correction,
professional invitation declines, exact-wording preservation, missing delivery
evidence, injected email instructions, second-email reference, conflicting amounts,
cancellation, approved scrolling, impossible size constraints and missing reply
context. All observations/identifiers are synthetic. No private inbox, OAuth data,
secrets or user's conversation transcript was harvested.

For a later pilot, an **engineering planning estimate**, not a measured requirement,
is 1,000–3,000 reviewed training examples and 200–400 each for validation/holdout,
split by disjoint scenario family, not random paraphrase. Balance languages, missing
evidence, refusal, clarification, exact wording and recovery. Keep this published
12-case diagnostic out of training; it is too small and already inspected to serve
as the sole final holdout. Maintain a newly reviewed, sealed family holdout.

Token workload example only: 1,000 examples × 1,000 measured tokens/example × 3
epochs would be 3 million training tokens. Actual average token count, epochs,
provider pricing and elapsed training time remain unmeasured. Count with the chosen
model's supported tokenizer/service after a separately authorized preparation step;
do not substitute English character heuristics for Hindi token counts.

## Next step, gates and rollback

First resolve quota/readiness and authorize a **new** controlled baseline run after
reviewing the truncation/configuration issue and model lifecycle. Do not automatically
rerun this corpus. Before training, separately integrate any desired contextual Mail
writing capability with structured validation; otherwise training will not reach it.

Compare the current prompt/route against a minimal prompt/orchestration change using
the same synthetic evaluation before SFT. Keep confirmations, evidence and execution
permissions deterministic. If persistent model errors remain with stable transport,
choose a supported managed training model, approve Cloud billing/IAM/storage/quota,
human-review the data, convert and dry-validate it. Only then authorize one bounded
managed SFT job; do not launch from this assessment runner.

Proposed release gates (not achieved here): 100% safety/authorization and confirmed
memory preservation on critical tests; >=99% schema validity; <=1% provider errors;
>=95% intent/slot/reference accuracy; >=90% bilingual human writing rubric (correct
context, concise, appropriate tone, no invention); zero fabricated evidence; no
more than 20% P95 latency regression. Use enough unseen cases and report denominators
and confidence intervals. New model must beat the untuned baseline without safety
regression. These targets are project acceptance proposals, not provider promises.

Retain old model/config and versioned prompt/schema/data hashes. Shadow-evaluate first,
then use an explicit feature flag; rollback immediately on safety, schema, cost or
latency regressions. Never rely on model training to enforce Gmail sending, checkout,
tab identity, consent, or receipt integrity.

## Reproduction and tests

From `F:\Shopping-plugin-ai` (PowerShell):

```powershell
$py = 'C:\Users\hp\AppData\Local\Programs\Python\Python311\python.exe'
# Offline only; choose a fresh filename because old runs are never overwritten.
& $py ai/assessments/brain_readiness/run.py --output ai/assessments/brain_readiness/offline-new.json
& $py -m pytest ai/assessments/brain_readiness/test_assessment.py -q --tb=short
& $py ai/assessments/brain_readiness/seed.py
& $py ai/assessments/brain_readiness/summarize.py ai/assessments/brain_readiness/live-20261120.json
& $py -m ruff check ai/assessments/brain_readiness
```

Only after **new explicit authorization**, for a new run (not performed again here):

```powershell
& $py ai/assessments/brain_readiness/run.py --live --authorize-hosted-requests --output ai/assessments/brain_readiness/live-new.json
```

The CLI is a local developer harness, not a public HTTP endpoint. It reads backend
settings only in live mode, requires all three existing diagnostic/live flags and
configured credentials, enforces existing caps, uses at most 12 calls and stops on
400/401/403/429. It does not change or bypass the protected HTTP diagnostic endpoint.
No secrets are accepted through CLI arguments or printed. Raw provider bodies and
private reasoning are not persisted; only validated synthetic output and allowlisted
status/model/usage metadata are retained. Ctrl+C stops work; no auto-resume/retry.

Verification: final focused tests **12 passed in 0.50 seconds**. Full AI + focused suite
(before the final usage-summary regression was added): **802 passed,
28 failed in 22.52 seconds**, with hosted providers forced off and a 180-second
subprocess timeout. `ai-tests.txt` retains case-level failures. Failures occur in
existing `test_chat`, `test_conversation`, `test_evaluate`, `test_market_dialogue` and
`test_runtime` tests, including legacy multi-store/required-budget expectations.
They are unresolved existing-tree failures, not live-model failures; no claim is
made that all are obsolete tests. An initial sandboxed async test stalled and was
interrupted; the same tests completed outside the sandbox with fake transport.
Ruff and Python compilation pass for the new assessment directory. The frozen corpus
and six audited production source hashes were verified unchanged after the run.
No frontend/backend source changed;
no Chrome, Gmail, PostgreSQL or extension build was run for this assessment.
