Vendored browser build of [js-yaml](https://github.com/nodeca/js-yaml), version
5.5.0, distributed under the accompanying MIT license. `tools/build.py` embeds it
in an isolated module wrapper inside the standalone reviewer; no runtime module
loader or package installation is needed on desktop or Android.

To update, change the pinned tools development dependency and copy
`node_modules/js-yaml/dist/browser/js-yaml.umd.min.js` and its `LICENSE` here.
Run the browser YAML regression tests and rebuild `view.js`.

[ts-fsrs-5.2.3.js](ts-fsrs-5.2.3.js) is the esbuild bundle of
[ts-fsrs](https://github.com/open-spaced-repetition/ts-fsrs) 5.2.3, covered by
[ts-fsrs-LICENSE](ts-fsrs-LICENSE). `tools/build.py` places it first, inside the
reviewer's closure, so `fsrs`, `State` and `Rating` are visible to everything after it.
