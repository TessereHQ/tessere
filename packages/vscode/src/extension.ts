// The extension's entry point, in VS Code's extension host: the language
// client, the choice of distribution, the status bar, the commands and the
// debugger. What can be tested without VS Code is in the modules it uses.
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import * as vscode from 'vscode';
import { LanguageClient, TransportKind } from 'vscode-languageclient/node';
import type { LanguageClientOptions, ServerOptions } from 'vscode-languageclient/node';
import {
  attachTarget,
  configurationToDebug,
  DEBUG_TYPE,
  DEFAULT_DEBUG_HOST,
  freePort,
  isTestFile,
  LaunchPlans,
  launchRun,
  planLaunch,
  scriptConfiguration,
  testsConfiguration,
  versionWarning,
} from './Debug';
import type { Configuration } from './Debug';
import { commandName, describeSource, disk, findCommands, findSource, isInside, serviceImageOf } from './Distribution';
import type { LookupOptions, Source } from './Distribution';
import { Exporter, MissingImage, warningsOf } from './Exporter';
import type { Exported } from './Exporter';
import { launch, LaunchOutput, PUBLISHED_SETTLE, stopAfter } from './Launcher';
import type { Launched } from './Launcher';
import { run } from './Process';
import { DISTRIBUTION_REQUEST, DISTRIBUTIONS_CHANGED } from './Protocol';
import type { DistributionParams, DistributionResult } from './Protocol';

// The version of the DSL that the extension checks scripts with, which the
// build writes in.
const DSL_VERSION = process.env.TESSERE_DSL_VERSION;

/** The distribution that checks the scripts of a directory, as the extension tells the author. */
type Resolved = {
  readonly result: DistributionResult;
  readonly source: Source;
  readonly name: string;
  readonly version: string;
  /** Where the export came from, such as `./tessere` or `built in`. */
  readonly where: string;
  readonly warnings: readonly string[];
};

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Finds the distribution of each directory, and gets its export, once until something changes. */
class Distributions {
  private readonly resolved = new Map<string, Promise<Resolved>>();
  // What the author was told, and the images they chose not to pull, in this session.
  private readonly told = new Set<string>();
  private readonly declined = new Set<string>();

  constructor(
    private readonly exporter: Exporter,
    private readonly output: vscode.LogOutputChannel,
  ) {}

  forget(): void {
    this.resolved.clear();
  }

  forDirectory(directory: string): Promise<Resolved> {
    let resolved = this.resolved.get(directory);
    if (resolved === undefined) {
      resolved = this.resolve(directory);
      this.resolved.set(directory, resolved);
      resolved.catch(() => this.resolved.delete(directory));
    }
    return resolved;
  }

  /** The lookup's options for a directory, with the folder's settings, or other ones. */
  lookupOptions(directory: string, settings?: { path?: string; image?: string }): LookupOptions {
    const folder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(directory));
    const config = vscode.workspace.getConfiguration('tessere', folder?.uri ?? vscode.Uri.file(directory));
    return {
      directory,
      folder: folder?.uri.fsPath,
      path: settings?.path ?? config.get<string>('path'),
      image: settings?.image ?? config.get<string>('image'),
      trusted: vscode.workspace.isTrusted,
      platform: process.platform,
      env: process.env,
      probe: disk,
    };
  }

  private async resolve(directory: string): Promise<Resolved> {
    const options = this.lookupOptions(directory);
    const source = await findSource(options);
    const warnings: string[] = [];
    let exported: Exported;
    let from = source;
    try {
      exported = await this.exportOf(source);
    } catch (error) {
      const reason = `${messageOf(error)}. Scripts are checked against the Standard Distribution built into the extension instead`;
      warnings.push(reason);
      this.tell(reason);
      from = { kind: 'builtin' };
      exported = await this.exporter.exportOf(from);
    }
    warnings.push(...warningsOf(exported.summary, DSL_VERSION, commandName(from)));
    const { name, version } = exported.summary.distribution;
    const where = describeSource(from, options.folder);
    this.output.info(`${directory}: ${name} ${version} (${where})`);
    return {
      result: { file: exported.file, key: exported.key, root: this.rootOf(directory) },
      source: from,
      name,
      version,
      where,
      warnings,
    };
  }

  // The project root that the folder's `tessere.root` sets, which can't be
  // outside it.
  private rootOf(directory: string): string | undefined {
    const folder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(directory));
    const root = vscode.workspace.getConfiguration('tessere', folder?.uri).get<string>('root')?.trim() ?? '';
    if (folder === undefined || root === '') {
      return undefined;
    }
    const path = resolve(folder.uri.fsPath, root);
    if (!isInside(path, folder.uri.fsPath)) {
      this.tell(`tessere.root, ${root}, is outside the folder ${folder.name}, so it is not used`);
      return undefined;
    }
    return path;
  }

  // A source's export, after pulling its image if the author agrees.
  private async exportOf(source: Source): Promise<Exported> {
    try {
      return await this.exporter.exportOf(source);
    } catch (error) {
      if (!(error instanceof MissingImage) || this.declined.has(error.image)) {
        throw error;
      }
      const pull = 'Pull';
      const choice = await vscode.window.showInformationMessage(
        `Tessere checks scripts against the distribution of the image ${error.image}, which isn't on this machine. Pull it?`,
        pull,
        'Not now',
      );
      if (choice !== pull) {
        this.declined.add(error.image);
        throw error;
      }
      await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: `Pulling ${error.image}` },
        () => this.exporter.pull(error.image),
      );
      return this.exporter.exportOf(source);
    }
  }

  // Tells the author something once in a session, and writes it to the output.
  private tell(message: string): void {
    this.output.warn(message);
    if (!this.told.has(message)) {
      this.told.add(message);
      void vscode.window.showWarningMessage(message);
    }
  }
}

let client: LanguageClient | undefined;

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const output = vscode.window.createOutputChannel('Tessere', { log: true });
  let changed = (): void => undefined;
  const exporter = new Exporter({
    storage: context.globalStorageUri.fsPath,
    builtin: context.asAbsolutePath(join('out', 'standard.json')),
    run,
    docker: () => dockerCommand(),
    changed: () => {
      changed();
    },
  });
  const distributions = new Distributions(exporter, output);

  const module = context.asAbsolutePath(join('out', 'server.mjs'));
  const serverOptions: ServerOptions = {
    run: { module, transport: TransportKind.ipc },
    debug: { module, transport: TransportKind.ipc, options: { execArgv: ['--nolazy', '--inspect=6009'] } },
  };
  const clientOptions: LanguageClientOptions = {
    documentSelector: [{ scheme: 'file', language: 'tessere' }],
    synchronize: { fileEvents: vscode.workspace.createFileSystemWatcher('**/*.tess') },
    outputChannel: output,
  };
  client = new LanguageClient('tessere', 'Tessere', serverOptions, clientOptions);
  const languageClient = client;
  languageClient.onRequest(
    DISTRIBUTION_REQUEST,
    async ({ directory }: DistributionParams): Promise<DistributionResult> =>
      (await distributions.forDirectory(directory)).result,
  );

  // The status bar names the distribution that checks the script in the
  // editor, and opens the choice of another.
  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  status.command = 'tessere.selectDistribution';
  const updateStatus = async (): Promise<void> => {
    const document = vscode.window.activeTextEditor?.document;
    if (document?.languageId !== 'tessere' || document.uri.scheme !== 'file') {
      status.hide();
      return;
    }
    try {
      const resolved = await distributions.forDirectory(dirname(document.uri.fsPath));
      status.text = `${resolved.warnings.length > 0 ? '$(warning)' : '$(check)'} ${resolved.name} ${resolved.version}`;
      const tooltip = new vscode.MarkdownString(
        `Scripts here are checked against **${resolved.name} ${resolved.version}**, from ${resolved.where}.`,
      );
      for (const warning of resolved.warnings) {
        tooltip.appendMarkdown(`\n\n$(warning) ${warning}`);
      }
      tooltip.appendMarkdown('\n\nClick to choose another distribution.');
      tooltip.supportThemeIcons = true;
      status.tooltip = tooltip;
    } catch (error) {
      status.text = '$(error) Tessere';
      status.tooltip = messageOf(error);
    }
    status.show();
  };

  // When a distribution may have changed: its settings, the project's
  // command, an installation, a manifest or a service definition, or the
  // workspace's trust. Its exports are made again, and the server checks the
  // open scripts with them.
  const invalidate = (): void => {
    exporter.forget();
    distributions.forget();
    void languageClient.sendNotification(DISTRIBUTIONS_CHANGED);
    void updateStatus();
  };
  changed = () => {
    distributions.forget();
    void languageClient.sendNotification(DISTRIBUTIONS_CHANGED);
    void updateStatus();
  };
  // Files change in bursts, such as when npm installs or several manifests
  // are saved, so their changes are taken together.
  const soon = (action: () => void): (() => void) => {
    let pending: NodeJS.Timeout | undefined;
    return () => {
      clearTimeout(pending);
      pending = setTimeout(action, 300);
    };
  };
  const watch = (patterns: readonly string[], action: () => void): vscode.Disposable[] =>
    patterns.map((pattern) => {
      const watcher = vscode.workspace.createFileSystemWatcher(pattern);
      watcher.onDidChange(action);
      watcher.onDidCreate(action);
      watcher.onDidDelete(action);
      return watcher;
    });
  const watchers = [
    ...watch(
      [
        '**/node_modules/.package-lock.json',
        '**/node_modules/.bin/*',
        '**/tessere',
        '**/manifest.yaml',
        '**/services.yaml',
      ],
      soon(invalidate),
    ),
    // A package.json changes which distribution a project depends on, and
    // not what one exports, so the search is made again, and no command run
    // for an export that the session has.
    ...watch(
      ['**/package.json'],
      soon(() => {
        changed();
      }),
    ),
  ];

  context.subscriptions.push(
    output,
    status,
    ...watchers,
    vscode.window.onDidChangeActiveTextEditor(() => void updateStatus()),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (
        ['tessere.path', 'tessere.image', 'tessere.root', 'tessere.docker.command'].some((setting) =>
          event.affectsConfiguration(setting),
        )
      ) {
        invalidate();
      }
    }),
    vscode.workspace.onDidGrantWorkspaceTrust(invalidate),
    vscode.commands.registerCommand('tessere.selectDistribution', () => selectDistribution(distributions)),
    vscode.commands.registerCommand('tessere.reloadDistribution', async () => {
      const document = vscode.window.activeTextEditor?.document;
      if (document?.uri.scheme === 'file') {
        const { source } = await distributions.forDirectory(dirname(document.uri.fsPath));
        if (source.kind === 'image' && (await askToPull(source.image))) {
          await vscode.window.withProgress(
            { location: vscode.ProgressLocation.Notification, title: `Pulling ${source.image}` },
            () => exporter.pull(source.image),
          );
        }
      }
      invalidate();
      // The distribution is exported again now, and the reload ends once it is.
      if (document?.uri.scheme === 'file') {
        await vscode.window.withProgress(
          { location: vscode.ProgressLocation.Window, title: 'Exporting the Tessere distribution' },
          () => distributions.forDirectory(dirname(document.uri.fsPath)),
        );
      }
    }),
    vscode.commands.registerCommand('tessere.showOutput', () => {
      output.show();
    }),
    vscode.commands.registerCommand('tessere.debugScript', (uri?: vscode.Uri) => debugFrom('script', uri)),
    vscode.commands.registerCommand('tessere.debugTests', (uri?: vscode.Uri) => debugFrom('tests', uri)),
    ...registerDebugger(distributions, output),
  );

  await languageClient.start();
  await updateStatus();
}

export async function deactivate(): Promise<void> {
  await client?.stop();
}

// How long a launched command has to stop by itself once its debugging has
// ended, as the session stops the service, before it is stopped.
const STOP_GRACE = 5_000;

// The Docker command, `tessere.docker.command`, of a folder's settings.
function dockerCommand(scope?: vscode.Uri): string {
  const command = vscode.workspace.getConfiguration('tessere', scope).get<string>('docker.command')?.trim() ?? '';
  return command === '' ? 'docker' : command;
}

// Tessere: Debug Script and Tessere: Debug Tests (EXT-002): the script or the
// tests given, as from the explorer or the editor's title, or else the file
// open in the editor, or, for tests, the workspace folder's, each with the
// launch configuration of the folder's launch.json that launches them, or
// one of their own.
async function debugFrom(kind: 'script' | 'tests', given: vscode.Uri | undefined): Promise<void> {
  const document = vscode.window.activeTextEditor?.document;
  const open = document?.uri.scheme === 'file' ? document.uri : undefined;
  let target = given?.scheme === 'file' ? given : open;
  if (kind === 'tests' && given === undefined && (target === undefined || !isTestFile(target.fsPath))) {
    let folder = target === undefined ? undefined : vscode.workspace.getWorkspaceFolder(target);
    const folders = vscode.workspace.workspaceFolders ?? [];
    if (folder === undefined && folders.length === 1) {
      folder = folders[0];
    } else if (folder === undefined && folders.length > 1) {
      folder = await vscode.window.showWorkspaceFolderPick({ placeHolder: 'The folder whose tests to debug' });
    }
    target = folder?.uri;
  }
  if (target === undefined) {
    void vscode.window.showInformationMessage(
      kind === 'script' ? 'Open a Tessere script to debug it.' : 'Open a test file, or a folder, to debug its tests.',
    );
    return;
  }
  const folder = vscode.workspace.getWorkspaceFolder(target);
  const configurations = vscode.workspace.getConfiguration('launch', folder?.uri).get<unknown>('configurations');
  let config: Configuration;
  try {
    config =
      kind === 'script'
        ? scriptConfiguration(target.fsPath, folder?.uri.fsPath, configurations)
        : testsConfiguration(target.fsPath, folder?.uri.fsPath, configurations);
  } catch (error) {
    void vscode.window.showErrorMessage(messageOf(error));
    return;
  }
  await vscode.debug.startDebugging(folder, config as vscode.DebugConfiguration);
}

// The debugger (DBG-012): VS Code speaks the Debug Adapter Protocol to the
// debug session in the service itself. A launch runs `tessere debug`, with the
// command of the distribution that checks the script, in a terminal of its own,
// and connects once its session listens; an attach connects to a session
// that runs already, such as in a container.
function registerDebugger(distributions: Distributions, output: vscode.LogOutputChannel): vscode.Disposable[] {
  const plans = new LaunchPlans();
  const launched = new Map<string, Launched>();
  let terminal: LaunchTerminal | undefined;

  const provider: vscode.DebugConfigurationProvider = {
    // Without a launch.json, F5 debugs the script open in the editor.
    resolveDebugConfiguration(_folder, config) {
      const document = vscode.window.activeTextEditor?.document;
      const resolved = configurationToDebug(config, document?.uri.scheme === 'file' ? document.uri.fsPath : undefined);
      if (resolved === undefined) {
        void vscode.window.showInformationMessage(
          'Open a Tessere script or test file to debug it, or add a launch configuration of type tessere.',
        );
        return undefined;
      }
      return resolved as vscode.DebugConfiguration;
    },
    // A launch's session listens on a port of its own, and wants a token of
    // its own (DBG-018), which the launch request gives it.
    async resolveDebugConfigurationWithSubstitutedVariables(folder, config) {
      try {
        if (config.request === 'attach') {
          attachTarget(config);
          return config;
        }
        const port = await freePort();
        const plan = await planLaunch(config, {
          folder: folder?.uri.fsPath,
          port,
          env: process.env,
          read: (path) => readFile(path, 'utf8'),
        });
        return plans.add(config, plan) as vscode.DebugConfiguration;
      } catch (error) {
        void vscode.window.showErrorMessage(messageOf(error));
        return undefined;
      }
    },
  };

  const factory: vscode.DebugAdapterDescriptorFactory = {
    async createDebugAdapterDescriptor(session) {
      const config = session.configuration;
      if (config.request === 'attach') {
        const { host, port } = attachTarget(config);
        output.info(`Attaching to the debug session on ${host}:${String(port)}`);
        return new vscode.DebugAdapterServer(port, host);
      }
      const plan = plans.take(config);
      // The command whose distribution checks the script or the tests runs
      // them, or its image does, as the Docker script runs it.
      const source = await findSource(distributions.lookupOptions(plan.directory));
      const run = launchRun(plan, source, {
        docker: dockerCommand(vscode.Uri.file(plan.directory)),
        platform: process.platform,
        home: homedir(),
        user:
          process.getuid === undefined || process.getgid === undefined
            ? undefined
            : { uid: process.getuid(), gid: process.getgid() },
      });
      if (terminal?.output.ended === true) {
        terminal.dispose();
      }
      const shown = launchTerminal(`Tessere: ${session.name}`, run.title, () => {
        launchedCommand.stop();
      });
      terminal = shown;
      const launchedCommand = launch(run.command, run.args, {
        cwd: plan.cwd,
        env: run.env,
        host: DEFAULT_DEBUG_HOST,
        port: plan.port,
        settle: run.published ? PUBLISHED_SETTLE : 0,
        title: run.title,
        output: (text) => {
          shown.output.write(text);
        },
      });
      void launchedCommand.ended.then((code) => {
        shown.output.end(code);
      });
      launched.set(session.id, launchedCommand);
      try {
        await launchedCommand.listening;
      } catch (error) {
        launched.delete(session.id);
        launchedCommand.stop();
        throw error;
      }
      const what = plan.test === undefined ? (plan.script ?? '') : `the tests of ${plan.test}`;
      const how = source.kind === 'image' ? `the image ${source.image}` : run.command;
      output.info(`Debugging ${what} with ${how}, on ${DEFAULT_DEBUG_HOST}:${String(plan.port)}`);
      return new vscode.DebugAdapterServer(plan.port, DEFAULT_DEBUG_HOST);
    },
  };

  return [
    vscode.debug.registerDebugConfigurationProvider(DEBUG_TYPE, provider),
    vscode.debug.registerDebugAdapterDescriptorFactory(DEBUG_TYPE, factory),
    // A launched command stops when its debugging ends: the session stops the
    // service, and the command is stopped if it hasn't ended a while later.
    vscode.debug.onDidTerminateDebugSession((session) => {
      const command = launched.get(session.id);
      launched.delete(session.id);
      if (command !== undefined) {
        void stopAfter(command, STOP_GRACE);
      }
    }),
    // A session says what it runs once a debugger is admitted (VER-007).
    vscode.debug.onDidReceiveDebugSessionCustomEvent((event) => {
      if (event.session.type === DEBUG_TYPE && event.event === 'tessere') {
        const warning = versionWarning(event.body, DSL_VERSION);
        if (warning !== undefined) {
          output.warn(warning);
          void vscode.window.showWarningMessage(warning);
        }
      }
    }),
  ];
}

// A terminal that shows what a launched command writes, and stops it when it
// is closed, or on Ctrl+C. It stays open once the command has ended, so
// that its output can be read, until the next launch.
type LaunchTerminal = { readonly output: LaunchOutput; readonly dispose: () => void };

function launchTerminal(name: string, title: string, stop: () => void): LaunchTerminal {
  const writes = new vscode.EventEmitter<string>();
  const output = new LaunchOutput(
    (text) => {
      writes.fire(text);
    },
    stop,
    title,
  );
  const pty: vscode.Pseudoterminal = {
    onDidWrite: writes.event,
    open: () => {
      output.open();
    },
    close: stop,
    handleInput: (data) => {
      output.input(data);
    },
  };
  const terminal = vscode.window.createTerminal({ name, pty, iconPath: new vscode.ThemeIcon('debug') });
  terminal.show(true);
  return {
    output,
    dispose: () => {
      terminal.dispose();
      writes.dispose();
    },
  };
}

async function askToPull(image: string): Promise<boolean> {
  const pull = 'Pull';
  const choice = await vscode.window.showInformationMessage(
    `Pull ${image} again, for a newer image under its tag?`,
    pull,
    'Not now',
  );
  return choice === pull;
}

// Tessere: Select Distribution. Writes the choice to the folder's settings:
// `tessere.path` for a command, `tessere.image` for an image, or neither,
// for the search.
async function selectDistribution(distributions: Distributions): Promise<void> {
  const editor = vscode.window.activeTextEditor;
  const folder =
    editor === undefined
      ? vscode.workspace.workspaceFolders?.[0]
      : vscode.workspace.getWorkspaceFolder(editor.document.uri);
  const directory = editor?.document.uri.scheme === 'file' ? dirname(editor.document.uri.fsPath) : folder?.uri.fsPath;
  if (directory === undefined) {
    void vscode.window.showInformationMessage('Open a folder, or a script, to choose its distribution.');
    return;
  }
  const config = vscode.workspace.getConfiguration('tessere', folder?.uri);
  const target = folder === undefined ? vscode.ConfigurationTarget.Global : vscode.ConfigurationTarget.WorkspaceFolder;
  const set = async (path: string | undefined, image: string | undefined): Promise<void> => {
    await config.update('path', path, target);
    await config.update('image', image, target);
  };

  const searched = distributions.lookupOptions(directory, { path: '', image: '' });
  const commands = await findCommands(searched);
  const [first] = commands;
  const dockerfile =
    folder === undefined
      ? undefined
      : await readFile(join(folder.uri.fsPath, 'Dockerfile'), 'utf8').catch(() => undefined);
  const serviceImage = dockerfile === undefined ? undefined : serviceImageOf(dockerfile);

  type Item = vscode.QuickPickItem & { apply: () => Promise<void> };
  const items: Item[] = [
    {
      label: '$(sync) Automatic',
      description:
        first === undefined ? 'the Standard Distribution, built in' : describeSource(first, folder?.uri.fsPath),
      detail: "The project's own distribution, then the tessere on the PATH, then the Standard Distribution built in",
      apply: () => set(undefined, undefined),
    },
    ...commands.map((source): Item => ({
      label: `$(terminal) ${describeSource(source, folder?.uri.fsPath)}`,
      description: source.kind === 'command' && source.origin === 'project' ? "the project's own" : 'on the PATH',
      apply: () => set(describeSource(source, folder?.uri.fsPath), undefined),
    })),
    {
      label: "$(file) Choose a distribution's command…",
      apply: async () => {
        const [uri] =
          (await vscode.window.showOpenDialog({
            canSelectFiles: true,
            canSelectFolders: false,
            canSelectMany: false,
            openLabel: 'Use this command',
            ...(folder === undefined ? {} : { defaultUri: folder.uri }),
          })) ?? [];
        if (uri !== undefined) {
          const path =
            folder !== undefined && isInside(uri.fsPath, folder.uri.fsPath)
              ? describeSource({ kind: 'command', command: uri.fsPath, origin: 'setting' }, folder.uri.fsPath)
              : uri.fsPath;
          await set(path, undefined);
        }
      },
    },
    {
      label: '$(package) Use a Docker image…',
      ...(serviceImage === undefined ? {} : { description: `such as ${serviceImage}, from the Dockerfile` }),
      apply: async () => {
        const image = await vscode.window.showInputBox({
          prompt: "A distribution's Docker image, which the extension runs to get its export",
          value: serviceImage ?? config.get<string>('image') ?? 'ghcr.io/tesserehq/tessere:latest',
        });
        if (image !== undefined && image.trim() !== '') {
          await set(undefined, image.trim());
        }
      },
    },
  ];
  const picked = await vscode.window.showQuickPick(items, {
    placeHolder: 'Which distribution should scripts here be checked against?',
  });
  await picked?.apply();
}
