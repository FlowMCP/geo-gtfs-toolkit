import { describe, test, expect } from '@jest/globals'
import { ScheduleForeignKeyChecker } from '../../src/converters/schedule/ScheduleForeignKeyChecker.mjs'
import { Validation } from '../../src/shared/Validation.mjs'


const makeParsed = ( headers, rows ) => ( { headers, rows, status: true, messages: [] } )


describe( 'ScheduleForeignKeyChecker', () => {
    test( 'detects broken FK from trips.route_id to routes.route_id', () => {
        const parsedFiles = new Map( [
            [ 'routes.txt', makeParsed( [ 'route_id' ], [
                { route_id: 'R-1' },
                { route_id: 'R-2' }
            ] ) ],
            [ 'trips.txt', makeParsed( [ 'trip_id', 'route_id', 'service_id' ], [
                { trip_id: 'T-1', route_id: 'R-1', service_id: 'S-1' },
                { trip_id: 'T-2', route_id: 'R-42', service_id: 'S-1' }
            ] ) ]
        ] )
        const v = ScheduleForeignKeyChecker.check( { parsedFiles } )
        const report = v.report()
        const fkErrors = report.errors.filter( ( e ) => e.code === 'GTFS-003' )
        expect( fkErrors.length ).toBeGreaterThan( 0 )
        const tripsErrors = fkErrors.filter( ( e ) => e.file === 'trips.txt' )
        expect( tripsErrors.some( ( e ) => e.message.includes( 'R-42' ) ) ).toBe( true )
    } )


    test( 'passes when all FKs resolve', () => {
        const parsedFiles = new Map( [
            [ 'routes.txt', makeParsed( [ 'route_id' ], [ { route_id: 'R-1' } ] ) ],
            [ 'trips.txt',  makeParsed( [ 'trip_id', 'route_id', 'service_id' ], [
                { trip_id: 'T-1', route_id: 'R-1', service_id: 'S-1' }
            ] ) ]
        ] )
        const v = ScheduleForeignKeyChecker.check( { parsedFiles } )
        const report = v.report()
        const fkErrors = report.errors.filter( ( e ) => e.code === 'GTFS-003' && e.file === 'trips.txt' )
        expect( fkErrors.length ).toBe( 0 )
    } )


    test( 'ignores empty FK values', () => {
        const parsedFiles = new Map( [
            [ 'routes.txt', makeParsed( [ 'route_id' ], [ { route_id: 'R-1' } ] ) ],
            [ 'trips.txt',  makeParsed( [ 'trip_id', 'route_id', 'service_id' ], [
                { trip_id: 'T-1', route_id: '', service_id: 'S-1' }
            ] ) ]
        ] )
        const v = ScheduleForeignKeyChecker.check( { parsedFiles } )
        const report = v.report()
        const onTrips = report.errors.filter( ( e ) => e.file === 'trips.txt' && e.message.includes( 'route_id' ) )
        expect( onTrips.length ).toBe( 0 )
    } )


    test( 'returns empty report for empty input', () => {
        const v = ScheduleForeignKeyChecker.check( { parsedFiles: new Map() } )
        const report = v.report()
        expect( report.status ).toBe( true )
        expect( report.errors.length ).toBe( 0 )
    } )


    test( 'error message includes row index for debugging', () => {
        const parsedFiles = new Map( [
            [ 'routes.txt', makeParsed( [ 'route_id' ], [ { route_id: 'R-1' } ] ) ],
            [ 'trips.txt',  makeParsed( [ 'trip_id', 'route_id', 'service_id' ], [
                { trip_id: 'T-1', route_id: 'R-1', service_id: 'S-1' },
                { trip_id: 'T-2', route_id: 'R-1', service_id: 'S-1' },
                { trip_id: 'T-3', route_id: 'BROKEN', service_id: 'S-1' }
            ] ) ]
        ] )
        const v = ScheduleForeignKeyChecker.check( { parsedFiles } )
        const report = v.report()
        const fkErrors = report.errors.filter( ( e ) => e.message.includes( 'BROKEN' ) )
        expect( fkErrors.length ).toBe( 1 )
        expect( fkErrors[ 0 ].message ).toContain( 'row 4' )
    } )
} )


describe( 'ScheduleForeignKeyChecker — alternative targets of the reference', () => {
    const calendar = makeParsed( [ 'service_id' ], [ { service_id: 'WEEK' } ] )
    const calendarDates = makeParsed( [ 'service_id', 'date', 'exception_type' ], [
        { service_id: 'WEEK', date: '20261224', exception_type: '2' },
        { service_id: 'XMAS', date: '20261225', exception_type: '1' }
    ] )
    const routes = makeParsed( [ 'route_id' ], [ { route_id: 'R-1' } ] )


    test( 'calendar_dates.service_id may introduce a new ID ("or ID")', () => {
        const parsedFiles = new Map( [ [ 'calendar.txt', calendar ], [ 'calendar_dates.txt', calendarDates ] ] )
        const errors = ScheduleForeignKeyChecker.check( { parsedFiles } ).report().errors

        expect( errors.filter( ( e ) => e.file === 'calendar_dates.txt' ) ).toEqual( [] )
    } )


    test( 'trips.service_id resolves through calendar or calendar_dates', () => {
        const trips = makeParsed( [ 'trip_id', 'route_id', 'service_id' ], [
            { trip_id: 'T-1', route_id: 'R-1', service_id: 'WEEK' },
            { trip_id: 'T-2', route_id: 'R-1', service_id: 'XMAS' },
            { trip_id: 'T-3', route_id: 'R-1', service_id: 'NONE' }
        ] )
        const parsedFiles = new Map( [ [ 'calendar.txt', calendar ], [ 'calendar_dates.txt', calendarDates ], [ 'routes.txt', routes ], [ 'trips.txt', trips ] ] )
        const errors = ScheduleForeignKeyChecker.check( { parsedFiles } ).report().errors

        expect( errors.map( ( e ) => e.message ) ).toEqual( [
            'service_id "NONE" (row 4) not in calendar.txt.service_id or calendar_dates.txt.service_id'
        ] )
    } )


    test( 'only the targets the feed has are checked', () => {
        const trips = makeParsed( [ 'trip_id', 'route_id', 'service_id' ], [ { trip_id: 'T-1', route_id: 'R-1', service_id: 'XMAS' } ] )
        const parsedFiles = new Map( [ [ 'calendar_dates.txt', calendarDates ], [ 'routes.txt', routes ], [ 'trips.txt', trips ] ] )
        const errors = ScheduleForeignKeyChecker.check( { parsedFiles } ).report().errors

        expect( errors ).toEqual( [] )
    } )


    test( 'checkFiles gives the same findings as check', async () => {
        const trips = makeParsed( [ 'trip_id', 'route_id', 'service_id' ], [
            { trip_id: 'T-1', route_id: 'R-1', service_id: 'XMAS' },
            { trip_id: 'T-2', route_id: 'R-9', service_id: 'NONE' }
        ] )
        const parsedFiles = new Map( [ [ 'calendar.txt', calendar ], [ 'calendar_dates.txt', calendarDates ], [ 'routes.txt', routes ], [ 'trips.txt', trips ] ] )
        const fromCheck = ScheduleForeignKeyChecker.check( { parsedFiles } ).report()
        const { validation, rowCounts } = await ScheduleForeignKeyChecker.checkFiles( { parsedFiles, validation: Validation.create() } )

        expect( validation.report() ).toEqual( fromCheck )
        expect( rowCounts ).toEqual( { 'calendar.txt': 1, 'calendar_dates.txt': 2, 'routes.txt': 1, 'trips.txt': 2 } )
    } )
} )
