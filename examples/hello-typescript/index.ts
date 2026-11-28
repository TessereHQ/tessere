// The hello-workflow example, wired up in TypeScript instead of the DSL. It is
// the same service: an HTTP route whose handler runs a workflow and turns
// request input into a response.
//
// Each block of examples/hello-workflow/index.tess is an instance here, of the
// class that implements it, created with `new`, as the runtime creates it from
// a script ("Following one request through the code" in docs/internals.md).
// The arguments come in the order of `construct.args` in the component's
// manifest.yaml: first what the component can't do without, then one object
// with what it may leave out. There is no script, so there is no DSL either:
// each expression, `{{ ... }}`, is a TypeScript function, which `resolver`
// turns into what the component evaluates.
//
// Run it from the repository root, after `npm run build`:
//   node examples/hello-typescript/index.ts
//
// Then call it:
//   curl -X POST localhost:8080/hello -H 'content-type: application/json' -d '{"name":"Ada"}'
//
// Or use the RESTClient script in this directory.

import { Config } from '@tessere/config';
import { resolver } from '@tessere/core';
import { Service } from '@tessere/framework';
import { Handler, HttpListener, HttpResponder, Route, WorkflowCall } from '@tessere/listener-http';
import type { HttpRequest } from '@tessere/listener-http';
import { Project } from '@tessere/project';
import { DataStep, Workflow } from '@tessere/workflow';

// The service: what a distribution gives the components of a script. It
// holds the service's executions, as `service.context`, and its logger, which
// writes to stdout, as `tessere run` does, with LOG_LEVEL and LOG_FORMAT. It
// reads the manifests of the component packages it is given, and gives each
// component the emitter of the events its type declares.
const service = await Service.create({ components: ['@tessere/workflow', '@tessere/listener-http'] });

// Config: the project's global config, which every resolver reads as
// `config`. The port comes from PORT, as %env(PORT, "8080")% has it.
const config = new Config({ port: Number(process.env.PORT ?? '8080'), greeting: 'Hello' });

// Workflow(greet): its Params and its Result, as schemas, and one step,
// DataStep(message). A resolver's function gets the names in scope, here
// `config` and `params`, whose values are `unknown` to TypeScript, so it
// asserts the types it reads. The workflow checks its params against Params
// before the step runs, so `params.name` is a string. It gives no resolver of
// its own, so its result is the value of its last step, which must match the
// Result.
const workflowId = 'greet';

const workflow = new Workflow(workflowId, service.context, service.events('Workflow', workflowId), {
  params: { schema: { type: 'object', properties: [{ name: 'name', schema: { type: 'string' }, required: true }] } },
  result: { schema: { type: 'object', properties: [{ name: 'message', schema: { type: 'string' }, required: true }] } },
  steps: [
    new DataStep(
      'message',
      resolver((scope) => {
        const { config, params } = scope as { config: { greeting: string }; params: { name: string } };
        return { message: `${config.greeting}, ${params.name}!` };
      }),
    ),
  ],
});

// HttpListener(api), with Route(hello) and its handler. The handler calls
// greet, by its id, with the name from the request's body. Its responder,
// Responder(greeting), reads the workflow's result as `workflow`, and answers
// with its message.
const handler = new Handler({
  workflow: new WorkflowCall(workflow.getId(), {
    params: resolver((scope) => {
      const { request } = scope as { request: HttpRequest };
      return { name: (request.body as { name?: unknown } | undefined)?.name };
    }),
  }),
  responders: [
    new HttpResponder({
      id: 'greeting',
      body: resolver((scope) => {
        const { workflow } = scope as { workflow: { message: string } };
        return { message: workflow.message };
      }),
    }),
  ],
});

const listener = new HttpListener(
  'api',
  { port: Number(config.getValues().port) },
  service.logger,
  service.events('HttpListener', 'api'),
  service.context,
);
listener.setRoutes([new Route('hello', 'POST', '/hello', [handler])]);

// Project, the root: its title, its config, and the workflows and listeners it
// holds. The listeners find the workflows they call in it.
const project = new Project({ title: 'Hello Workflow' }, config);
project.setWorkflows([workflow]);
project.setListeners([listener]);

// Start the listeners, and stop them again on Ctrl+C or SIGTERM, letting
// requests in flight finish.
await service.run(project);
