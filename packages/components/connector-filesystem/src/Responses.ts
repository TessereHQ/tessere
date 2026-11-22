// The requests' options and the responses of the filesystem connector's
// operations, as scripts see them. They hold no type of Node's, so that the
// package's declarations need none.

/** How a file's content is read and written: as UTF-8 text, as JSON, or as its bytes in Base64. */
export type FileFormat = 'text' | 'json' | 'base64';

/** How a write treats a file that exists: replace it, fail, or add to its end. */
export type WriteMode = 'overwrite' | 'create' | 'append';

/** What a listing gives: files, directories, or both. */
export type EntryType = 'file' | 'directory' | 'any';

/** What a read gives. */
export type ReadResponse = {
  readonly path: string;
  /** Text, the data the JSON holds, or Base64, as the format says. */
  readonly content: unknown;
  /** Bytes. */
  readonly size: number;
  /** ISO 8601 in UTC. */
  readonly modified: string;
};

/** What a write gives. */
export type WriteResponse = {
  readonly path: string;
  /** The file's size after the write, in bytes. */
  readonly size: number;
  /** Whether the file did not exist before. */
  readonly created: boolean;
};

/** One entry of a listing. */
export type ListEntry = {
  /** Relative to the root, so that it can be given to another operation. */
  readonly path: string;
  readonly name: string;
  readonly type: 'file' | 'directory';
  /** Bytes, for a file. */
  readonly size?: number;
  /** ISO 8601 in UTC. */
  readonly modified: string;
};

/** What a listing gives. */
export type ListResponse = {
  readonly path: string;
  readonly entries: readonly ListEntry[];
  /** Whether there were more entries than the limit. */
  readonly truncated: boolean;
};

/** What `stat` gives: whether the path exists, and if it does, what it is. */
export type StatResponse = {
  readonly path: string;
  readonly exists: boolean;
  /** `other` for what is neither a file nor a directory, such as a pipe. */
  readonly type?: 'file' | 'directory' | 'other';
  /** Bytes, for a file. */
  readonly size?: number;
  /** ISO 8601 in UTC. */
  readonly modified?: string;
};

/** What a move gives. */
export type MoveResponse = { readonly from: string; readonly to: string };

/** What a copy gives. */
export type CopyResponse = { readonly from: string; readonly to: string; readonly size: number };

/** What a delete gives: false when there was nothing to delete. */
export type DeleteResponse = { readonly path: string; readonly deleted: boolean };

/** What `mkdir` gives: false when the directory existed. */
export type MkdirResponse = { readonly path: string; readonly created: boolean };
