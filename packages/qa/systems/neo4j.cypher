// What Neo4j.test.ts starts from (NFR-024): the constraints, which the
// connector refuses to make. cypher-shell runs it when compose.yaml starts
// Neo4j, as often as it takes to come to the end, so each statement can run
// again.

// The courses of the script.
CREATE CONSTRAINT course_id IF NOT EXISTS FOR (c:Course) REQUIRE c.id IS UNIQUE;

// The nodes of the test of constraints.
CREATE CONSTRAINT member_email IF NOT EXISTS FOR (m:Member) REQUIRE m.email IS UNIQUE;
