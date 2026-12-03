# AGENTS.md — import-export

Also read `../../AGENTS.md` and `../../../AGENTS.md`; both remain applicable to this subtree.

Own `.obtracker` and generic CSV serialization/validation. Never implement Central networking.
Validate the ZIP container, strict UTF-8, manifest, checksums, row counts, schemas, IDs, enums,
referential integrity and cross-record invariants before persistence. Keep the Node-only native ZIP
codec on the `./native` subpath so renderer imports of the generic report CSV module do not pull in
Node built-ins. Portable archives include shared domain records only; do not add settings, favorites,
backup state, credentials or machine-local paths.
