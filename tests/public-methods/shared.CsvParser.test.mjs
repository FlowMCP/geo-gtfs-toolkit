import { describe, test, expect } from '@jest/globals'
import { CsvParser } from '../../src/shared/CsvParser.mjs'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'


const toBuf = ( s ) => Buffer.from( s, 'utf-8' )


describe( 'CsvParser', () => {
    test( 'parses simple CSV with header and rows', () => {
        const buf = toBuf( 'agency_id,agency_name\nDB,Deutsche Bahn\nSWU,SWU Ulm' )
        const { headers, rows, status } = CsvParser.parse( { buffer: buf, filename: 'agency.txt' } )
        expect( status ).toBe( true )
        expect( headers ).toEqual( [ 'agency_id', 'agency_name' ] )
        expect( rows.length ).toBe( 2 )
        expect( rows[ 0 ].agency_id ).toBe( 'DB' )
        expect( rows[ 1 ].agency_name ).toBe( 'SWU Ulm' )
    } )


    test( 'handles quoted fields with commas', () => {
        const buf = toBuf( 'stop_id,stop_name\n1,"Foo, Bar"\n2,Baz' )
        const { rows, status } = CsvParser.parse( { buffer: buf, filename: 'stops.txt' } )
        expect( status ).toBe( true )
        expect( rows[ 0 ].stop_name ).toBe( 'Foo, Bar' )
        expect( rows[ 1 ].stop_name ).toBe( 'Baz' )
    } )


    test( 'handles escaped quotes', () => {
        const buf = toBuf( 'name\n"He said ""hi"""' )
        const { rows } = CsvParser.parse( { buffer: buf, filename: 'x.txt' } )
        expect( rows[ 0 ].name ).toBe( 'He said "hi"' )
    } )


    test( 'handles CRLF line endings', () => {
        const buf = toBuf( 'a,b\r\n1,2\r\n3,4' )
        const { rows } = CsvParser.parse( { buffer: buf, filename: 'x.txt' } )
        expect( rows.length ).toBe( 2 )
        expect( rows[ 0 ] ).toEqual( { a: '1', b: '2' } )
    } )


    test( 'strips BOM', () => {
        const buf = Buffer.concat( [ Buffer.from( [ 0xEF, 0xBB, 0xBF ] ), toBuf( 'a,b\n1,2' ) ] )
        const { headers } = CsvParser.parse( { buffer: buf, filename: 'x.txt' } )
        expect( headers ).toEqual( [ 'a', 'b' ] )
    } )


    test( 'returns GTFS-006 for empty file', () => {
        const buf = toBuf( '' )
        const { status, messages } = CsvParser.parse( { buffer: buf, filename: 'empty.txt' } )
        expect( status ).toBe( false )
        expect( messages[ 0 ].code ).toBe( 'GTFS-006' )
    } )


    test( 'handles trailing newline', () => {
        const buf = toBuf( 'a,b\n1,2\n' )
        const { rows } = CsvParser.parse( { buffer: buf, filename: 'x.txt' } )
        expect( rows.length ).toBe( 1 )
    } )


    test( 'fills missing columns with empty string', () => {
        const buf = toBuf( 'a,b,c\n1,2' )
        const { rows } = CsvParser.parse( { buffer: buf, filename: 'x.txt' } )
        expect( rows[ 0 ].c ).toBe( '' )
    } )
} )


describe( 'CsvParser.streamRows', () => {
    const TEXTS = [
        'agency_id,agency_name\nDB,Deutsche Bahn\nSWU,SWU Ulm',
        '\uFEFFstop_id,stop_name\r\n1,"Foo, Bar"\r\n\r\n2,"He said ""hi"""\r\n',
        'trip_id,route_id\rT1,R1\rT2,R2\r',
        'a,b,c\n1,2\n\n\n3,4,5,6\n'
    ]


    test( 'reads the same headers and rows as parse()', async () => {
        const folder = mkdtempSync( join( tmpdir(), 'gtfs-csv-' ) )
        const results = await Promise.all( TEXTS.map( async ( text, index ) => {
            const filePath = join( folder, `f${index}.txt` )
            writeFileSync( filePath, text )
            const rows = []
            const streamed = await CsvParser.streamRows( { filePath, filename: `f${index}.txt`, onRow: ( { row, rowIndex } ) => rows.push( { row, rowIndex } ) } )
            const parsed = CsvParser.parse( { buffer: Buffer.from( text, 'utf-8' ), filename: `f${index}.txt` } )
            return { streamed, rows, parsed }
        } ) )
        rmSync( folder, { recursive: true, force: true } )

        results.forEach( ( { streamed, rows, parsed } ) => {
            expect( streamed.status ).toBe( true )
            expect( streamed.headers ).toEqual( parsed.headers )
            expect( rows.map( ( { row } ) => row ) ).toEqual( parsed.rows )
            expect( rows.map( ( { rowIndex } ) => rowIndex ) ).toEqual( parsed.rows.map( ( row, index ) => index ) )
            expect( streamed.rowCount ).toBe( parsed.rows.length )
        } )
    } )


    test( 'an empty file reports GTFS-006', async () => {
        const folder = mkdtempSync( join( tmpdir(), 'gtfs-csv-' ) )
        const filePath = join( folder, 'empty.txt' )
        writeFileSync( filePath, '' )
        const result = await CsvParser.streamRows( { filePath, filename: 'empty.txt', onRow: () => {} } )
        rmSync( folder, { recursive: true, force: true } )

        expect( result.status ).toBe( false )
        expect( result.messages[ 0 ].code ).toBe( 'GTFS-006' )
    } )


    test( 'an error thrown by onRow rejects the promise', async () => {
        const folder = mkdtempSync( join( tmpdir(), 'gtfs-csv-' ) )
        const filePath = join( folder, 'x.txt' )
        writeFileSync( filePath, 'a\n1\n2\n' )
        const run = CsvParser.streamRows( { filePath, filename: 'x.txt', onRow: () => { throw new Error( 'stop here' ) } } )

        await expect( run ).rejects.toThrow( 'stop here' )
        rmSync( folder, { recursive: true, force: true } )
    } )


    test( 'readHeader returns only the header', async () => {
        const folder = mkdtempSync( join( tmpdir(), 'gtfs-csv-' ) )
        const filePath = join( folder, 'x.txt' )
        writeFileSync( filePath, '\uFEFFtrip_id,stop_id\nT1,S1\nT2,S2\n' )
        const result = await CsvParser.readHeader( { filePath, filename: 'x.txt' } )
        rmSync( folder, { recursive: true, force: true } )

        expect( result.headers ).toEqual( [ 'trip_id', 'stop_id' ] )
        expect( result.rowCount ).toBe( 0 )
    } )
} )
