import { describe, test, expect, afterEach } from '@jest/globals'
import { SqliteBuilder } from '../../src/shared/SqliteBuilder.mjs'
import { existsSync, unlinkSync, mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'


let tmpDir = null


const setupTmpDir = () => {
    tmpDir = mkdtempSync( join( tmpdir(), 'gtfs-test-' ) )
    return tmpDir
}


afterEach( () => {
    if( tmpDir && existsSync( tmpDir ) ) {
        rmSync( tmpDir, { recursive: true, force: true } )
        tmpDir = null
    }
} )


describe( 'SqliteBuilder', () => {
    test( 'createDatabase creates file and tables', () => {
        setupTmpDir()
        const dbPath = join( tmpDir, 'test.db' )
        const schema = {
            agency: [
                { name: 'agency_id', type: 'TEXT PRIMARY KEY' },
                { name: 'agency_name', type: 'TEXT' }
            ]
        }
        const { db } = SqliteBuilder.createDatabase( { dbPath, schema } )
        expect( existsSync( dbPath ) ).toBe( true )
        const tables = db.prepare( "SELECT name FROM sqlite_master WHERE type='table'" ).all()
        expect( tables.some( ( t ) => t.name === 'agency' ) ).toBe( true )
        SqliteBuilder.close( { db } )
    } )


    test( 'insertRows persists data', () => {
        setupTmpDir()
        const dbPath = join( tmpDir, 'test.db' )
        const schema = {
            agency: [
                { name: 'agency_id', type: 'TEXT PRIMARY KEY' },
                { name: 'agency_name', type: 'TEXT' }
            ]
        }
        const { db } = SqliteBuilder.createDatabase( { dbPath, schema } )
        const { inserted } = SqliteBuilder.insertRows( {
            db,
            tableName: 'agency',
            rows: [
                { agency_id: 'DB', agency_name: 'Deutsche Bahn' },
                { agency_id: 'SWU', agency_name: 'SWU Ulm' }
            ]
        } )
        expect( inserted ).toBe( 2 )
        const count = db.prepare( 'SELECT COUNT(*) AS n FROM agency' ).get()
        expect( count.n ).toBe( 2 )
        SqliteBuilder.close( { db } )
    } )


    test( 'insertRows with empty array returns 0', () => {
        setupTmpDir()
        const dbPath = join( tmpDir, 'test.db' )
        const { db } = SqliteBuilder.createDatabase( {
            dbPath,
            schema: { x: [ { name: 'id', type: 'TEXT' } ] }
        } )
        const { inserted } = SqliteBuilder.insertRows( { db, tableName: 'x', rows: [] } )
        expect( inserted ).toBe( 0 )
        SqliteBuilder.close( { db } )
    } )


    test( 'createFts5Index creates FTS table', () => {
        setupTmpDir()
        const dbPath = join( tmpDir, 'test.db' )
        const { db } = SqliteBuilder.createDatabase( {
            dbPath,
            schema: { stops: [ { name: 'stop_id', type: 'TEXT' }, { name: 'stop_name', type: 'TEXT' } ] }
        } )
        SqliteBuilder.insertRows( { db, tableName: 'stops', rows: [
            { stop_id: '1', stop_name: 'Hauptbahnhof' },
            { stop_id: '2', stop_name: 'Marktplatz' }
        ] } )
        const { ftsTable } = SqliteBuilder.createFts5Index( {
            db,
            tableName: 'stops',
            columns: [ 'stop_name' ]
        } )
        expect( ftsTable ).toBe( 'stops_fts' )
        const matches = db.prepare( "SELECT * FROM stops_fts WHERE stop_name MATCH 'Hauptbahnhof'" ).all()
        expect( matches.length ).toBeGreaterThan( 0 )
        SqliteBuilder.close( { db } )
    } )


    test( 'atomicSwap renames db file', () => {
        setupTmpDir()
        const dbPathNew = join( tmpDir, 'test.db.new' )
        const dbPathFinal = join( tmpDir, 'test.db' )
        const { db } = SqliteBuilder.createDatabase( {
            dbPath: dbPathNew,
            schema: { x: [ { name: 'id', type: 'TEXT' } ] }
        } )
        SqliteBuilder.close( { db } )
        const { dbPath } = SqliteBuilder.atomicSwap( { dbPathNew, dbPathFinal } )
        expect( dbPath ).toBe( dbPathFinal )
        expect( existsSync( dbPathFinal ) ).toBe( true )
        expect( existsSync( dbPathNew ) ).toBe( false )
    } )


    test( 'atomicSwap keeps an existing database and leaves the new build in place (GTFS-301)', () => {
        setupTmpDir()
        const dbPathNew = join( tmpDir, 'kept.db.new' )
        const dbPathFinal = join( tmpDir, 'kept.db' )
        writeFileSync( dbPathFinal, 'existing database' )
        const { db } = SqliteBuilder.createDatabase( {
            dbPath: dbPathNew,
            schema: { x: [ { name: 'id', type: 'TEXT' } ] }
        } )
        SqliteBuilder.close( { db } )
        expect( () => SqliteBuilder.atomicSwap( { dbPathNew, dbPathFinal } ) ).toThrow( 'GTFS-301' )
        expect( readFileSync( dbPathFinal, 'utf8' ) ).toBe( 'existing database' )
        expect( existsSync( dbPathNew ) ).toBe( true )
    } )


    test( 'createDatabase never removes an existing file (GTFS-302)', () => {
        setupTmpDir()
        const dbPath = join( tmpDir, 'left.db.new' )
        writeFileSync( dbPath, 'left from an aborted build' )
        expect( () => SqliteBuilder.createDatabase( { dbPath, schema: { x: [ { name: 'id', type: 'TEXT' } ] } } ) ).toThrow( 'GTFS-302' )
        expect( readFileSync( dbPath, 'utf8' ) ).toBe( 'left from an aborted build' )
    } )


    test( 'openDatabase never creates a missing database', () => {
        setupTmpDir()
        const dbPath = join( tmpDir, 'absent.db' )
        expect( () => SqliteBuilder.openDatabase( { dbPath } ) ).toThrow()
        expect( existsSync( dbPath ) ).toBe( false )
    } )


    test( 'atomicSwap throws if source missing', () => {
        setupTmpDir()
        expect( () => SqliteBuilder.atomicSwap( {
            dbPathNew: join( tmpDir, 'missing.db' ),
            dbPathFinal: join( tmpDir, 'final.db' )
        } ) ).toThrow( 'Source DB does not exist' )
    } )


    test( 'openDatabase opens existing database', () => {
        setupTmpDir()
        const dbPath = join( tmpDir, 'test.db' )
        const { db: db1 } = SqliteBuilder.createDatabase( {
            dbPath,
            schema: { x: [ { name: 'id', type: 'TEXT' } ] }
        } )
        SqliteBuilder.close( { db: db1 } )
        const { db: db2 } = SqliteBuilder.openDatabase( { dbPath } )
        const tables = db2.prepare( "SELECT name FROM sqlite_master WHERE type='table'" ).all()
        expect( tables.some( ( t ) => t.name === 'x' ) ).toBe( true )
        SqliteBuilder.close( { db: db2 } )
    } )
} )


describe( 'SqliteBuilder — identifiers from untrusted headers', () => {
    test( 'a quote inside a column name stays inside the identifier', () => {
        setupTmpDir()
        const dbPath = join( tmpDir, 'quoted.db' )
        const hostile = 'a" TEXT ); DROP TABLE "keep'
        const { db } = SqliteBuilder.createDatabase( {
            dbPath,
            schema: { keep: [ { name: 'id', type: 'TEXT' } ], t: [ { name: hostile, type: 'TEXT' } ] }
        } )
        SqliteBuilder.insertRows( { db, tableName: 't', rows: [ { [ hostile ]: 'v' } ] } )
        const tables = db.prepare( "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name" ).all().map( ( t ) => t.name )
        const row = db.prepare( 'SELECT * FROM t' ).get()
        SqliteBuilder.close( { db } )

        expect( tables ).toEqual( [ 'keep', 't' ] )
        expect( row ).toEqual( { [ hostile ]: 'v' } )
    } )


    test( 'createIndex names the index after table and columns', () => {
        setupTmpDir()
        const dbPath = join( tmpDir, 'index.db' )
        const { db } = SqliteBuilder.createDatabase( {
            dbPath,
            schema: { stop_times: [ { name: 'trip_id', type: 'TEXT' }, { name: 'stop_sequence', type: 'INTEGER' } ] }
        } )
        const { indexName } = SqliteBuilder.createIndex( { db, tableName: 'stop_times', columns: [ 'trip_id', 'stop_sequence' ] } )
        const columns = db.prepare( `PRAGMA index_info( "${indexName}" )` ).all().map( ( c ) => c.name )
        SqliteBuilder.close( { db } )

        expect( indexName ).toBe( 'idx_stop_times_trip_id_stop_sequence' )
        expect( columns ).toEqual( [ 'trip_id', 'stop_sequence' ] )
    } )
} )
