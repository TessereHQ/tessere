// The extension's entry point, in VS Code's extension host: the language
// client, the choice of distribution, the status bar and the commands. What
// can be tested without VS Code is in the modules it uses.
import { access, constants, readFile, stat } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import * as vscode from 'vscode';
import { LanguageClient, TransportKind } from 'vscode-languageclient/node';
import type { LanguageClientOptions, ServerOptions } from 'vscode-languageclient/node';
import { describeSource, findCommands, findSource, isInside, serviceImageOf } from './Distribution';
import type { LookupOptions, Probe, Source } from './Distribution';
import { Exporter, MissingImage, warningsOf } from './Exporter';
import type { Exported } from './Exporter';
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

const probe: Probe = {
  async isExecutable(file) {
    try {
      if (!(await stat(file)).isFile()) {
        return false;
      }
      if (process.platform !== 'win32') {
        await access(file, constants.X_OK);
      }
      return true;
    } catch {
      return false;
    }
  },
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
      probe,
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
    warnings.push(...warningsOf(exported.summary, DSL_VERSION));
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
    docker: () => {
      const command = vscode.workspace.getConfiguration('tessere').get<string>('docker.command')?.trim() ?? '';
      return command === '' ? 'docker' : command;
    },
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
  // Files change in bursts, such as when npm installs or several manifests
  // are saved, so their changes are taken together.
  let pending: NodeJS.Timeout | undefined;
  const invalidateSoon = (): void => {
    clearTimeout(pending);
    pending = setTimeout(invalidate, 300);
  };
  changed = () => {
    distributions.forget();
    void languageClient.sendNotification(DISTRIBUTIONS_CHANGED);
    void updateStatus();
  };
  const watchers = ['**/node_modules/.package-lock.json', '**/tessere', '**/manifest.yaml', '**/services.yaml'].map(
    (pattern) => {
      const watcher = vscode.workspace.createFileSystemWatcher(pattern);
      watcher.onDidChange(invalidateSoon);
      watcher.onDidCreate(invalidateSoon);
      watcher.onDidDelete(invalidateSoon);
      return watcher;
    },
  );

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
  );

  await languageClient.start();
  await updateStatus();
}

export async function deactivate(): Promise<void> {
  await client?.stop();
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
      detail: "The project's own tessere, then the one on the PATH, then the Standard Distribution built in",
      apply: () => set(undefined, undefined),
    },
    ...commands.map((source): Item => ({
      label: `$(terminal) ${describeSource(source, folder?.uri.fsPath)}`,
      description: source.kind === 'command' && source.origin === 'project' ? "the project's own" : 'on the PATH',
      apply: () => set(describeSource(source, folder?.uri.fsPath), undefined),
    })),
    {
      label: '$(file) Choose a tessere command…',
      apply: async () => {
        const [uri] =
          (await vscode.window.showOpenDialog({
            canSelectFiles: true,
            canSelectFolders: false,
            canSelectMany: false,
            openLabel: 'Use this tessere',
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
