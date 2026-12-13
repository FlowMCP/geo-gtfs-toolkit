import specReference from './spec/spec-reference.mjs'
import { Validation } from '../../shared/Validation.mjs'
import { CsvParser } from '../../shared/CsvParser.mjs'


export class ScheduleForeignKeyChecker {
    // In-memory files only: every parsed file carries its rows.
    static check( { parsedFiles, validation } ) {
        const v = validation || Validation.create()
        const spec = specReference.files
        const { targets } = ScheduleForeignKeyChecker.#targetFields( { spec } )

        const keysByTable = new Map()
        parsedFiles.forEach( ( parsed, filename ) => {
            const fields = targets.get( filename )
            if( fields === undefined ) {
                return
            }
            const keySets = ScheduleForeignKeyChecker.#emptyKeySets( { fields, headers: parsed.headers } )
            keysByTable.set( filename, keySets )
            parsed.rows.forEach( ( row ) => ScheduleForeignKeyChecker.#collectKeys( { row, keySets } ) )
        } )

        parsedFiles.forEach( ( parsed, filename ) => {
            const fks = ScheduleForeignKeyChecker.#foreignKeysOf( { spec, filename } )
            if( fks.length === 0 ) {
                return
            }
            parsed.rows.forEach( ( row, rowIndex ) => {
                ScheduleForeignKeyChecker.#checkRow( { row, rowIndex, filename, fks, keysByTable, validation: v } )
            } )
        } )

        return v
    }


    // In-memory and streamed files (rows === null, read from filePath). Same findings as check();
    // also counts the rows of every file. Resolves with { validation, rowCounts }.
    static async checkFiles( { parsedFiles, validation } ) {
        const spec = specReference.files
        const { targets } = ScheduleForeignKeyChecker.#targetFields( { spec } )
        const entries = Array.from( parsedFiles.entries() )

        const keysByTable = new Map()
        await entries.reduce( async ( previous, [ filename, parsed ] ) => {
            await previous
            const fields = targets.get( filename )
            if( fields === undefined ) {
                return
            }
            const keySets = ScheduleForeignKeyChecker.#emptyKeySets( { fields, headers: parsed.headers } )
            keysByTable.set( filename, keySets )
            await ScheduleForeignKeyChecker.#eachRow( {
                parsed,
                filename,
                onRow: ( { row } ) => ScheduleForeignKeyChecker.#collectKeys( { row, keySets } )
            } )
        }, Promise.resolve() )

        const rowCounts = {}
        await entries.reduce( async ( previous, [ filename, parsed ] ) => {
            await previous
            const fks = ScheduleForeignKeyChecker.#foreignKeysOf( { spec, filename } )
            if( fks.length === 0 && parsed.rows !== null ) {
                rowCounts[ filename ] = parsed.rows.length
                return
            }
            const { rowCount } = await ScheduleForeignKeyChecker.#eachRow( {
                parsed,
                filename,
                onRow: ( { row, rowIndex } ) => {
                    ScheduleForeignKeyChecker.#checkRow( { row, rowIndex, filename, fks, keysByTable, validation } )
                }
            } )
            rowCounts[ filename ] = rowCount
        }, Promise.resolve() )

        return { validation, rowCounts }
    }


    static async #eachRow( { parsed, filename, onRow } ) {
        if( parsed.rows !== null ) {
            parsed.rows.forEach( ( row, rowIndex ) => onRow( { row, rowIndex } ) )
            return { rowCount: parsed.rows.length }
        }
        const { rowCount } = await CsvParser.streamRows( { filePath: parsed.filePath, filename, onRow } )
        return { rowCount }
    }


    // Map file -> Set of fields that some checked foreign key points to (every named target).
    static #targetFields( { spec } ) {
        const targets = new Map()
        Object.values( spec ).forEach( ( fileSpec ) => {
            fileSpec.fields
                .filter( ( field ) => field.foreignKey && !field.foreignKeyAllowsNewId )
                .forEach( ( field ) => {
                    field.foreignKeyTargets.forEach( ( { file, field: targetField } ) => {
                        if( !targets.has( file ) ) {
                            targets.set( file, new Set() )
                        }
                        targets.get( file ).add( targetField )
                    } )
                } )
        } )
        return { targets }
    }


    // A field that may introduce a new ID ("... or ID" in the reference) is not checked.
    static #foreignKeysOf( { spec, filename } ) {
        const fileSpec = spec[ filename ]
        if( !fileSpec ) {
            return []
        }
        return fileSpec.fields.filter( ( f ) => f.foreignKey && !f.foreignKeyAllowsNewId )
    }


    // Only fields the file actually has: a referenced field missing from the target file is
    // skipped during the check, as before.
    static #emptyKeySets( { fields, headers } ) {
        const present = new Set( headers || [] )
        const keySets = {}
        fields.forEach( ( fieldName ) => {
            if( present.has( fieldName ) ) {
                keySets[ fieldName ] = new Set()
            }
        } )
        return keySets
    }


    static #collectKeys( { row, keySets } ) {
        Object.entries( keySets ).forEach( ( [ fieldName, values ] ) => {
            const v = row[ fieldName ]
            if( v !== undefined && v !== null && v !== '' ) {
                values.add( v )
            }
        } )
    }


    static #checkRow( { row, rowIndex, filename, fks, keysByTable, validation } ) {
        fks.forEach( ( field ) => {
            const value = row[ field.name ]
            if( value === undefined || value === null || value === '' ) {
                return
            }
            // Only targets the feed has can be checked; a value is valid in any of them.
            const targetSets = field.foreignKeyTargets
                .map( ( { file, field: targetField } ) => {
                    const targetIndex = keysByTable.get( file )
                    return targetIndex ? targetIndex[ targetField ] : undefined
                } )
                .filter( ( targetSet ) => targetSet !== undefined )
            if( targetSets.length === 0 ) {
                return
            }
            if( !targetSets.some( ( targetSet ) => targetSet.has( value ) ) ) {
                const named = field.foreignKeyTargets.map( ( { file, field: targetField } ) => `${file}.${targetField}` ).join( ' or ' )
                validation.error( 'GTFS-003', filename, `${field.name} "${value}" (row ${rowIndex + 2}) not in ${named}` )
            }
        } )
    }
}
