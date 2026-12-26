# Contributing

Thanks for your interest in improving Digital4Better Open Data.

This repository is primarily a data repository. Contributions are welcome when they improve the quality, coverage, traceability, or usability of the datasets.

## What Contributions Are Useful

Useful contributions include:

- fixing incorrect values
- adding missing records
- improving source traceability
- clarifying uncertainty or estimated values
- improving consistency across datasets
- improving public documentation such as the README

## What We Expect

When contributing data, please try to keep changes:

- sourced
- explicit
- consistent with the existing schema
- limited in scope when possible

If a value is estimated rather than officially disclosed, it should be clearly identifiable as such in the dataset whenever the schema supports it.

## Adding an AI Model

Read the [calculation rules](./data/ai/README.md#methodology) first. An estimate is enough to publish, as long as it is marked and explained. It can be revised later.

1. **Confirm the identity.** Take the model IDs, context and modalities from the vendor documentation. Confirm each cloud ID on the provider's own page.
2. **Look for a size**, in this order:
   - a count published by the vendor;
   - the [LifeArchitect table](https://lifearchitect.ai/models-table/). It loads with JavaScript, so open it in a browser and use its search box. Read the active and total columns and the note, which often says whether the values are carried over from an earlier model;
   - the [EcoLogits model file](https://github.com/mlco2/ecologits/blob/main/ecologits/data/models.json), whose active count is a range;
   - otherwise, a documented hypothesis, such as the previous model of the same family.
3. **Compare the active counts** when sources disagree, because they [drive inference impacts](./data/ai/README.md#from-parameters-to-impacts). Record the disagreement. Benchmark scores and effort settings are not evidence of size. An unchanged price or a similar output speed is only a weak consistency check.
4. **Update the files:**
   - `data/ai/models.json`, sorted by name, with `fields` marking each estimated property, and the matching row in `data/ai/models.csv`;
   - `data/ai/provenance.md`: the size in a dated section, with its reasoning. Add the model to "Pending Reviews" if better evidence is expected;
   - `data/ai/cloud-coverage.md`: one row per cloud ID, and the totals at the top;
   - `sources/catalog.json`: the new source pages.
5. **Test the pattern.** The new IDs must match only the new record, and IDs of adjacent versions must not match it. Add a regression test to `site/tests/ai-models.test.cjs`.
6. **Validate** with `yarn build:site`, `yarn check:site` and `yarn test:site`. Do not run `yarn build:data`, which refreshes unrelated upstream data.

[Pull request #40](https://github.com/digital4better/data/pull/40) is a complete example.

## Sources And Traceability

Good contributions usually come with one or more of the following:

- official documentation
- model cards
- technical reports or research papers
- public datasets from recognized organizations
- provider catalogs or specification pages

Please prefer primary sources when available. Secondary sources can still be useful, especially for synthesis or cross-checking, but they should not silently replace stronger evidence.

## Building Locally

Use the latest Node.js 24 LTS release, selected by `.nvmrc` for both local builds and GitHub Actions:

```sh
nvm install
nvm use
corepack enable yarn
yarn --frozen-lockfile
yarn build
```

Node.js is a build requirement only. The published npm package contains datasets and intentionally has no `engines` constraint for consumers.

## Before Opening A Pull Request

Please make sure:

- the data you add or edit is relevant to the scope of the repository
- the format remains valid
- links to sources are still accessible
- naming stays consistent with nearby records
- the change is understandable from the pull request description

## Pull Request Tips

A good pull request usually explains:

- what dataset was changed
- why the change was needed
- which sources were used
- whether any values are estimated, inferred, or normalized

## Scope

This repository covers reference data used for topics such as:

- AI models
- cloud infrastructure
- geography and distances
- electricity mix and impact factors
- digital equipment reference data

If you are unsure whether a contribution fits the scope, opening an issue or a draft pull request is a perfectly good way to start the discussion.

## License

By contributing to this repository, you agree that your contribution is made available under the repository license: [ODC Open Database License (ODbL)](./LICENCE).
