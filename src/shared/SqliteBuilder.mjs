import Database from 'better-sqlite3'
import { existsSync, linkSync, unlinkSync } from 'node:fs'


export class SqliteBuilder {
    static createDatabase( { dbPath, schema } ) {
        if( existsSync( dbPath ) ) {
            throw new Error( `GTFS-302: build file already exists, nothing was removed: ${dbPath}. Move it away (it may be left from an aborted build), then build again` )
        }
        const db = new Database( dbPath )
        db.pragma( 'journal_mode = WAL' )
        db.pragma( 'synchronous = NORMAL' )
        Object.entries( schema ).forEach( ( [ tableName, columns ] ) => {
            const columnDefs = columns
                .map( ( col ) => `${SqliteBuilder.#quote( { name: col.name } )} ${col.type}` )
                .join( ', ' )
            db.exec( `CREATE TABLE ${SqliteBuilder.#quote( { name: tableName } )} ( ${columnDefs} )` )
        } )
        return { db }
    }


    static openDatabase( { dbPath } ) {
        const db = new Database( dbPath, { readonly: true, fileMustExist: true } )
        return { db }
    }


    static insertRows( { db, tableName, rows } ) {
        if( rows.length === 0 ) {
            return { inserted: 0 }
        }
        const columns = Object.keys( rows[ 0 ] )
        const placeholders = columns.map( () => '?' ).join( ', ' )
        const columnList = columns.map( ( c ) => SqliteBuilder.#quote( { name: c } ) ).join( ', ' )
        const stmt = db.prepare( `INSERT INTO ${SqliteBuilder.#quote( { name: tableName } )} ( ${columnList} ) VALUES ( ${placeholders} )` )
        const insertMany = db.transaction( ( items ) => {
            items.forEach( ( item ) => {
                const values = columns.map( ( col ) => SqliteBuilder.#coerceValue( { value: item[ col ] } ) )
                stmt.run( values )
            } )
        } )
        insertMany( rows )
        return { inserted: rows.length }
    }


    static createFts5Index( { db, tableName, columns } ) {
        const ftsTable = `${tableName}_fts`
        const columnList = columns.map( ( c ) => SqliteBuilder.#quote( { name: c } ) ).join( ', ' )
        db.exec( `CREATE VIRTUAL TABLE ${SqliteBuilder.#quote( { name: ftsTable } )} USING fts5 ( ${columnList}, content=${SqliteBuilder.#quote( { name: tableName } )} )` )
        db.exec( `INSERT INTO ${SqliteBuilder.#quote( { name: ftsTable } )} ( rowid, ${columnList} ) SELECT rowid, ${columnList} FROM ${SqliteBuilder.#quote( { name: tableName } )}` )
        return { ftsTable }
    }


    static createIndex( { db, tableName, columns } ) {
        const indexName = `idx_${tableName}_${columns.join( '_' )}`
        const columnList = columns.map( ( c ) => SqliteBuilder.#quote( { name: c } ) ).join( ', ' )
        db.exec( `CREATE INDEX ${SqliteBuilder.#quote( { name: indexName } )} ON ${SqliteBuilder.#quote( { name: tableName } )} ( ${columnList} )` )
        return { indexName }
    }


    static atomicSwap( { dbPathNew, dbPathFinal } ) {
        if( !existsSync( dbPathNew ) ) {
            throw new Error( `Source DB does not exist: ${dbPathNew}` )
        }
        if( existsSync( dbPathFinal ) ) {
            throw new Error( `GTFS-301: database already exists and is kept: ${dbPathFinal}. The new build stays at ${dbPathNew}; move the old database away, then place the new one` )
        }
        linkSync( dbPathNew, dbPathFinal )
        unlinkSync( dbPathNew )
        return { dbPath: dbPathFinal }
    }


    static close( { db } ) {
        db.close()
    }


    // The build runs in WAL mode. A file left in WAL mode can be opened read-only only where its
    // -shm file exists or can be created; DELETE mode leaves one self-contained file.
    static closeForReading( { db } ) {
        db.pragma( 'journal_mode = DELETE' )
        db.close()
    }


    // Table and column names come from the feed's header lines, which are untrusted input.
    // Doubling the quote character keeps every name inside its identifier.
    static #quote( { name } ) {
        return `"${String( name ).replace( /"/g, '""' )}"`
    }


    static #coerceValue( { value } ) {
        if( value === undefined || value === null ) {
            return null
        }
        if( value === '' ) {
            return null
        }
        return value
    }
}
