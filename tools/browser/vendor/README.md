Vendored ES-module builds, imported directly by the reviewer modules on desktop and
Android; no package installation is needed at runtime. Each file is the package's own
build with only its trailing `//# sourceMappingURL=` comment removed.

[js-yaml-5.5.0.js](js-yaml-5.5.0.js) is [js-yaml](https://github.com/nodeca/js-yaml)
5.5.0, distributed under the accompanying MIT license
([js-yaml-LICENSE](js-yaml-LICENSE)). To update, change the pinned tools development
dependency and copy `node_modules/js-yaml/dist/browser/js-yaml.esm.min.mjs` and its
`LICENSE` here, then run the browser YAML regression tests.

[ts-fsrs-5.2.3.js](ts-fsrs-5.2.3.js) is `dist/index.mjs` from the
[ts-fsrs](https://github.com/open-spaced-repetition/ts-fsrs) 5.2.3 npm package, covered
by [ts-fsrs-LICENSE](ts-fsrs-LICENSE). The reviewer imports `fsrs`, `State` and
`createEmptyCard` from it.
