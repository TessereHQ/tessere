# @tessere/runtime

The Tessere runtime. Install it, write a Tessere script, and run it with the `tessere` command. It comes with the standard components: the workflow engine, the HTTP listener and the HTTP connector.

Part of [Tessere](https://github.com/TessereHQ/tessere), a runtime for microservices.

## Installation

```bash
npm install -g @tessere/runtime
```

Requires Node.js 24 or later.

## Usage

Check a script, and see any problems with their file and line:

```bash
tessere validate --script ./index.tess
```

Start the service it describes. It runs until you press Ctrl+C, and then lets requests in progress finish:

```bash
tessere run --script ./index.tess
```

For a first service, try [examples/hello](../../examples/hello/index.tess): it answers `POST /hello` with a greeting.

```bash
tessere run --script examples/hello/index.tess
curl -X POST localhost:8080/hello -H 'content-type: application/json' -d '{"name":"Ada"}'
# {"message":"Hello, Ada!"}
```

### Environment variables

`%env(NAME)%` and `%secret(NAME)%` in a script's `Config` are read from environment variables. The service doesn't start if one isn't set, unless it has a default: `%env(NAME, "default")%`. For local development, put them in a `.env` file in the folder you run `tessere` from; variables that are already set win.

The service logs to stdout: the system log, about the service itself, and the app log, about what your script does, such as each request it answers. In a terminal, it writes lines for reading, in color; in a file, a pipe or a container's log, JSON lines. Set `LOG_FORMAT` to `json` or `pretty` to have one of them wherever the log goes, or `auto` (the default) to choose by where it goes. Set `LOG_LEVEL` to `trace`, `debug`, `info` (the default), `warn`, `error` or `fatal` to choose how much. A script can give its app log its own sinks and level with a `Logger` block; see [`@tessere/logger`](../components/logger).

## License

[GPL-3.0-only](LICENSE)
