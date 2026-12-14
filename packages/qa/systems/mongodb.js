// What Mongodb.test.ts starts from (NFR-024): its collections, its unique
// index, a document of each type and its users. mongosh runs it, as root,
// when compose.yaml starts MongoDB.

/* global db, BinData, ISODate, NumberDecimal, NumberInt, NumberLong, ObjectId, Timestamp, UUID */

const systems = db.getSiblingDB('systems');

// The hives of the test's script.
systems.createCollection('hives');
systems.getCollection('hives').createIndex({ name: 1 }, { unique: true });

// The documents of the other tests, each with codes of its own.
systems.createCollection('things');
systems.getCollection('things').createIndex({ code: 1 }, { unique: true });
systems.createCollection('strict', { validator: { $jsonSchema: { required: ['name'] } } });

// A value of each type, some of which the connector reads and can't write.
systems.getCollection('types').insertMany([
  {
    _id: 'all',
    objectId: ObjectId('6b203ab69b213aef561f71be'),
    date: ISODate('2027-01-01T10:00:00.120Z'),
    int: NumberInt(7),
    long: NumberLong('9007199254740991'),
    double: 2.5,
    decimal: NumberDecimal('12.50'),
    uuid: UUID('0f8fad5b-d9cb-469f-a165-70867728950e'),
    bytes: BinData(0, 'AQID'),
    regex: /^a/i,
    timestamp: new Timestamp({ t: 1, i: 2 }),
    none: null,
    list: [ObjectId('6b203ab69b213aef561f71be'), { day: ISODate('2027-01-01T00:00:00Z') }],
  },
  { _id: 'beyond', long: NumberLong('9007199254740993'), decimal: NumberDecimal('0.1234567890123456789') },
]);

// They are users of this database, not of admin, so a connector signs in
// with it in its uri. tester is the last thing made, since compose.yaml
// takes MongoDB for ready once tester can sign in.
systems.createUser({ user: 'reader', pwd: 'systems-test', roles: [{ role: 'read', db: 'systems' }] });
systems.createUser({ user: 'tester', pwd: 'systems-test', roles: [{ role: 'readWrite', db: 'systems' }] });
