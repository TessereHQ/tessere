#!/bin/sh
# What Kafka.test.ts starts from (NFR-024): its user's password for SCRAM, and
# a topic that the user may see, but neither read nor write to. The other
# topics, the tests make.
# compose.yaml runs it when Kafka starts, as often as it takes to come to the
# end, so each command can run again.
set -e
cd /opt/kafka/bin
kafka='--bootstrap-server localhost:29092'

# One for each request, as Kafka refuses two.
for mechanism in SCRAM-SHA-256 SCRAM-SHA-512; do
  ./kafka-configs.sh $kafka --alter --entity-type users --entity-name tester \
    --add-config "$mechanism=[password=systems-test]"
done
./kafka-topics.sh $kafka --create --if-not-exists --topic forbidden
./kafka-acls.sh $kafka --add --allow-principal User:tester --operation Describe --topic forbidden
