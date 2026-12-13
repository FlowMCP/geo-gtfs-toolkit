# Changelog

All notable changes to this project are documented in this file.
The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.3.0] - 2026-12-13

National feeds convert (the full German feed of gtfs.de: `stop_times.txt` 1.44 GB, about 32 million rows).

### Added
- `streamAboveBytes` option of `GtfsSqliteConverter.start` (default 64 MiB). Larger files are read line by line from a temporary folder instead of memory; foreign keys are checked in one pass, rows inserted in batches in a second.
- `CsvParser.streamRows` and `CsvParser.readHeader`, with the same line and field rules as `CsvParser.parse`.
- `SqliteBuilder.createIndex`. The converter creates one index per primary key and foreign-key field of the GTFS reference, and `stops_fts` over `stop_name`.
- `ScheduleForeignKeyChecker.checkFiles` for in-memory and streamed files; it also counts rows.

### Changed
- The foreign-key index holds only fields that a foreign key points to.
- `ZipExtractor` and `FolderReader` return `largeFiles` next to `files`.
- Converter version in the metadata: `geo-gtfs-toolkit@0.3.0`.

### Fixed
- Foreign keys with alternatives in the GTFS reference accept every named target: `trips.service_id` resolves through `calendar.txt` or `calendar_dates.txt`. A field that may introduce a new ID (`calendar_dates.service_id`, "`calendar.service_id` or ID") is not checked. Before, only the first target counted, and the full German feed failed with 67,990 false GTFS-003 errors. The targets are read from the verbatim `rawType` of the reference (`foreignKeyTargets`, `foreignKeyAllowsNewId`).
- The finished database is left in `journal_mode = DELETE` (`SqliteBuilder.closeForReading`). Left in WAL mode, it could be opened read-only only where its `-shm` file existed or could be created (SQLite error 14).
- Table and column names from a feed's header lines are quoted with doubled quote characters; a header could break out of its identifier before.
- The default method `searchStops` reads through `stops_fts` joined with `stops`; it selected columns the full-text table does not have.

## [0.2.0] - 2026-06-04

Geo-standard alignment and FeatureCollection output (Memo 100).

### Added
- Spatial methods returning normalized lon-first **RFC-7946 FeatureCollections**.
- `FlowMcpAdapter` for FlowMCP CLI integration, with a synthetic Mini-GTFS test fixture.

### Changed
- Aligned to the geo add-on standard (naming, English README).
- Moved `better-sqlite3` to `peerDependencies` for consumer compatibility.
- **Renamed repository** `gtfs-sqlite-toolkit` → `geo-gtfs-toolkit` (Memo 106).
  The old URL redirects; the npm package name is `geo-gtfs-toolkit`.

### Fixed
- CI no longer fails the build on a Codecov upload error (best-effort coverage upload).

## [0.1.0] - 2026-05-21

Initial release (Memo 051).

### Added
- Convert **GTFS Schedule feeds (CSV in ZIP) to queryable SQLite** with a quality
  seal, capability detection, and reusable default queries.
