import yauzl from 'yauzl'
import { createWriteStream } from 'node:fs'
import { join } from 'node:path'


const SAFE_FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/


export class ZipExtractor {
    // Entries larger than streamAboveBytes are written to largeFilesFolder instead of memory and
    // returned in largeFiles (name -> path). Without largeFilesFolder every entry stays in memory.
    static extractZipToBuffer( { zipPath, largeFilesFolder = null, streamAboveBytes = null } ) {
        return new Promise( ( resolve, reject ) => {
            yauzl.open( zipPath, { lazyEntries: true }, ( err, zipfile ) => {
                if( err ) {
                    reject( err )
                    return
                }
                ZipExtractor.#readEntries( { zipfile, resolve, reject, largeFilesFolder, streamAboveBytes } )
            } )
        } )
    }


    static extractZipBufferToFiles( { buffer, largeFilesFolder = null, streamAboveBytes = null } ) {
        return new Promise( ( resolve, reject ) => {
            yauzl.fromBuffer( buffer, { lazyEntries: true }, ( err, zipfile ) => {
                if( err ) {
                    reject( err )
                    return
                }
                ZipExtractor.#readEntries( { zipfile, resolve, reject, largeFilesFolder, streamAboveBytes } )
            } )
        } )
    }


    static detectEncoding( { buffer } ) {
        const len = Math.min( buffer.length, 4096 )
        let isUtf8 = true
        let i = 0
        while( i < len ) {
            const byte = buffer[ i ]
            if( byte === 0xEF && i + 2 < len && buffer[ i + 1 ] === 0xBB && buffer[ i + 2 ] === 0xBF ) {
                return { encoding: 'utf-8', hasBom: true }
            }
            if( byte > 0x7F ) {
                if( byte >= 0xC2 && byte <= 0xDF && i + 1 < len && buffer[ i + 1 ] >= 0x80 && buffer[ i + 1 ] <= 0xBF ) {
                    i += 2
                    continue
                }
                if( byte >= 0xE0 && byte <= 0xEF && i + 2 < len ) {
                    i += 3
                    continue
                }
                isUtf8 = false
                break
            }
            i += 1
        }
        if( isUtf8 ) {
            return { encoding: 'utf-8', hasBom: false }
        }
        return { encoding: 'non-utf-8', hasBom: false }
    }


    static #readEntries( { zipfile, resolve, reject, largeFilesFolder, streamAboveBytes } ) {
        const files = new Map()
        const largeFiles = new Map()
        zipfile.readEntry()
        zipfile.on( 'entry', ( entry ) => {
            if( /\/$/.test( entry.fileName ) ) {
                zipfile.readEntry()
                return
            }
            const toDisk = largeFilesFolder !== null && entry.uncompressedSize > streamAboveBytes
            const entryName = entry.fileName.split( '/' ).pop()
            if( toDisk && !SAFE_FILE_NAME.test( entryName ) ) {
                zipfile.close()
                reject( new Error( `Unsafe file name in archive: ${entryName}` ) )
                return
            }
            zipfile.openReadStream( entry, ( err, readStream ) => {
                if( err ) {
                    reject( err )
                    return
                }
                if( toDisk ) {
                    const filePath = join( largeFilesFolder, entryName )
                    const output = createWriteStream( filePath, { flags: 'wx' } )
                    output.on( 'finish', () => {
                        largeFiles.set( entryName, filePath )
                        zipfile.readEntry()
                    } )
                    output.on( 'error', reject )
                    readStream.on( 'error', reject )
                    readStream.pipe( output )
                    return
                }
                const chunks = []
                readStream.on( 'data', ( chunk ) => {
                    chunks.push( chunk )
                } )
                readStream.on( 'end', () => {
                    const filename = entry.fileName.split( '/' ).pop()
                    files.set( filename, Buffer.concat( chunks ) )
                    zipfile.readEntry()
                } )
                readStream.on( 'error', reject )
            } )
        } )
        zipfile.on( 'end', () => {
            resolve( { files, largeFiles } )
        } )
        zipfile.on( 'error', reject )
    }
}
