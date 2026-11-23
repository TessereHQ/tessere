// The database of examples/hello-mongodb, which compose.yaml has mongosh run
// once, as the administrator, when it creates the database. The service
// creates no collection: the connector works with collections that exist,
// and checks, when the service starts, that those of its queries do.

// What mongosh gives a script it runs.
/* global db, ObjectId, NumberDecimal */

const shop = db.getSiblingDB('shop');

// A customer has a number as its _id, and an email no other customer has.
shop.createCollection('customers', {
  validator: {
    $jsonSchema: {
      bsonType: 'object',
      required: ['_id', 'name', 'email'],
      properties: {
        _id: { bsonType: 'int' },
        name: { bsonType: 'string' },
        email: { bsonType: 'string' },
      },
    },
  },
});
shop.customers.createIndex({ email: 1 }, { unique: true, name: 'customers_email' });

// An order has an ObjectId, which holds the time it was made, so the order
// needs no field for it; the number of its customer; a status; and a total
// as a decimal, so that 12.50 stays 12.50. A document that breaks these rules
// fails with MONGODB_CONSTRAINT.
shop.createCollection('orders', {
  validator: {
    $jsonSchema: {
      bsonType: 'object',
      required: ['customer', 'status', 'total'],
      properties: {
        customer: { bsonType: 'int' },
        status: { enum: ['open', 'paid', 'cancelled'] },
        total: { bsonType: 'decimal', minimum: 0 },
      },
    },
  },
});
shop.orders.createIndex({ status: 1, _id: -1 }, { name: 'orders_by_status' });

// The user the service signs in as, with only what its workflows need: it
// reads customers, and reads, adds and updates orders. It can't delete a
// document or drop a collection, so an operation that tries fails with
// MONGODB_PERMISSION. It needs no right to list collections: the connector
// asks only for those the user may use.
shop.createRole({
  role: 'shopService',
  privileges: [
    { resource: { db: 'shop', collection: 'customers' }, actions: ['find'] },
    { resource: { db: 'shop', collection: 'orders' }, actions: ['find', 'insert', 'update'] },
  ],
  roles: [],
});
shop.createUser({ user: 'shop_service', pwd: 'hello', roles: ['shopService'] });

// The owner of the database, for the connector's own tests, which create and
// drop collections of their own.
shop.createUser({ user: 'shop', pwd: 'hello', roles: ['dbOwner'] });

// Documents to read and change. Each order's id holds when it was made, in
// November 2026. Orders ...01 to ...03 are the ones index.http and the
// script's comment use: ...01 is open, so it can be cancelled once.
shop.customers.insertMany([
  { _id: 1, name: 'Ann Jansen', email: 'ann@example.com' },
  { _id: 2, name: 'Bob de Vries', email: 'bob@example.com' },
  { _id: 3, name: 'Chloé Martin', email: 'chloe@example.com' },
  { _id: 4, name: 'Dmitri Ivanov', email: 'dmitri@example.com' },
  { _id: 5, name: 'Eva Müller', email: 'eva@example.com' },
  { _id: 6, name: 'Farid Haddad', email: 'farid@example.com' },
]);

shop.orders.insertMany([
  { _id: ObjectId('6b02bd200000000000000001'), customer: 1, status: 'open', total: NumberDecimal('12.50') },
  { _id: ObjectId('6b0013180000000000000002'), customer: 1, status: 'paid', total: NumberDecimal('30.00') },
  { _id: ObjectId('6b0153040000000000000003'), customer: 2, status: 'open', total: NumberDecimal('7.25') },
  { _id: ObjectId('6af88ee00000000000000004'), customer: 2, status: 'cancelled', total: NumberDecimal('54.90') },
  { _id: ObjectId('6af459ec0000000000000005'), customer: 3, status: 'paid', total: NumberDecimal('129.00') },
  { _id: ObjectId('6afc9ad00000000000000006'), customer: 3, status: 'paid', total: NumberDecimal('18.40') },
  { _id: ObjectId('6b02d2380000000000000007'), customer: 3, status: 'open', total: NumberDecimal('64.75') },
  { _id: ObjectId('6ae85b9c0000000000000008'), customer: 4, status: 'paid', total: NumberDecimal('9.99') },
  { _id: ObjectId('6b0287380000000000000009'), customer: 4, status: 'open', total: NumberDecimal('245.00') },
  { _id: ObjectId('6af08060000000000000000a'), customer: 5, status: 'cancelled', total: NumberDecimal('15.00') },
  { _id: ObjectId('6b004a2c000000000000000b'), customer: 5, status: 'paid', total: NumberDecimal('72.30') },
  { _id: ObjectId('6b02d6e8000000000000000c'), customer: 6, status: 'open', total: NumberDecimal('3.50') },
]);
