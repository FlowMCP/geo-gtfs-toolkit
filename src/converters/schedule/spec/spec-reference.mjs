// Re-exports the active GTFS Schedule spec-reference snapshot.
//
// Calibrated against the official GTFS Schedule Reference:
//   https://gtfs.org/documentation/schedule/reference/
// Source-of-truth Markdown (Apache 2.0):
//   https://github.com/google/transit/blob/master/gtfs/spec/en/reference.md
//
// Active revision: 2026-04-27  (downloaded on 2026-05-21)
// Active JSON:     ./spec-reference-2026-04-27.json
//
// To track a new GTFS revision: drop a new reference.md, run
//   node tools/build-spec-reference.mjs /path/to/reference.md
// to generate a new spec-reference-YYYY-MM-DD.json, then update both the
// import path below and the SPEC_REVISION constant.

import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'


const __dirname = dirname( fileURLToPath( import.meta.url ) )
const specReference = JSON.parse( readFileSync( join( __dirname, 'spec-reference-2026-04-27.json' ), 'utf-8' ) )


// The reference names some foreign keys with alternatives ("`calendar.service_id` or
// `calendar_dates.service_id`") or lets the field introduce a new ID ("`calendar.service_id` or
// ID"). The JSON keeps only the first target in `foreignKey`. Every target is read here from the
// verbatim `rawType`, in this one place: `foreignKeyTargets` lists them, `foreignKeyAllowsNewId`
// marks a field whose value need not exist anywhere.
const FOREIGN_KEY_REFERENCE = /`([a-z_]+)\.([a-z_]+)`/g


export const parseForeignKeyTargets = ( { rawType } ) => {
    const targets = Array.from( rawType.matchAll( FOREIGN_KEY_REFERENCE ) )
        .map( ( [ , table, field ] ) => ( { file: `${table}.txt`, field } ) )
    const allowsNewId = /\bor ID\s*$/.test( rawType )
    return { targets, allowsNewId }
}


Object.values( specReference.files ).forEach( ( fileSpec ) => {
    fileSpec.fields
        .filter( ( field ) => field.foreignKey )
        .forEach( ( field ) => {
            const { targets, allowsNewId } = parseForeignKeyTargets( { rawType: field.rawType } )
            field.foreignKeyTargets = targets.length > 0 ? targets : [ field.foreignKey ]
            field.foreignKeyAllowsNewId = allowsNewId
        } )
} )


export const SPEC_REVISION = '2026-04-27'
export const SPEC_URL = 'https://gtfs.org/documentation/schedule/reference/'
export const SPEC_SOURCE_MARKDOWN = 'https://github.com/google/transit/blob/master/gtfs/spec/en/reference.md'
export const SPEC_DOWNLOADED_AT = '2026-05-21'
export default specReference
