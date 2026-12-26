# AI Model Reference Data

AI models across vendors and cloud providers, combining public specifications with explicitly marked estimates. Historical, preview and restricted-access models are retained.

## Files

| File | Purpose |
| --- | --- |
| [models.json](./models.json) · [models.csv](./models.csv) | Model characteristics and capabilities |
| [provenance.md](./provenance.md) | Parameter estimates, calculations and disagreements by model |
| [cloud-coverage.md](./cloud-coverage.md) | Observed cloud identifiers, mappings and coverage limits |

## File Structure and Units

Records may include optional JSON-only [`fields` assessments](../field-assessments.md): `supported`, `estimated`, `tentative` or `missing` per top-level property. An unannotated field is not assessed. CSV layouts are unchanged; the existing AI `estimated` column is derived from these states. Required fields and evidence rules still apply.

JSON is an array of model objects; CSV has one row per model. Optional fields are omitted in JSON and empty in CSV. Lists use `|` in CSV. `parameters` is flattened into `parameters_active` and `parameters_total`; `pattern` and `providers` are JSON-only.

| JSON field | Type / unit | Meaning |
| --- | --- | --- |
| `name` | Text | Canonical model identifier. |
| `vendor` | Text | Model developer. |
| `open` | Boolean | Weights are available, not necessarily unrestricted. |
| `pattern` | Regex string | Recognizes model identifiers and variants. |
| `type` | Text | Main task, such as text, image, speech or embedding. |
| `architecture` | Text | Model architecture, such as dense or MoE. |
| `parameters.active` | Billions of parameters | Weights active during inference. |
| `parameters.total` | Billions of parameters | Total modeled weights; not an upper bound. |
| `context` | Tokens | Model context or documented input-token limit. |
| `corpus` | Billions of tokens for publisher-backed additions | Training corpus size; verify legacy units against the source. |
| `dimension` | Integer count | Embedding output dimensions. |
| `hidden_dimension` | Integer count | Core model hidden width, not embedding output size. |
| `input`, `output` | Arrays of strings | Supported modalities, such as text, image, audio or code. |
| `reasoning`, `tools` | Booleans | Reasoning and tool-use capabilities. |
| `providers` | Object of string arrays | Provider name mapped to model identifiers. |
| `sources` | Array of URLs | Evidence; each URL may support only some fields. |
| `fields` | Optional JSON object | Flat per-property states; estimates use `"estimated"`. |
| `estimated` | CSV-only pipe-separated field names | Derived from `fields` entries equal to `"estimated"`, in key order; no separate JSON property. |

## Using the Data

Dense models conventionally use equal active and total counts. Analyzing images does not imply generating them: check both `input` and `output` rather than the main task alone.

Public `input`, `output`, `reasoning` and `tools` capabilities are not inferred from prices. Prefer the native model limit. A hosted service record may use its documented total window when its provenance states the deployment scope. A reviewed text model can omit an unknown context, reasoning capability or tool capability with an explicit `missing` assessment for that field. Empty CSV cells represent these gaps. Media-only APIs can omit context when no meaningful token budget is exposed.

A populated parameter count **does not mean the vendor disclosed it**. Check `fields` (the `estimated` column in CSV) and the provenance table before treating a number as a measurement.

## Methodology

### Calculation Rules

1. Prefer checkpoint-specific counts or calculations from a published configuration.
2. Otherwise use an explicitly attributed estimate, unless stronger official evidence contradicts it.
3. For documented fine-tunes, consider the parent-size hypothesis. Reasoning effort, longer context or a Pro label do not by themselves imply more weights.
4. When ancestry is unknown, compare open-model analogues, family estimates and comparable prices; document the selected hypothesis and disagreements.

### From Parameters to Impacts

This collection supplies inputs, not footprints. The Digital4Better generative AI methodology ([current version](https://digital4better.github.io/methodology/en/ai), [v2 beta](https://digital4better.github.io/methodology/en/v2-beta/cas-d-usage/services/ia-generative)) describes how they become impacts: tokens and parameters give a compute load, then GPU time, electricity and allocated manufacturing.

- **Active parameters drive inference.** Text generation is approximated as `2 * active parameters * output tokens`. At equal hardware and utilization, an error on `parameters.active` carries over proportionally to the result.
- **Total parameters do not enter the inference formulas.** They matter for the memory needed to host a model, which the methodology does not check.
- **The two versions differ.** For example, the prompt coefficient is 1 in the current version and 2 in the beta, and training uses total parameters in the current version but active parameters in the beta. State which version a calculation follows.

When sources disagree, compare their active counts first: a large gap on the total alone does not change an inference result.

### Dates and Revisions

A record holds only the current estimate. It has no validity period or last-reviewed date. A revised size is better knowledge about the same model, not a change in the model, so it does not mean that the old value was right until that day.

To reproduce a result, pin the npm package version or the repository commit. The provenance table dates the evidence, and Git history keeps earlier values.

### Price Scenarios

```text
ratio = standard output price_target / standard output price_reference
active_price = reference_active * ratio
total_price = active_price / assumed_active_fraction
```

This is a sensitivity scenario, **not a physical scaling law**. Compare identical billing units, modalities and service classes. Prices also reflect margins, hardware, batching, quantization and inference effort; they cannot establish architecture or independently identify both active and total parameters.

### Combining Scenarios

Repeated estimates and scenarios sharing an anchor are not independent confirmations. Resolve architecture contradictions before combining sizes. When no scenario is preferred, a rounded geometric midpoint may supply an explicitly arbitrary operational value:

```text
selected = exp(mean(log(scenario_sizes)))
scenario_spread = max(scenario_sizes) / min(scenario_sizes)
```

This is not a statistical estimate or confidence interval. The provenance table explains when a family anchor or another selection is used instead.

For order-of-magnitude comparisons, `sqrt(total * active)` is an effective dense-size heuristic. It is not a physical parameter count and does not replace the active/total values.

## Sources and Attribution

| Information | Sources |
| --- | --- |
| Identity, capabilities, context | Official vendor documentation and model cards |
| Cloud availability | Official AWS Bedrock, Azure Foundry, Google Cloud, OVHcloud and Scaleway catalogs |
| Open-weight size and architecture | Publisher configurations, technical reports and [Hugging Face](https://huggingface.co/) cards |
| Proprietary size estimates | [LifeArchitect](https://lifearchitect.ai/models-table/) and its [methodology](https://lifearchitect.ai/models-table-methodology/) |
| Cross-checks | [ApXML](https://apxml.com/models), [models.dev](https://models.dev), [Ollama](https://ollama.com/library) and research publications |
| Retained inherited estimates | [EcoLogits](https://ecologits.ai/latest/methodology/proprietary_models/), with the derivation identified |

A source confirming context does not necessarily support parameter count. An open checkpoint used as an analogue does not reveal a closed model's hidden architecture.

Credit is retained for EcoLogits contributors, including Samuel Rince, wherever their estimates or family proxies are used. See the [attribution details](./provenance.md#ecologits-and-adaptations) and [upstream MPL-2.0 license](https://github.com/mlco2/ecologits/blob/c739e8d61f6a12a85864adb698ab85623fe70f3c/LICENSE). The repository's [ODbL license](https://opendatacommons.org/licenses/odbl/1-0/) does not replace upstream rights or notices.

## Limitations

- Parameter estimates can differ greatly between sources. They are calculation hypotheses, not precise measurements or environmental footprints.
- Component boundaries vary: counts may exclude encoders, projectors, safety models or routers. For example, DeepSeek-V4.1-Flash includes conditional memory in its estimated total; its active value describes decoding, not prefill.
- Historical `corpus` values have not all been re-audited; check their original source and units.
- Cloud coverage reflects inspected public catalogs, not every region, marketplace import or self-hosted checkpoint. A listed provider does not guarantee present access.
- Missing fields remain unavailable. Unresolved historical estimates stay identified in the provenance table rather than being relabeled as independently verified.

### Reviewed native limits and identity matching

Qwen3.5-397B-A17B uses its publisher's native 262,144-token context, text/image/video inputs, thinking mode and tool-use examples; the larger optional extrapolated context and the hosted Qwen3.5-Plus offer are distinct. GPT-5.6-Cyber uses the documented 400,000-token context. Gemini image-model contexts describe the documented input-token limit, not image output size; Gemini 3.8 Live uses its explicit 131,072-token limit.

Patterns distinguish text models from separate speech models and adjacent releases. They are matching aids, not proof of equivalence: some historical records still share provider identifiers. If an identifier resolves to several records, retain the ambiguity and obtain version-specific evidence before consolidating them.
