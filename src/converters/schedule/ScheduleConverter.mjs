import { ZipExtractor } from '../../shared/ZipExtractor.mjs'
import { FolderReader } from '../../shared/FolderReader.mjs'
import { CsvParser } from '../../shared/CsvParser.mjs'
import { SqliteBuilder } from '../../shared/SqliteBuilder.mjs'
import { MetaWriter } from '../../shared/MetaWriter.mjs'
import { Validation } from '../../shared/Validation.mjs'
import { InputDetector } from '../../shared/InputDetector.mjs'
import { ScheduleSpecValidator } from './ScheduleSpecValidator.mjs'
import { ScheduleForeignKeyChecker } from './ScheduleForeignKeyChecker.mjs'
import { ScheduleCapabilityDetector } from './ScheduleCapabilityDetector.mjs'
import { ScheduleMetadataSchema } from './ScheduleMetadataSchema.mjs'
import specReference, { SPEC_URL, SPEC_REVISION } from './spec/spec-reference.mjs'
import { tmpdir } from 'node:os'
import { existsSync, mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { extract as tarExtract } from 'tar'


const CONVERTER_VERSION = 'geo-gtfs-toolkit@0.3.0'
const INSERT_BATCH_ROWS = 50000
const FULL_TEXT_TABLES = [ { filename: 'stops.txt', columns: [ 'stop_name' ] } ]


export class ScheduleConverter {
    // Files larger than this are read line by line from a temporary folder instead of memory.
    // A whole file as one string is limited to about 512 MB in Node; a national stop_times.txt
    // is larger than that.
    static STREAM_ABOVE_BYTES = 64 * 1024 * 1024


    static async run( { input, inputType = 'auto', force = false, dbPath, sourceUrl = null, streamAboveBytes = ScheduleConverter.STREAM_ABOVE_BYTES } ) {
        if( !Number.isInteger( streamAboveBytes ) || streamAboveBytes < 0 ) {
            throw new Error( `streamAboveBytes must be a non-negative integer, got: ${streamAboveBytes}` )
        }
        if( existsSync( dbPath ) ) {
            throw new Error( `GTFS-301: database already exists and is kept: ${dbPath}. Build into a new file name or move the old database away first` )
        }
        if( existsSync( `${dbPath}.new` ) ) {
            throw new Error( `GTFS-302: build file already exists, nothing was removed: ${dbPath}.new. Move it away (it may be left from an aborted build), then build again` )
        }
        const resolvedType = inputType === 'auto'
            ? InputDetector.detect( { input } ).inputType
            : inputType
        const workDir = mkdtempSync( join( tmpdir(), 'gtfs-convert-' ) )
        try {
            const result = await ScheduleConverter.#convert( { input, inputType: resolvedType, force, dbPath, sourceUrl, streamAboveBytes, workDir } )
            return result
        } finally {
            rmSync( workDir, { recursive: true, force: true } )
        }
    }


    static async #convert( { input, inputType, force, dbPath, sourceUrl, streamAboveBytes, workDir } ) {
        const parsedFiles = await ScheduleConverter.#loadAndParse( { input, inputType, streamAboveBytes, workDir } )
        const v = Validation.create()
        ScheduleSpecValidator.validate( { parsedFiles, validation: v } )
        const { rowCounts } = await ScheduleForeignKeyChecker.checkFiles( { parsedFiles, validation: v } )
        const report = v.report()

        if( report.errors.length > 0 && !force ) {
            return {
                status: false,
                dbPath: null,
                report,
                capabilities: null,
                seal: null,
                aborted: true
            }
        }

        const filesToWrite = force
            ? ScheduleConverter.#filterOutErrorFiles( { parsedFiles, errors: report.errors } )
            : parsedFiles

        const dbPathNew = `${dbPath}.new`
        const { db } = SqliteBuilder.createDatabase( {
            dbPath: dbPathNew,
            schema: ScheduleConverter.#buildSchema( { parsedFiles: filesToWrite } )
        } )

        await ScheduleConverter.#insertAll( { db, filesToWrite } )
        ScheduleConverter.#createIndexes( { db, filesToWrite } )
        ScheduleConverter.#createFullTextIndexes( { db, filesToWrite } )

        const writtenCounts = ScheduleConverter.#countRows( { filesToWrite, rowCounts } )
        const capabilities = ScheduleCapabilityDetector.detect( { parsedFiles: filesToWrite, rowCounts: writtenCounts } )

        const seal = ScheduleMetadataSchema.computeSeal( {
            validationReport: report,
            forceUsed: force && report.errors.length > 0
        } )

        const meta = ScheduleMetadataSchema.buildMeta( {
            qualitySeal: seal,
            specUrl: SPEC_URL,
            specRevision: SPEC_REVISION,
            converterVersion: CONVERTER_VERSION,
            sourceUrl,
            sourceHash: null,
            buildDate: new Date().toISOString(),
            rowCounts: writtenCounts,
            capabilities,
            validationReport: {
                errors: report.summary.errorCount,
                warnings: report.summary.warningCount,
                info: report.summary.infoCount
            }
        } )
        MetaWriter.writeMeta( { db, metaTable: meta } )

        SqliteBuilder.closeForReading( { db } )
        SqliteBuilder.atomicSwap( { dbPathNew, dbPathFinal: dbPath } )

        return {
            status: true,
            dbPath,
            report,
            capabilities,
            seal,
            aborted: false
        }
    }


    // In-memory files keep the shape of CsvParser.parse; a streamed file has rows === null and
    // carries the filePath it is read from.
    static async #loadAndParse( { input, inputType, streamAboveBytes, workDir } ) {
        const { files, largeFiles } = await ScheduleConverter.#extractFiles( { input, inputType, streamAboveBytes, workDir } )
        const parsed = new Map()
        files.forEach( ( buffer, filename ) => {
            const result = CsvParser.parse( { buffer, filename } )
            parsed.set( filename, result )
        } )
        await Array.from( largeFiles.entries() ).reduce( async ( previous, [ filename, filePath ] ) => {
            await previous
            const { headers, status, messages } = await CsvParser.readHeader( { filePath, filename } )
            parsed.set( filename, { headers, rows: null, status, messages, filePath } )
        }, Promise.resolve() )
        return parsed
    }


    static async #extractFiles( { input, inputType, streamAboveBytes, workDir } ) {
        if( inputType === 'zip' ) {
            const largeFilesFolder = ScheduleConverter.#subFolder( { workDir, name: 'large' } )
            return await ZipExtractor.extractZipToBuffer( { zipPath: input, largeFilesFolder, streamAboveBytes } )
        }
        if( inputType === 'buffer' ) {
            const largeFilesFolder = ScheduleConverter.#subFolder( { workDir, name: 'large' } )
            return await ZipExtractor.extractZipBufferToFiles( { buffer: input, largeFilesFolder, streamAboveBytes } )
        }
        if( inputType === 'folder' ) {
            return FolderReader.readFolder( { folderPath: input, streamAboveBytes } )
        }
        if( inputType === 'targz' ) {
            const tarFolder = ScheduleConverter.#subFolder( { workDir, name: 'targz' } )
            await tarExtract( { file: input, cwd: tarFolder } )
            return FolderReader.readFolder( { folderPath: tarFolder, streamAboveBytes } )
        }
        if( inputType === 'targz-buffer' ) {
            throw new Error( 'targz-buffer not yet implemented — write buffer to tmp file first' )
        }
        throw new Error( `Unsupported inputType: ${inputType}` )
    }


    static #subFolder( { workDir, name } ) {
        const folder = join( workDir, name )
        mkdirSync( folder )
        return folder
    }


    static async #insertAll( { db, filesToWrite } ) {
        await Array.from( filesToWrite.entries() ).reduce( async ( previous, [ filename, parsed ] ) => {
            await previous
            const tableName = ScheduleConverter.#tableNameFor( { filename } )
            if( !tableName ) return
            if( parsed.rows !== null ) {
                if( parsed.rows.length === 0 ) return
                SqliteBuilder.insertRows( { db, tableName, rows: parsed.rows } )
                return
            }
            const batch = []
            const flush = () => {
                if( batch.length === 0 ) return
                SqliteBuilder.insertRows( { db, tableName, rows: batch } )
                batch.length = 0
            }
            await CsvParser.streamRows( {
                filePath: parsed.filePath,
                filename,
                onRow: ( { row } ) => {
                    batch.push( row )
                    if( batch.length >= INSERT_BATCH_ROWS ) {
                        flush()
                    }
                }
            } )
            flush()
        }, Promise.resolve() )
    }


    // One index per primary key and per foreign-key field of the GTFS reference that the table
    // has. A single-column index is left out when the primary key already starts with it.
    static #createIndexes( { db, filesToWrite } ) {
        filesToWrite.forEach( ( parsed, filename ) => {
            const tableName = ScheduleConverter.#tableNameFor( { filename } )
            const fileSpec = specReference.files[ filename ]
            if( !tableName || !fileSpec ) return
            const present = new Set( parsed.headers )
            const primaryKey = Array.isArray( fileSpec.primaryKey ) ? fileSpec.primaryKey : []
            const hasPrimaryKey = primaryKey.length > 0 && primaryKey.every( ( column ) => present.has( column ) )
            const keyColumns = hasPrimaryKey ? [ primaryKey ] : []
            const foreignKeyColumns = fileSpec.fields
                .filter( ( field ) => field.foreignKey && present.has( field.name ) )
                .filter( ( field ) => !( hasPrimaryKey && primaryKey[ 0 ] === field.name ) )
                .map( ( field ) => [ field.name ] )
            const seen = new Set()
            keyColumns.concat( foreignKeyColumns )
                .filter( ( columns ) => {
                    const key = columns.join( ',' )
                    if( seen.has( key ) ) return false
                    seen.add( key )
                    return true
                } )
                .forEach( ( columns ) => SqliteBuilder.createIndex( { db, tableName, columns } ) )
        } )
    }


    static #createFullTextIndexes( { db, filesToWrite } ) {
        FULL_TEXT_TABLES.forEach( ( { filename, columns } ) => {
            const parsed = filesToWrite.get( filename )
            if( parsed === undefined ) return
            if( !columns.every( ( column ) => parsed.headers.includes( column ) ) ) return
            const tableName = ScheduleConverter.#tableNameFor( { filename } )
            SqliteBuilder.createFts5Index( { db, tableName, columns } )
        } )
    }


    static #buildSchema( { parsedFiles } ) {
        const schema = {}
        parsedFiles.forEach( ( parsed, filename ) => {
            const tableName = ScheduleConverter.#tableNameFor( { filename } )
            if( !tableName ) return
            const fileSpec = specReference.files[ filename ]
            if( !fileSpec ) {
                schema[ tableName ] = parsed.headers.map( ( h ) => ( { name: h, type: 'TEXT' } ) )
                return
            }
            const typeByName = new Map()
            fileSpec.fields.forEach( ( f ) => typeByName.set( f.name, f.type ) )
            schema[ tableName ] = parsed.headers.map( ( h ) => ( {
                name: h,
                type: typeByName.get( h ) || 'TEXT'
            } ) )
        } )
        return schema
    }


    static #tableNameFor( { filename } ) {
        if( filename.endsWith( '.txt' ) ) {
            return filename.replace( /\.txt$/, '' )
        }
        if( filename === 'locations.geojson' ) {
            return null
        }
        return null
    }


    static #filterOutErrorFiles( { parsedFiles, errors } ) {
        const badFiles = new Set( errors.map( ( e ) => e.file ) )
        const filtered = new Map()
        parsedFiles.forEach( ( parsed, filename ) => {
            if( !badFiles.has( filename ) ) {
                filtered.set( filename, parsed )
            }
        } )
        return filtered
    }


    static #countRows( { filesToWrite, rowCounts } ) {
        const counts = {}
        filesToWrite.forEach( ( parsed, filename ) => {
            counts[ filename ] = rowCounts[ filename ]
        } )
        return counts
    }
}
