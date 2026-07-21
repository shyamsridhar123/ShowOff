# Contributing to ShowOff

Contributions are welcome. Please read this guide before submitting a pull request.

## Code of conduct

Be respectful and constructive in all interactions. This project follows the
Contributor Covenant code of conduct (https://www.contributor-covenant.org/).

## How to contribute

1. Fork https://github.com/shyamsridhar123/ShowOff
2. Create a branch: `git checkout -b my-feature`
3. Make your changes
4. Run `npm test` and confirm it passes with no failures
5. Commit with a clear message describing what and why
6. Open a pull request against `main`

## What to contribute

- Bug fixes in the validator, runtime tests, or scaffolding files
- Improvements to `docs/architecture.md`
- Additional evals in `evals/evals.json`
- Skill content (`skills/showoff/SKILL.md`, `references/`, `templates/`,
  `scripts/`) following the design described in `docs/architecture.md`

## What not to contribute

- External npm dependencies in `package.json`
- Changes to files outside the set listed in README.md
- Content that reproduces phrasing or assets from third-party projects
- Built-in audio assets or podcast output features

## Validation

All pull requests must pass `npm test`. Run it before pushing:

```
npm test
```

`npm test` runs the skill validator and the runtime tests. All failures
must be resolved before a pull request is merged.

## License

By contributing, you agree that your contributions will be licensed under
the MIT License that covers this project.
