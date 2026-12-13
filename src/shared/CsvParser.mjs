import { createReadStream } from 'node:fs'
import { createInterface } from 'node:readline'


export class CsvParser {
    // Reads a CSV file line by line instead of holding it as one string. Same line and field
    // rules as parse(): lines end at \n, \r\n or \r; the first line is the header; empty lines
    // are skipped. Calls onRow( { row, rowIndex } ) for every data row and resolves with
    // { headers, rowCount, status, messages }.
    static streamRows( { filePath, filename, onRow } ) {
        return CsvParser.#readLines( { filePath, filename, onRow, headerOnly: false } )
    }


    static readHeader( { filePath, filename } ) {
        return CsvParser.#readLines( { filePath, filename, onRow: null, headerOnly: true } )
    }


    static parse( { buffer, filename } ) {
        const messages = []
        const text = CsvParser.#decodeBuffer( { buffer, filename, messages } )
        if( text === null ) {
            return { headers: [], rows: [], status: false, messages }
        }
        const cleanText = CsvParser.#stripBom( { text } )
        const lines = CsvParser.#splitLines( { text: cleanText } )
        if( lines.length === 0 ) {
            messages.push( { code: 'GTFS-006', file: filename, message: 'File is empty' } )
            return { headers: [], rows: [], status: false, messages }
        }
        const headerLine = lines.shift()
        const headers = CsvParser.#parseRow( { line: headerLine } )
        if( headers.length === 0 ) {
            messages.push( { code: 'GTFS-005', file: filename, message: 'No header row' } )
            return { headers: [], rows: [], status: false, messages }
        }
        const rows = lines
            .filter( ( line ) => line.length > 0 )
            .map( ( line ) => CsvParser.#parseRow( { line } ) )
            .map( ( values ) => CsvParser.#rowToObject( { headers, values } ) )
        return { headers, rows, status: true, messages }
    }


    static #readLines( { filePath, filename, onRow, headerOnly } ) {
        return new Promise( ( resolve, reject ) => {
            const state = { headers: null, rowCount: 0, failed: false }
            const input = createReadStream( filePath, { encoding: 'utf-8' } )
            const lines = createInterface( { input, crlfDelay: Infinity } )
            const fail = ( error ) => {
                if( state.failed ) {
                    return
                }
                state.failed = true
                lines.close()
                input.destroy()
                reject( error )
            }

            lines.on( 'line', ( line ) => {
                if( state.failed ) {
                    return
                }
                if( state.headers === null ) {
                    state.headers = CsvParser.#parseRow( { line: CsvParser.#stripBom( { text: line } ) } )
                    if( headerOnly ) {
                        lines.close()
                        input.destroy()
                    }
                    return
                }
                if( headerOnly || line.length === 0 ) {
                    return
                }
                try {
                    const values = CsvParser.#parseRow( { line } )
                    onRow( { row: CsvParser.#rowToObject( { headers: state.headers, values } ), rowIndex: state.rowCount } )
                    state.rowCount += 1
                } catch( error ) {
                    fail( error )
                }
            } )
            input.on( 'error', fail )
            lines.on( 'close', () => {
                if( state.failed ) {
                    return
                }
                if( state.headers === null ) {
                    resolve( { headers: [], rowCount: 0, status: false, messages: [ { code: 'GTFS-006', file: filename, message: 'File is empty' } ] } )
                    return
                }
                resolve( { headers: state.headers, rowCount: state.rowCount, status: true, messages: [] } )
            } )
        } )
    }


    static #decodeBuffer( { buffer, filename, messages } ) {
        try {
            return buffer.toString( 'utf-8' )
        } catch ( err ) {
            messages.push( { code: 'GTFS-006', file: filename, message: `Cannot decode: ${err.message}` } )
            return null
        }
    }


    static #stripBom( { text } ) {
        if( text.length > 0 && text.charCodeAt( 0 ) === 0xFEFF ) {
            return text.substring( 1 )
        }
        return text
    }


    static #splitLines( { text } ) {
        const normalized = text.replace( /\r\n/g, '\n' ).replace( /\r/g, '\n' )
        const lines = normalized.split( '\n' )
        if( lines.length > 0 && lines[ lines.length - 1 ] === '' ) {
            lines.pop()
        }
        return lines
    }


    static #parseRow( { line } ) {
        const result = []
        let current = ''
        let inQuotes = false
        let i = 0
        while( i < line.length ) {
            const ch = line[ i ]
            if( inQuotes ) {
                if( ch === '"' ) {
                    if( i + 1 < line.length && line[ i + 1 ] === '"' ) {
                        current += '"'
                        i += 2
                        continue
                    }
                    inQuotes = false
                    i += 1
                    continue
                }
                current += ch
                i += 1
                continue
            }
            if( ch === '"' ) {
                inQuotes = true
                i += 1
                continue
            }
            if( ch === ',' ) {
                result.push( current )
                current = ''
                i += 1
                continue
            }
            current += ch
            i += 1
        }
        result.push( current )
        return result.map( ( v ) => v.trim() )
    }


    static #rowToObject( { headers, values } ) {
        const obj = {}
        headers.forEach( ( header, idx ) => {
            obj[ header ] = idx < values.length ? values[ idx ] : ''
        } )
        return obj
    }
}
