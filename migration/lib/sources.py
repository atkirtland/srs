"""Source groups from config/exports.json: which vault notes hold each Anki note type's content."""
from __future__ import annotations
import _shared
from srs_tools.vault import *
from configuration import load_exports
EXPORTS, MARKDOWN_EXPORTS, CSV_EXPORTS = load_exports(Export, Field, TRANSFORMS, PREPARE_NOTES)
