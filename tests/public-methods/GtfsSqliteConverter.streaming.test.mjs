import { describe, test, expect, afterEach } from '@jest/globals'
import Database from 'better-sqlite3'
import { GtfsSqliteConverter } from '../../src/GtfsSqliteConverter.mjs'
import { ScheduleDefaultMethods } from '../../src/converters/schedule/ScheduleDefaultMethods.mjs'
import { ScheduleMetadataSchema } from '../../src/converters/schedule/ScheduleMetadataSchema.mjs'
import { buildMinimalValidZip, buildBrokenFkZip } from '../helpers/build-minimal-zip.mjs'
import { buildZipBuffer } from '../helpers/zip-builder.mjs'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'


// Files above streamAboveBytes are read line by line from a temporary folder. streamAboveBytes: 0
// streams every file, so each test compares that path against the in-memory path on one feed.

let tmpDir = null


const setupTmpDir = () => {
    tmpDir = mkdtempSync( join( tmpdir(), 'gtfs-stream-' ) )
    return tmpDir
}


afterEach( () => {
    if( tmpDir && existsSync( tmpDir ) ) {
        rmSync( tmpDir, { recursive: true, force: true } )
        tmpDir = null
    }
} )


const EDGE_ENTRIES = [
    [ 'agency.txt',     '\uFEFFagency_id,agency_name,agency_url,agency_timezone\r\nDB,"Deutsche Bahn, Fernverkehr",https://bahn.de,Europe/Berlin\r\n' ],
    [ 'stops.txt',      'stop_id,stop_name,stop_lat,stop_lon\nS1,Hauptbahnhof,48.4011,9.9876\n\nS2,"Markt ""Alt""",48.4014,9.9912\nS3,Ulm Ost,48.40,9.99\n' ],
    [ 'routes.txt',     'route_id,agency_id,route_short_name,route_long_name,route_type\nR1,DB,ICE 100,Hamburg-Ulm,2' ],
    [ 'trips.txt',      'trip_id,route_id,service_id\rT1,R1,WORKDAY\rT2,R1,WORKDAY' ],
    [ 'stop_times.txt', 'trip_id,arrival_time,departure_time,stop_id,stop_sequence\nT1,08:00:00,08:00:00,S1,1\nT1,08:10:00,08:10:00,S2,2\nT2,09:00:00,09:00:00,S3,1\nT2,09:05:00,09:05:00,S1,2' ],
    [ 'calendar.txt',   'service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\nWORKDAY,1,1,1,1,1,0,0,20260101,20261231' ]
]


const dumpTables = ( { dbPath } ) => {
    const db = new Database( dbPath, { readonly: true } )
    const names = db.prepare( "SELECT name FROM sqlite_master WHERE type = 'table' AND name != 'meta' AND name NOT LIKE 'stops_fts%' ORDER BY name" ).all()
        .map( ( { name } ) => name )
    const tables = {}
    names.forEach( ( name ) => {
        tables[ name ] = db.prepare( `SELECT * FROM "${name}" ORDER BY rowid` ).all()
    } )
    db.close()
    return { tables }
}


const metaWithoutDate = ( { dbPath } ) => {
    const meta = ScheduleMetadataSchema.parseMeta( { dbPath } )
    return {
        qualitySeal: meta.qualitySeal,
        converterVersion: meta.converterVersion,
        rowCounts: meta.rowCounts,
        capabilities: meta.capabilities,
        validationReport: meta.validationReport
    }
}


const convertBoth = async ( { input, inputType, force = false } ) => {
    const memoryPath = join( tmpDir, 'memory.db' )
    const streamPath = join( tmpDir, 'stream.db' )
    const memory = await GtfsSqliteConverter.start( { input, inputType, dbPath: memoryPath, force } )
    const streamed = await GtfsSqliteConverter.start( { input, inputType, dbPath: streamPath, force, streamAboveBytes: 0 } )
    return { memory, streamed, memoryPath, streamPath }
}


describe( 'GtfsSqliteConverter — streamed large files', () => {
    test( 'buffer input: streamed and in-memory conversion write identical tables and metadata', async () => {
        setupTmpDir()
        const input = await buildZipBuffer( { entries: EDGE_ENTRIES } )
        const { memory, streamed, memoryPath, streamPath } = await convertBoth( { input, inputType: 'buffer' } )

        expect( memory.status ).toBe( true )
        expect( streamed.status ).toBe( true )
        expect( streamed.seal ).toBe( memory.seal )
        expect( streamed.capabilities ).toEqual( memory.capabilities )
        expect( streamed.report ).toEqual( memory.report )
        expect( dumpTables( { dbPath: streamPath } ) ).toEqual( dumpTables( { dbPath: memoryPath } ) )
        expect( metaWithoutDate( { dbPath: streamPath } ) ).toEqual( metaWithoutDate( { dbPath: memoryPath } ) )
    } )


    test( 'line and field rules hold when streamed: BOM, CRLF, lone CR, quotes, empty lines', async () => {
        setupTmpDir()
        const input = await buildZipBuffer( { entries: EDGE_ENTRIES } )
        const dbPath = join( tmpDir, 'stream.db' )
        await GtfsSqliteConverter.start( { input, inputType: 'buffer', dbPath, streamAboveBytes: 0 } )
        const { tables } = dumpTables( { dbPath } )

        expect( tables.agency[ 0 ].agency_id ).toBe( 'DB' )
        expect( tables.agency[ 0 ].agency_name ).toBe( 'Deutsche Bahn, Fernverkehr' )
        expect( tables.stops.map( ( row ) => row.stop_name ) ).toEqual( [ 'Hauptbahnhof', 'Markt "Alt"', 'Ulm Ost' ] )
        expect( tables.trips.map( ( row ) => row.trip_id ) ).toEqual( [ 'T1', 'T2' ] )
        expect( metaWithoutDate( { dbPath } ).rowCounts ).toEqual( {
            'agency.txt': 1, 'stops.txt': 3, 'routes.txt': 1, 'trips.txt': 2, 'stop_times.txt': 4, 'calendar.txt': 1
        } )
    } )


    test( 'zip file input streams large entries from disk', async () => {
        setupTmpDir()
        const zipPath = join( tmpDir, 'feed.zip' )
        writeFileSync( zipPath, await buildMinimalValidZip() )
        const { memory, streamed, memoryPath, streamPath } = await convertBoth( { input: zipPath, inputType: 'zip' } )

        expect( streamed.seal ).toBe( 'sqlite-gtfs' )
        expect( streamed.report ).toEqual( memory.report )
        expect( dumpTables( { dbPath: streamPath } ) ).toEqual( dumpTables( { dbPath: memoryPath } ) )
    } )


    test( 'folder input streams large files in place', async () => {
        setupTmpDir()
        const folder = join( tmpDir, 'feed' )
        mkdirSync( folder )
        EDGE_ENTRIES.forEach( ( [ name, content ] ) => writeFileSync( join( folder, name ), content ) )
        const { memory, streamed, memoryPath, streamPath } = await convertBoth( { input: folder, inputType: 'folder' } )

        expect( streamed.status ).toBe( true )
        expect( streamed.report ).toEqual( memory.report )
        expect( dumpTables( { dbPath: streamPath } ) ).toEqual( dumpTables( { dbPath: memoryPath } ) )
        expect( existsSync( join( folder, 'stop_times.txt' ) ) ).toBe( true )
    } )


    test( 'a broken foreign key in a streamed file aborts with the same findings', async () => {
        setupTmpDir()
        const input = await buildBrokenFkZip()
        const { memory, streamed, streamPath } = await convertBoth( { input, inputType: 'buffer' } )

        expect( streamed.aborted ).toBe( true )
        expect( streamed.status ).toBe( false )
        expect( streamed.report ).toEqual( memory.report )
        expect( streamed.report.errors.filter( ( e ) => e.code === 'GTFS-003' ).length ).toBeGreaterThan( 0 )
        expect( existsSync( streamPath ) ).toBe( false )
    } )


    test( 'force with a broken foreign key leaves out the same files', async () => {
        setupTmpDir()
        const input = await buildBrokenFkZip()
        const { memory, streamed, memoryPath, streamPath } = await convertBoth( { input, inputType: 'buffer', force: true } )

        expect( streamed.status ).toBe( true )
        expect( streamed.seal ).toBeNull()
        expect( dumpTables( { dbPath: streamPath } ) ).toEqual( dumpTables( { dbPath: memoryPath } ) )
        expect( metaWithoutDate( { dbPath: streamPath } ) ).toEqual( metaWithoutDate( { dbPath: memoryPath } ) )
    } )


    test( 'an unsafe file name of a large zip entry is refused', async () => {
        setupTmpDir()
        const input = await buildZipBuffer( { entries: [ [ 'stop times.txt', 'trip_id\nT1' ] ] } )
        const dbPath = join( tmpDir, 'out.db' )

        await expect( GtfsSqliteConverter.start( { input, inputType: 'buffer', dbPath, streamAboveBytes: 0 } ) )
            .rejects.toThrow( 'Unsafe file name in archive: stop times.txt' )
    } )


    test( 'streamAboveBytes must be a non-negative integer', async () => {
        setupTmpDir()
        const input = await buildMinimalValidZip()
        const dbPath = join( tmpDir, 'out.db' )

        await expect( GtfsSqliteConverter.start( { input, inputType: 'buffer', dbPath, streamAboveBytes: -1 } ) )
            .rejects.toThrow( 'streamAboveBytes must be a non-negative integer' )
    } )
} )


describe( 'GtfsSqliteConverter — indexes and full-text search', () => {
    test( 'creates one index per primary key and foreign-key field of the reference', async () => {
        setupTmpDir()
        const dbPath = join( tmpDir, 'out.db' )
        await GtfsSqliteConverter.start( { input: await buildMinimalValidZip(), inputType: 'buffer', dbPath } )
        const db = new Database( dbPath, { readonly: true } )
        const indexes = db.prepare( "SELECT tbl_name, name FROM sqlite_master WHERE type = 'index' ORDER BY name" ).all()
        db.close()
        const names = indexes.map( ( { name } ) => name )

        expect( names ).toEqual( expect.arrayContaining( [
            'idx_agency_agency_id',
            'idx_stops_stop_id',
            'idx_routes_route_id',
            'idx_routes_agency_id',
            'idx_trips_trip_id',
            'idx_trips_route_id',
            'idx_trips_service_id',
            'idx_stop_times_trip_id_stop_sequence',
            'idx_stop_times_stop_id',
            'idx_calendar_service_id'
        ] ) )
        expect( names ).not.toContain( 'idx_stop_times_trip_id' )
    } )


    test( 'builds stops_fts over stop_name; the default method searchStops reads through it', async () => {
        setupTmpDir()
        const dbPath = join( tmpDir, 'out.db' )
        await GtfsSqliteConverter.start( { input: await buildMinimalValidZip(), inputType: 'buffer', dbPath, streamAboveBytes: 0 } )
        const { sqlTemplate } = ScheduleDefaultMethods.getMethodByName( { name: 'searchStops' } )
        const db = new Database( dbPath, { readonly: true } )
        const rows = db.prepare( sqlTemplate ).all( { query: 'Hauptbahnhof', limit: 5 } )
        db.close()

        expect( rows ).toEqual( [ { stop_id: 'S1', stop_name: 'Hauptbahnhof', stop_lat: 48.4011, stop_lon: 9.9876 } ] )
    } )
} )


describe( 'GtfsSqliteConverter — finished file', () => {
    test( 'is one self-contained file that opens read-only', async () => {
        setupTmpDir()
        const dbPath = join( tmpDir, 'out.db' )
        await GtfsSqliteConverter.start( { input: await buildMinimalValidZip(), inputType: 'buffer', dbPath } )

        expect( existsSync( `${dbPath}-wal` ) ).toBe( false )
        expect( existsSync( `${dbPath}-shm` ) ).toBe( false )
        const db = new Database( dbPath, { readonly: true, fileMustExist: true } )
        const mode = db.pragma( 'journal_mode', { simple: true } )
        const stops = db.prepare( 'SELECT COUNT(*) AS n FROM stops' ).get()
        db.close()

        expect( mode ).toBe( 'delete' )
        expect( stops.n ).toBe( 2 )
    } )
} )
