"""Rebuild the standalone reviewer without Node or package installation."""
from pathlib import Path
import json

HERE = Path(__file__).resolve().parent
from srs_tools.configuration import US_STATES_BY_SLUG
yaml_bundle = "\nconst SRSYaml = (() => { const module = {exports: {}}, exports = module.exports, define = undefined;\n" + (HERE / "browser/vendor/js-yaml-5.5.0.js").read_text() + "\nreturn module.exports; })();\n"
def view_source():
    """The reviewer view: one closure split by screen, joined in filename order."""
    return "".join(p.read_text() for p in sorted((HERE / "browser/view").glob("*.js")))

hook = '''
  if (globalThis.__SRS_TEST__) {
    globalThis.SRS = {createScheduler,reviewAnalytics,reviewAudit,AUDIT,AUDIT_REASONS, reviewObservation,reviewSwipe,reviewKey,reviewInputAction,reviewInputName,bindReviewInput, compactReviewAnswer,maintenanceFileChoices,maintenanceMetadata,CardMaintenance, MaintenanceCache, maintenanceIdentity, maintenanceCardId, maintenanceQuestion, CatalogPublisher,ReviewerSessionCache, CatalogCache, ContentCheckProgress, preparePresidents, groupContentErrors, SchedulingIndex, SchedulingOrder, readCatalogPartitions, studyMemberships, composeStudyDocuments, splitProfiles, joinProfiles, hydrateCatalog, sourceBlocks, validateStudy, validateStudyFilter, matchesStudyFilter, browserCardTags, browserSearchFields, cardDueDay, compareBrowserCards, browserRowStatus, planBrowserSession, tokenizeQuery, parseQuery, queryToFilter, filterToQuery, queryPredicate, queryDeckProblem, queryNeedsReport, queryDeckScope, metricQuery, toggleQueryTerm, querySuggestions, queryDeckRef, resolveQueryDeck, QUERY_HELP, cardSettingsChanges, cardStatsText, reviewHistoryLine, browserRowText, cardSnippet, cardTitle, answerIsEmpty, skippedByTemplate, templatesSkippedByFilter, State, RATING_LABELS, reviewCardName, catalogProjection, emptyQueueMessage, cardSettingsEvent, answerEvent, withoutLastLogEvent, changedPathEffects, cardDependsOnPath, noteBody, sourceNoteUid, sourceTagList, blockMetadata, templateFields, metadataFilters, contentScanSignature, isTodaysAnswer, activeCountKind, maintenanceSummary, studyDayOfDate, dateOfStudyDay, studyProfileId, studyRuntimeManifest, studyDeckTree, studyDeckMatches, studyFilterNeedsMetadata, schedulerV2, effectiveSettings, renderV2, templateScriptParts, runTemplateScripts, resolveImageEmbeds, transformField, fieldsFromNote,
      queueKind, reviewQueueV2, reviewIntervalLabel, nextStateV2, studyDay, studyDayStart, dayNumber, cardSuspended,
      ReviewIndex, appendReview, validateEvent, saveSchedulerConfig, verifySchedulerConfig, parseCSV, indexRows, csvRowUid, searchableText, noteSearchText, csvField, csvLine, csvLayout, csvAddRow, csvReplaceRow, csvFormFields, csvMissingFields, csvDuplicateColumns, csvKeyText, csvDuplicates, csvRowSummary, configuredCards, initialState, prepareTaxonomy, US_STATES};
    return;
  }
'''
(HERE.parent / "view.js").write_text(
    "(() => {\n" + (HERE / "browser/vendor/ts-fsrs-5.2.3.js").read_text() + (HERE / "browser/browser-core.js").read_text() + (HERE / "browser/browser-review-index.js").read_text() + "\nconst US_STATES = " + json.dumps(US_STATES_BY_SLUG) + ";\n" +
    (HERE / "browser/browser-scheduler.js").read_text() + (HERE / "browser/browser-v2.js").read_text() + (HERE / "browser/browser-study.js").read_text() + (HERE / "browser/browser-card-browser.js").read_text() + (HERE / "browser/browser-query.js").read_text() + (HERE / "browser/browser-review.js").read_text() + (HERE / "browser/browser-sources.js").read_text() + (HERE / "browser/browser-csv-notes.js").read_text() + (HERE / "browser/browser-scheduling-index.js").read_text() + yaml_bundle + (HERE / "browser/browser-maintenance.js").read_text() + hook +
    view_source() + "\n})();\n")
