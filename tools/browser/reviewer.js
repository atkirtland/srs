// The reviewer view, started by ../../view.js with Dataview's `dv` and `input`.
//
// Each module in view/ installs one part of a reviewer: a screen, or the plumbing the
// screens share. They share one object, `ctx`, per open reviewer:
//   - mutable view state, read and written as ctx.manifest, ctx.busy, ...
//   - constants and functions a module provides to the others. A module takes the ones
//     installed before it by name at the top of install() (`const {api, message} = ctx`)
//     and reaches ones installed after it, which exist only once startup completes,
//     as ctx.name.
// Modules install in the order below; the shell returns false when Dataview re-ran the
// script and it reattached the reviewer already open on this component.
import { install as shell } from "./view/00-shell.js";
import { install as state } from "./view/10-state.js";
import { install as contentCheck } from "./view/11-content-check.js";
import { install as maintenance } from "./view/12-maintenance.js";
import { install as sources } from "./view/13-sources.js";
import { install as reviewIndex } from "./view/14-review-index.js";
import { install as cardDisplay } from "./view/15-card-display.js";
import { install as searchText } from "./view/16-search-text.js";
import { install as decks } from "./view/20-decks.js";
import { install as analytics } from "./view/30-analytics.js";
import { install as cardBrowser } from "./view/40-card-browser.js";
import { install as cardEditor } from "./view/45-card-editor.js";
import { install as noteForm } from "./view/47-note-form.js";
import { install as configuration } from "./view/50-configuration.js";
import { install as review } from "./view/60-review.js";
import { install as reset } from "./view/65-reset.js";
import { install as runtime } from "./view/70-runtime.js";
import { install as undo } from "./view/75-undo.js";
import { install as changes } from "./view/80-changes.js";
import { install as startup } from "./view/90-startup.js";

export const PARTS = [shell, state, contentCheck, maintenance, sources, reviewIndex, cardDisplay,
  searchText, decks, analytics, cardBrowser, cardEditor, noteForm, configuration, review, reset,
  runtime, undo, changes, startup];

// `ctx` may be supplied (tests pass one that reports names read before they are set).
export async function run(dv, input, ctx = {}) {
  ctx.dv = dv;
  ctx.input = input;
  for (const install of PARTS) if (await install(ctx) === false) return;
}
