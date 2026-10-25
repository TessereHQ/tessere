# Components

Each folder here is a separately published package named `@tessere/<folder>`.

## Naming

Components that implement a kind of integration are named `<kind>-<type>`. The kind comes first, so related components sort together.

| Kind      | Pattern            | Examples                            |
| --------- | ------------------ | ----------------------------------- |
| Connector | `connector-<type>` | `connector-http`, `connector-kafka` |
| Listener  | `listener-<type>`  | `listener-http`, `listener-kafka`   |

Other components use a single descriptive name, such as `workflow`. `core` holds the interfaces and types shared by all components.
