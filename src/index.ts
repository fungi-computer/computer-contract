import { decodeGitChanges, type GitChangesOutput } from "./git-changes.js";
import { replayKey, defineIdFamily } from "@fungi.computer/cairn";
import * as z from "zod";
import { maximumEditableTextBytes, maximumListEntries } from "./limits.js";
export {
  conversationUserCapability,
  conversationPreparationDeadlineHeader,
  conversationUserUnsupportedMessage,
  conversationUserLimits,
  boundConversationOutput,
  conversationRunInputSchema,
  conversationRunResultSchema,
  conversationRunRefusalSchema,
  type ConversationRunInput,
  type ConversationRunResult,
  type ConversationDoor,
} from "./guest-room.js";

/**
 * The stable Workspace id of one attached execution backend: `container`,
 * `vm-` followed by a lowercase letter-or-digit name that may contain hyphens,
 * or `local-` followed by 16 lowercase base32 characters. A command request
 * names one to run there; omitted, the Computer routes by its default order.
 */
export const attachedBackendIdSchema = z.lazy(() =>
  z
    .string()
    .regex(/^(container|vm-[a-z0-9][a-z0-9-]{0,62}|local-[a-z2-7]{16})$/),
);

const utf8 = new TextEncoder();

/**
 * Most bytes of file content one Computer read or write carries, counted as
 * UTF-8.
 */
export const maximumFileBytes = 128 * 1_024;
export { maximumEditableTextBytes, maximumListEntries };
/** Longest glob or search pattern a request may send. */
export const maximumPatternCharacters = 512;
/** Longest command string a request may send. */
export const maximumCommandCharacters = 16 * 1_024;
/**
 * Most bytes of stdout or stderr kept from one command. A longer stream is cut
 * and marked.
 */
export const maximumStreamBytes = 64 * 1_024;
/** Room inside the stream cap for the visible truncation marker. */
export const truncationMarkerReserveBytes = 256;
/**
 * The bound for one synchronous Computer command: ten minutes. Work that must
 * outlive it starts as a process, which has no run-time bound of its own and
 * lives within the Computer's awake window. Hosts own any admitted job budget.
 */
export const maximumExecutionTimeMs = 600_000;

/**
 * How long one Agent `execute` run may last: one synchronous command at its
 * bound plus a minute for the script around it. Hosts set it as the run's
 * `execution.timeoutMs`; below it, a ten-minute command would be cut short.
 */
export const agentCodeExecutionTimeoutMs = maximumExecutionTimeMs + 60_000;

/** Host-owned policy, never supplied in a Computer request body. */
export type ComputerExecutionBudget = Readonly<{
  /** Longest time, in milliseconds, a command may be asked to run. */
  maximumTimeMs: number;
}>;
/**
 * The budget for ordinary Computer commands. Hosts that admit a job principal
 * choose their own.
 */
export const genericComputerExecutionBudget: ComputerExecutionBudget =
  Object.freeze({ maximumTimeMs: maximumExecutionTimeMs });
/**
 * The budget for a command an App waits for. The App's whole call must answer
 * before the proxy in front of the host gives up on a silent request after 125
 * seconds, so longer work starts as a process instead.
 */
export const appComputerExecutionBudget: ComputerExecutionBudget =
  Object.freeze({ maximumTimeMs: 90_000 });

/**
 * Accepts any JSON value. Capability descriptions and other transport data are
 * checked against it.
 */
export const computerValueSchema = z.json();
/** A JSON value accepted by `computerValueSchema`. */
export type ComputerValue = z.output<typeof computerValueSchema>;

/**
 * Accepts the name of one Computer operation: a letter, then letters, digits or
 * underscores.
 */
export const capabilityNameSchema = z.lazy(() =>
  z
    .string()
    .min(1)
    .max(128)
    .regex(/^[A-Za-z][A-Za-z0-9_]*$/),
);

/** One valid TCP port number, used only with this Computer's container. */
export const computerPortSchema = z.lazy(() =>
  z.number().int().min(1).max(65_535),
);
/** Most preview ports one Computer admits at once. */
export const maximumExposedPorts = 64;
/** computerd's Workspace RPC port, pinned by the Cloudflare container backend. */
export const computerDaemonPort = 8080;
/** The Computer-owned terminal server inside the container image. */
export const computerTerminalPort = 7681;
/**
 * Ports served by the Computer's own in-container daemons. An admitted
 * preview must never reach a control plane.
 */
export const computerReservedPorts: ReadonlySet<number> = new Set([
  computerDaemonPort,
  computerTerminalPort,
]);
/**
 * Whether a Computer daemon owns this port, so it can never be admitted for
 * preview.
 */
export function isComputerReservedPort(port: number): boolean {
  return computerReservedPorts.has(port);
}
/** Names one container port to expose or remove. */
export const computerPortInputSchema = z.strictObject({
  /** The container port to act on. */
  port: computerPortSchema,
});
/** Reply to a request to expose a port. */
export const computerPortOutputSchema = z.lazy(() =>
  z.strictObject({
    /** The container port that was requested. */
    port: computerPortSchema,
    /** Whether the port is now admitted for preview. */
    exposed: z.boolean(),
  }),
);
/** Reply to a request to stop exposing a port. */
export const computerPortRemovalOutputSchema = z.lazy(() =>
  z.strictObject({
    /** The container port that was requested. */
    port: computerPortSchema,
    /** Whether the port had been admitted and is now removed. */
    removed: z.boolean(),
  }),
);
/** The ports this Computer currently admits for preview. */
export const computerPortsOutputSchema = z.lazy(() =>
  z.strictObject({
    /** The admitted ports, at most `maximumExposedPorts`. */
    ports: z.array(computerPortSchema).max(maximumExposedPorts),
  }),
);

/** The port belongs to a Computer daemon and cannot be admitted for preview. */
export class ComputerPortReservedError extends Error {
  constructor(port: number) {
    super(`Computer port ${String(port)} is reserved`);
    this.name = "ComputerPortReservedError";
  }
}

/** A requested port cannot be reserved; no other process identity is disclosed. */
export class ComputerPortConflictError extends Error {
  constructor() {
    super("Computer port is unavailable");
    this.name = "ComputerPortConflictError";
  }
}

/** This Computer already admits the maximum number of preview ports. */
export class ComputerPortLimitError extends Error {
  constructor() {
    super(`Computer can expose at most ${String(maximumExposedPorts)} ports`);
    this.name = "ComputerPortLimitError";
  }
}

// Schema keywords are opaque transport data. Zod still validates every value
// as JSON before the description leaves or enters the Computer boundary.
const schemaDocument = z.lazy(() =>
  z
    .record(z.string(), z.unknown())
    .refine(
      (value) => computerValueSchema.safeParse(value).success,
      "Capability schema must contain JSON values",
    ),
);

/** Native operation descriptions shared by discovery and its OpenAPI document. */
export const computerCapabilitiesSchema = z.lazy(() =>
  z.array(
    z.strictObject({
      /** Identifier of the operation. */
      id: capabilityNameSchema,
      /** Name of the operation. It equals the identifier. */
      name: capabilityNameSchema,
      /** Family the operation belongs to, such as file storage or runtime. */
      kind: z.string(),
      /** What the operation does, in words a model or reader can act on. */
      description: z.string(),
      /** JSON Schema describing the operation's input. */
      parameters: schemaDocument,
      /** JSON Schema describing the operation's result. */
      output: schemaDocument,
    }),
  ),
);

/**
 * Accepts an absolute path inside the Computer: it starts with a slash and
 * holds no null byte.
 */
export const pathSchema = z
  .string()
  .min(1)
  .max(4_096)
  .startsWith("/")
  .refine((path) => !path.includes("\0"), "Path cannot contain null bytes");

/**
 * Builds a schema for text of at least the given length whose UTF-8 size stays
 * within `maximumFileBytes`.
 */
export const boundedTextSchema = (minimumLength = 0) =>
  z
    .string()
    .min(minimumLength)
    .refine(
      (content) => utf8.encode(content).byteLength <= maximumFileBytes,
      `Text exceeds the ${String(maximumFileBytes)}-byte Computer bound`,
    );

/** Complete bounded UTF-8 text reads. Binary reads use the same path input. */
export const readInputSchema = z.strictObject({
  /** The file to read. */
  path: pathSchema,
});
/** A request to read one whole file as text. */
export type ComputerFileReadInput = z.output<typeof readInputSchema>;
/** Positive per-response proof from the scoped-pull owner; absence is no proof. */
export const computerFileFreshnessHeader = "X-Fungi-File-Freshness";
/** Current bytes, or why the saved copy may be older than the running Computer. */
export const computerFileFreshnessSchema = z.enum({
  /** The scoped pull confirmed the bytes or directory entries as current. */
  current: "current",
  /** The runtime did not return a usable pull for this request. */
  pull_failed: "pull_failed",
  /** Reported unsaved changes may cover this request's path scope. */
  unsaved: "unsaved",
});
/** Freshness of one admitted read, not a whole-folder snapshot. */
export type ComputerFileFreshness = z.output<
  typeof computerFileFreshnessSchema
>;

/** Uncertain absence, or a publication-only request that needs current files. */
export class ComputerFileFreshnessError extends Error {
  constructor(
    /** Whether to retry the pull or repair the Computer's save warning. */
    readonly reason: Exclude<ComputerFileFreshness, "current">,
    options?: ErrorOptions & {
      /** The same typed failure's decoded, people-facing wire reason. */
      message?: string;
    },
  ) {
    super(
      options?.message ??
        (reason === "pull_failed"
          ? "The Computer could not check its newest files this time. Try again."
          : "The Computer reports changes it could not save for this path. Open the Computer's unsaved-files warning and resolve the reported problem before using these files as current."),
      options,
    );
    this.name = "ComputerFileFreshnessError";
  }
}
/** The whole contents of one file, as text. */
export const readOutputSchema = z.lazy(() =>
  z.strictObject({
    /** The file that was read. */
    path: pathSchema,
    /** The file's text. */
    content: boundedTextSchema(),
  }),
);
/** The reply to reading one whole file as text. */
export type ComputerFileReadOutput = z.output<typeof readOutputSchema>;
/** Optional byte window; text reads remain complete and independently bounded. */
export const readBytesInputSchema = z.strictObject({
  /** The file to read. */
  path: pathSchema,
  /** First byte of the window. Omitted, the window starts at the beginning. */
  byteOffset: z.number().int().nonnegative().optional(),
  /**
   * Size of the window in bytes, at most `maximumFileBytes`. Omitted, the read
   * runs to that bound.
   */
  byteLength: z.number().int().positive().max(maximumFileBytes).optional(),
});
/**
 * The byte read of a host's own file route, whose reply marks a saved version.
 * Nothing an Agent or an App backend calls may take `purpose`: their replies
 * carry no mark, so saved bytes could be written back over newer ones. Display
 * bytes are for showing only and are never written back, marked or not.
 */
export const showingReadBytesInputSchema = readBytesInputSchema.extend({
  /**
   * Only a showing read may stop waiting early and use a marked saved version.
   * Omission waits for current bytes; edits, copies and downloads omit this.
   */
  purpose: z.literal("display").optional(),
});
/** A request to read a window of bytes from one file. */
export type ComputerFileByteReadInput = z.output<
  typeof showingReadBytesInputSchema
>;
/** Publication only: require a successful scoped pull, never saved fallback. */
export const publicationReadBytesInputSchema =
  showingReadBytesInputSchema.extend({
    /** Refuse symbolic components and multiply-linked files before reading data. */
    unlinked: z.literal(true).optional(),
    /** Refuse unless a scoped pull succeeds; never fall back to the saved file. */
    requireCurrent: z.literal(true).optional(),
  });
/** A byte read that publication may also use. */
export type ComputerPublicationByteReadInput = z.output<
  typeof publicationReadBytesInputSchema
>;

/** Finite byte-read reply used by admitted App frame bindings. */
export const computerByteReadReplySchema = z.lazy(() =>
  z.strictObject({
    /** The file that was read. */
    path: readBytesInputSchema.shape.path,
    /** Byte at which the returned window starts. */
    byteOffset: z.number().int().nonnegative(),
    /** The window's bytes, base64 encoded. */
    content: z.string(),
    /** How `content` is encoded. Always base64. */
    encoding: z.literal("base64"),
    /** Whether the file continues past the returned window. */
    truncated: z.boolean(),
  }),
);

/** Host-admitted App method preview; parsing does not grant port access. */
export const appMethodPreviewResultSchema = z.lazy(() =>
  z.strictObject({
    /** Address where the exposed port's preview can be opened. */
    previewUrl: z.url(),
    /** When the preview address stops being valid. */
    expiresAt: z.number().int().positive(),
  }),
);

/**
 * Accepts how many entries a list returns: 1 up to `maximumListEntries`, 100
 * when omitted.
 */
export const listLimitSchema = z
  .number()
  .int()
  .min(1)
  .max(maximumListEntries)
  .default(100);
/** Accepts how many entries a list skips. Zero when omitted. */
export const listOffsetSchema = z.number().int().nonnegative().default(0);
/** One literal immediate child, never a path or a parent traversal. */
export const listEntryNameSchema = z
  .string()
  .min(1)
  .refine((name) => name !== "." && name !== ".." && !/[/\0]/u.test(name));
/** A request for one page of a directory's entries. */
export const listInputSchema = z.strictObject({
  /** The directory to list. The root when omitted. */
  path: pathSchema.default("/"),
  /** Most entries to return in this page. */
  limit: listLimitSchema,
  /** Entries to skip before this page. */
  offset: listOffsetSchema,
  /**
   * Also return entries `.gitignore` hides, such as build output. `.git`
   * itself is never listed.
   */
  includeIgnored: z.boolean().optional(),
});
const listEntrySchema = z.lazy(() =>
  z.strictObject({
    /** The entry's name inside its directory. */
    name: z.string(),
    /** The entry's size in bytes. */
    size: z.number().int().nonnegative(),
    /** When the entry last changed, as the Computer's file store reports it. */
    modifiedAt: z.number(),
    /** Whether the entry is a file, a directory or a symbolic link. */
    type: z.enum({
      /** A regular file. */
      file: "file",
      /** A directory. */
      directory: "directory",
      /** A symbolic link. */
      symlink: "symlink",
    }),
  }),
);
/** One page of a directory's entries. */
export const listOutputSchema = z.lazy(() =>
  z.strictObject({
    /** The directory that was listed. */
    path: pathSchema,
    /** The entries in this page. */
    entries: z.array(listEntrySchema).max(maximumListEntries),
    /** Offset to request for the next page, or null when this was the last. */
    nextOffset: z.number().int().nonnegative().nullable(),
  }),
);
/**
 * A page as a Computer hands it to its own Files routes, which turn `current`
 * into a header. No published reply carries the field.
 */
export const publicationListOutputSchema = z.lazy(() =>
  listOutputSchema.unwrap().extend({
    /** Only for `requireCurrent`: positive proof, never inferred from absence. */
    current: z.literal(true).optional(),
  }),
);
/** A request for one page of a directory's entries. */
export type ComputerFileListInput = z.output<typeof listInputSchema>;
/**
 * The list publication reads. Kept off `listInputSchema`, which is what Agents,
 * Apps and MCP are offered.
 */
export const publicationListInputSchema = listInputSchema.extend({
  /** Find just this child, retaining ignore and symlink rules; offset must be zero. */
  entry: listEntryNameSchema.optional(),
  /**
   * Refuse uncertainty and require `current: true` in the reply. Ordinary file
   * windows keep their saved names and wire shape.
   */
  requireCurrent: z.literal(true).optional(),
});
/** A list that publication may also use. */
export type ComputerPublicationListInput = z.output<
  typeof publicationListInputSchema
>;
/** The reply to a directory listing. */
export type ComputerFileListOutput = z.output<typeof listOutputSchema>;

/** Accepts text to store in a file, within `maximumFileBytes`. */
export const fileContentSchema = z.lazy(() =>
  z
    .string()
    .refine(
      (content) => utf8.encode(content).byteLength <= maximumFileBytes,
      "File exceeds the Computer write bound",
    ),
);
/** A request to write one file, creating or replacing its contents. */
export const writeInputSchema = z.strictObject({
  /** The file to write. */
  path: pathSchema,
  /** The text to store. */
  content: fileContentSchema,
});
/** The reply to a committed file write. */
export const writeOutputSchema = z.lazy(() =>
  z.strictObject({
    /** The file that was written. */
    path: pathSchema,
    /** Size of the stored content in bytes. */
    bytes: z.number().int().nonnegative(),
  }),
);
/** A request to write one file. */
export type ComputerFileWriteInput = z.output<typeof writeInputSchema>;
/** The reply to a committed file write. */
export type ComputerFileWriteOutput = z.output<typeof writeOutputSchema>;
/** Names the file for a binary write. The bytes travel as the request body. */
export const writeBytesInputSchema = readInputSchema.extend({
  /** Create the file only if nothing is at the path; else `ComputerFileExistsError`. */
  exclusive: z.boolean().optional(),
});
/** A request to write one file's bytes. */
export type ComputerFileWriteBytesInput = z.output<
  typeof writeBytesInputSchema
>;

/** Accepts a whole edited text file, within `maximumEditableTextBytes`. */
const editableTextSchema = z.lazy(() =>
  z
    .string()
    .refine(
      (content) => utf8.encode(content).byteLength <= maximumEditableTextBytes,
      "File exceeds the Computer edit bound",
    ),
);
/**
 * A request to replace a file's contents only if they still equal what the
 * caller last saw, or, with `expectedContent` null, to create it only if it is
 * still absent.
 */
export const replaceInputSchema = z.strictObject({
  /** Refuse symbolic components and multiply-linked files at the atomic write boundary. */
  unlinked: z.literal(true).optional(),
  /** The file to replace. */
  path: pathSchema,
  /**
   * The contents the caller last saw, or null to create the file only when it
   * does not exist. A mismatch, or a file that exists, raises
   * `ComputerFileConflict`.
   */
  expectedContent: editableTextSchema.nullable(),
  /** The contents to store. */
  content: editableTextSchema,
});
/** The reply to a committed replacement. It has the shape of a write reply. */
export const replaceOutputSchema = writeOutputSchema;

/** A request to find paths under a directory that match a glob. */
export const globInputSchema = z.lazy(() =>
  z.strictObject({
    /** The directory to search under. */
    path: pathSchema,
    /** The glob that paths must match. */
    pattern: z.string().min(1).max(maximumPatternCharacters),
    /** Most matches to return. */
    limit: z
      .number()
      .int()
      .min(1)
      .max(maximumListEntries)
      .default(maximumListEntries),
  }),
);
/** The paths a glob found. */
export const globOutputSchema = z.lazy(() =>
  z.strictObject({
    /** The directory that was searched. */
    path: pathSchema,
    /** The matching paths. */
    matches: z.array(pathSchema).max(maximumListEntries),
    /** Whether more paths matched than were returned. */
    truncated: z.boolean(),
  }),
);

/** A request to search file contents under a directory. */
export const grepInputSchema = z.lazy(() =>
  z.strictObject({
    /** The directory to search under. */
    path: pathSchema,
    /** The text to look for, or a regular expression when `regex` is true. */
    pattern: z.string().min(1).max(maximumPatternCharacters),
    /** Whether `pattern` is a regular expression. False when omitted. */
    regex: z.boolean().default(false),
    /** Whether letter case is ignored. False when omitted. */
    ignoreCase: z.boolean().default(false),
    /** Glob, relative to `path`, that limits which files are searched. */
    include: z.string().min(1).max(maximumPatternCharacters).optional(),
    /** Most matching lines to return. */
    limit: z
      .number()
      .int()
      .min(1)
      .max(maximumListEntries)
      .default(maximumListEntries),
  }),
);
/** The lines a search found. */
export const grepOutputSchema = z.lazy(() =>
  z.strictObject({
    /** The directory that was searched. */
    path: pathSchema,
    /** The matching lines. */
    matches: z
      .array(
        z.strictObject({
          /** The file that holds the match. */
          path: pathSchema,
          /** The match's line number, counting from 1. */
          line: z.number().int().positive(),
          /** The text of the matching line. */
          text: z.string(),
        }),
      )
      .max(maximumListEntries),
    /** Whether more lines matched than were returned. */
    truncated: z.boolean(),
  }),
);

/** A request to find paths that match a glob. */
export type ComputerFileGlobInput = z.output<typeof globInputSchema>;
/** A request to search file contents. */
export type ComputerFileGrepInput = z.output<typeof grepInputSchema>;

/** A request to replace one piece of text in a file. */
export const editInputSchema = z.lazy(() =>
  z.strictObject({
    /** The file to edit. */
    path: pathSchema,
    /** The text to replace. It cannot be empty. */
    oldText: boundedTextSchema(1),
    /** The text to put in its place. */
    newText: boundedTextSchema(),
  }),
);
/** The reply to a committed edit. */
export const editOutputSchema = z.lazy(() =>
  z.strictObject({
    /** The file that was edited. */
    path: pathSchema,
    /** Size of the file's content after the edit, in bytes. */
    bytes: z.number().int().nonnegative(),
    /** A readable diff of the change. */
    diff: z.string(),
    /**
     * Line number of the first change in the new text, or null when nothing
     * changed.
     */
    firstChangedLine: z.number().int().positive().nullable(),
  }),
);

// Native Files tools and Computer HTTP decode the same patch contract.
export {
  patchInputSchema,
  patchOutputSchema,
} from "@fungi.computer/knapsack/files-patch";

/** A request to create a directory. */
export const mkdirInputSchema = z.lazy(() =>
  z.strictObject({
    /** The directory to create. */
    path: pathSchema,
    /**
     * Whether missing parent directories are created too. True when omitted.
     */
    recursive: z.boolean().default(true),
  }),
);
/** The reply to a directory creation. */
export const mkdirOutputSchema = z.strictObject({
  /** The directory that was created. */
  path: pathSchema,
});

/** A request to move or rename one file or directory. */
export const moveInputSchema = z.strictObject({
  /** The file or directory to move. */
  from: pathSchema,
  /** Where it goes. Nothing may exist there already. */
  to: pathSchema,
  /**
   * Whether missing parent directories of `to` are created too. False when
   * omitted.
   */
  createParents: z.boolean().default(false),
});
/** The reply to a committed move. */
export const moveOutputSchema = z.strictObject({
  /** Where the file or directory was. */
  from: pathSchema,
  /** Where the file or directory is now. */
  to: pathSchema,
});

/** Why a move was refused. */
export type ComputerFileMoveRefusal =
  "missing" | "exists" | "into_itself" | "workspace_folder" | "invalid";

/** A move was refused and nothing changed. */
export class ComputerFileMoveError extends Error {
  constructor(
    /**
     * `missing`: the source or the destination's parent does not exist.
     * `exists`: something is already at the destination.
     * `into_itself`: a directory cannot move into itself.
     * `workspace_folder`: the Workspace folder, or a folder holding it, never moves.
     * `invalid`: the file store refused the move for another reason.
     */
    readonly reason: ComputerFileMoveRefusal,
    detail: string,
  ) {
    super(`Files move refused: ${detail}`);
    this.name = "ComputerFileMoveError";
  }
}

/** A request to delete one file, or one directory with everything in it. */
export const removeInputSchema = z.strictObject({
  /** What to delete. The root is never deleted. */
  path: pathSchema,
  /**
   * Delete a directory and everything in it. Without it a directory is
   * refused. A symlink is deleted itself; what it points at is kept.
   */
  recursive: z.boolean().default(false),
});
/** The reply to a committed deletion. */
export const removeOutputSchema = z.strictObject({
  /** The file or directory that was deleted. */
  path: pathSchema,
});

/** Why a deletion was refused. */
export type ComputerFileRemoveRefusal =
  "missing" | "read_only" | "workspace_folder" | "invalid";

/** A deletion was refused and nothing changed. */
export class ComputerFileRemoveError extends Error {
  constructor(
    /**
     * `missing`: nothing exists at the path.
     * `read_only`: the path is or holds a read-only mount.
     * `workspace_folder`: the Workspace folder, or a folder holding it.
     * `invalid`: the path is a directory and `recursive` was not set.
     */
    readonly reason: ComputerFileRemoveRefusal,
    detail: string,
  ) {
    super(`Files remove refused: ${detail}`);
    this.name = "ComputerFileRemoveError";
  }
}

/**
 * Host-owned idempotency key for one `exec` or `bash` tool invocation. The
 * host mints it once per invocation and keeps it across its own retries of that
 * invocation; the model never sees or supplies it.
 */
export const computerRequestIdSchema = z.uuid({ version: "v7" });
/** A request id that passed `computerRequestIdSchema`. */
export type ComputerRequestId = z.output<typeof computerRequestIdSchema>;

/** Mint the request ID for one host tool invocation. */
export function mintComputerRequestId(): ComputerRequestId {
  return computerRequestIdSchema.parse(replayKey());
}

/** A bound in words: whole minutes, else whole seconds. */
function durationWords(milliseconds: number): string {
  const minutes = milliseconds / 60_000;
  if (Number.isInteger(minutes))
    return `${String(minutes)} minute${minutes === 1 ? "" : "s"}`;
  const seconds = Math.round(milliseconds / 1_000);
  return `${String(seconds)} second${seconds === 1 ? "" : "s"}`;
}

/**
 * What a person or model is told when a command asks to run past its bound:
 * the bound, and the way to run longer work.
 */
export function commandTooLongMessage(budget: ComputerExecutionBudget): string {
  return `A command can run for up to ${durationWords(budget.maximumTimeMs)}. For longer work, start it in the background with start_process and check on it with wait_process.`;
}

/** A command asked to run longer than its bound; the message names the bound and the way out. */
export class ComputerCommandTooLongError extends Error {
  constructor(budget: ComputerExecutionBudget) {
    super(commandTooLongMessage(budget));
    this.name = "ComputerCommandTooLongError";
  }
}

/**
 * Model-facing command input. It carries no request identity. `bounded: false`
 * is the advertised form: the bound is stated in words, and
 * `parseComputerExecInput` refuses past it with a typed error, so a generic
 * schema-violation message never stands in for it.
 */
function executionInputSchema(budget: ComputerExecutionBudget, bounded = true) {
  const timeout = z
    .number()
    .int()
    .describe(
      `Milliseconds the command may run, at most ${String(budget.maximumTimeMs)} (${durationWords(budget.maximumTimeMs)}); ten seconds when omitted. Use start_process for longer work.`,
    )
    .min(1);
  return z.strictObject({
    /** The shell command to run. */
    command: z.string().min(1).max(maximumCommandCharacters),
    /** The directory to run in. The Computer's default when omitted. */
    cwd: pathSchema.optional(),
    /** An attached backend id; omitted routes by the Computer's default order. */
    backend: attachedBackendIdSchema.optional(),
    /**
     * How long the command may run, in milliseconds. Ten seconds when omitted.
     */
    timeoutMs: (bounded
      ? timeout.max(budget.maximumTimeMs, commandTooLongMessage(budget))
      : timeout
    ).default(10_000),
  });
}
/**
 * The model's command input: command, directory, backend and timeout. It
 * carries no request id.
 */
export const execInputSchema = executionInputSchema(
  genericComputerExecutionBudget,
);
/** The same input as advertised to models: the timeout bound is described, not a schema limit. */
const advertisedExecInputSchema = executionInputSchema(
  genericComputerExecutionBudget,
  false,
);

/**
 * Parse a command's input against its budget. A timeout past the bound throws
 * `ComputerCommandTooLongError`, identified by the schema issue's code and
 * path; every other violation is the schema's own error.
 */
export function parseComputerExecInput(
  input: unknown,
  budget: ComputerExecutionBudget = genericComputerExecutionBudget,
) {
  const parsed = executionInputSchema(budget).safeParse(input);
  if (parsed.success) return parsed.data;
  if (
    parsed.error.issues.some(
      (issue) =>
        issue.code === "too_big" &&
        issue.path.length === 1 &&
        issue.path[0] === "timeoutMs",
    )
  )
    throw new ComputerCommandTooLongError(budget);
  throw parsed.error;
}

/** Resource hosts select a budget only after admitting their job principal. */
export function computerExecutionRequestSchema(
  budget: ComputerExecutionBudget,
) {
  return executionInputSchema(budget).extend({
    /** The host's id for this invocation, kept across its own retries. */
    requestId: computerRequestIdSchema,
  });
}
/** Host-to-Computer command request: the model input plus the host's ID. */
export const execRequestSchema = execInputSchema.extend({
  /** The host's id for this invocation, kept across its own retries. */
  requestId: computerRequestIdSchema,
});
/** One command stream cut at `maximumStreamBytes`; absent streams were whole. */
export const execTruncationSchema = z.strictObject({
  /** Which stream was cut. */
  stream: z.enum({
    /** The command's standard output. */
    stdout: "stdout",
    /** The command's standard error. */
    stderr: "stderr",
  }),
  /** Bytes of the stream that were kept. */
  keptBytes: z.number().int().nonnegative(),
  /** Bytes the stream held before it was cut. */
  totalBytes: z.number().int().positive(),
});
const marker = (stream: string, kept: number, total: number) => {
  const kib = (bytes: number) => `${(bytes / 1_024).toFixed(1)} KiB`;
  return `[fungi: ${stream} truncated: ${kib(kept)} of ${kib(total)} shown; redirect to a file or use head/tail]`;
};
/** The visible line appended to a cut stream; sizes exclude the line itself. */
export function execTruncationMarker(entry: ComputerExecTruncation) {
  return `\n${marker(entry.stream, entry.keptBytes, entry.totalBytes)}`;
}
/** Matches the marker line `execTruncationMarker` appends at the end of a stream. */
export const execTruncationMarkerPattern =
  /\n\[fungi: (?:stdout|stderr) truncated: [^\]]*\]$/u;
/** Longest prefix of `bytes` within `limit` that ends on a UTF-8 character boundary. */
export function utf8Prefix(bytes: Uint8Array, limit: number) {
  let end = Math.min(limit, bytes.byteLength);
  while (
    end > 0 &&
    end < bytes.byteLength &&
    ((bytes[end] ?? 0) & 0xc0) === 0x80
  )
    end -= 1;
  return bytes.slice(0, end);
}
/** A record that one command stream was cut. */
export type ComputerExecTruncation = z.output<typeof execTruncationSchema>;
/** What a finished command left behind. */
export const execOutputSchema = z.strictObject({
  /** How the command ended: completed, failed or cancelled. */
  status: z.enum({
    /** The command exited with code 0. */
    completed: "completed",
    /** The command exited with a nonzero code that is not a cancellation. */
    failed: "failed",
    /** The command was cancelled. */
    cancelled: "cancelled",
  }),
  /** The command's exit code. */
  exitCode: z.number().int(),
  /** The captured standard output, cut at `maximumStreamBytes`. */
  stdout: z.string(),
  /** The captured standard error, cut at `maximumStreamBytes`. */
  stderr: z.string(),
  /** `false` when both streams are whole, else one entry per cut stream. */
  truncated: z.union([z.literal(false), z.array(execTruncationSchema).min(1)]),
});
/** One long-running container process owned by this Computer. */
const processIds = defineIdFamily({
  family: "computer-process",
  version: 1,
  kinds: { process: { prefix: "computer_process" } },
}).process;
/** Accepts the durable id of one started process. */
export const computerProcessIdSchema = z.lazy(() =>
  z.string().refine((value) => processIds.is(value)),
);
/** A process id that passed `computerProcessIdSchema`. */
export type ComputerProcessId = z.output<typeof computerProcessIdSchema>;
/** At most this many processes may be running in one host scope at once. */
export const maximumRunningProcesses = 16;
/** At most this many process records, running or exited, are kept per host scope. */
export const maximumProcessRecords = 64;

/** Mint the durable identity of one started process. */
export function mintComputerProcessId(): ComputerProcessId {
  return processIds.generate();
}

/** The host's request to start one long-running process. */
export const processStartInputSchema = z.strictObject({
  /**
   * The host's replay key. Repeating it within the same scope names the same
   * process.
   */
  requestId: z.string().min(1).max(256),
  /**
   * The authority the request id belongs to, so ids from different callers do
   * not collide.
   */
  requestScope: z.string().min(1).max(512),
  /**
   * Container port the process serves. It is admitted for preview when given.
   */
  port: computerPortSchema.optional(),
  /** The shell command to run. */
  command: z.string().min(1).max(maximumCommandCharacters),
  /** The directory to run in. The Computer's default when omitted. */
  cwd: pathSchema.optional(),
});
/** Model input excludes the host's replay identity and authority scope. */
export const processStartToolInputSchema = processStartInputSchema.omit({
  requestId: true,
  requestScope: true,
});

/** A trusted App host binds replay identity to its admitted installation and caller. */
export function installationProcessScope(
  installation: string,
  method: string,
  actor: Readonly<{ kind: "member" | "agent" | "team-key"; id: string }>,
): string {
  return processStartInputSchema.shape.requestScope.parse(
    `installation:${JSON.stringify([installation, method, `${actor.kind}:${actor.id}`])}`,
  );
}

/** Names one started process. */
export const processIdInputSchema = z.strictObject({
  /** The process to act on. */
  id: computerProcessIdSchema,
});
/**
 * `running`: computerd still reports the execution live. `exited`: it ended;
 * `exitCode` is null when the runtime that ran it was replaced or its record
 * expired before the exit code was observed. `uncertain`: the Computer could
 * not reach its container to check, so neither is claimed.
 */
export const computerProcessStateSchema = z.enum({
  /** computerd still reports the execution live. */
  running: "running",
  /** The execution ended. */
  exited: "exited",
  /** The Computer could not reach its container to check. */
  uncertain: "uncertain",
});
/**
 * `synced`: the drain that recorded this exit read all the way to EOF,
 * which is also the read that runs computerd's post-command pull.
 * `pending`: that drain gave up waiting at its own deadline (a
 * backgrounded child, for example `node server.js &`, can hold the
 * transport open long after its parent exits) -- a background
 * continuation keeps watching and upgrades this row to `synced` once it
 * reaches that real EOF, so `pending` rows stay updatable. `unknown`:
 * this exit was recorded with no pull evidence at all (a replaced
 * runtime, an expired record, or any other exit path that never drained
 * for one). Never claim `synced` without the specific evidence for this
 * exit; default to `unknown`, not `synced`.
 */
export const computerProcessSyncSchema = z.enum({
  /** The drain that recorded the exit read to the end of the stream. */
  synced: "synced",
  /** The drain gave up at its deadline. A background watcher upgrades it to synced. */
  pending: "pending",
  /** The exit was recorded with no pull evidence. */
  unknown: "unknown",
});
/** A value of `computerProcessSyncSchema`. */
export type ComputerProcessSync = z.output<typeof computerProcessSyncSchema>;
/** One started process, as the Computer reports it. */
export const computerProcessSchema = z.strictObject({
  /** The process's durable id. */
  id: computerProcessIdSchema,
  /** The preview port the process serves, or null. */
  port: computerPortSchema.nullable(),
  /** The command the process runs. */
  command: z.string(),
  /** The directory it was started in, or null for the default. */
  cwd: z.string().nullable(),
  /** Whether the process is running, has exited or cannot be checked. */
  state: computerProcessStateSchema,
  /** Exit code, or null while running or when it was never observed. */
  exitCode: z.number().int().nullable(),
  /**
   * Whether the exit was recorded with evidence that the Computer's files were
   * synchronized.
   */
  sync: computerProcessSyncSchema,
  /** When the Computer recorded the process as started. */
  startedAt: z.number().int(),
  /** When the Computer recorded the process as ended, or null while it runs. */
  endedAt: z.number().int().nullable(),
  /**
   * Why the Computer ended the process itself: "idle-sleep" means the Computer
   * went to sleep after sitting idle and its running commands stopped with it
   * (Keep awake prevents this). Null for any other exit and while it runs.
   */
  endedReason: z.literal("idle-sleep").nullable(),
});
/** One started process, as the Computer reports it. */
export type ComputerProcess = z.output<typeof computerProcessSchema>;
/** The processes started on this Computer. */
export const processListOutputSchema = z.strictObject({
  /** Process records, at most `maximumProcessRecords`. */
  processes: z.array(computerProcessSchema).max(maximumProcessRecords),
});
/** The most output lines one process-logs reply carries. */
export const maximumProcessLogLines = 200;
/** The most characters one retained output line keeps. */
export const maximumProcessLogLineCharacters = 2_000;
/** Asks for the retained tail of one process's output. */
export const processLogsInputSchema = z.strictObject({
  /** The process to read. */
  id: computerProcessIdSchema,
  /** The most recent lines wanted; `maximumProcessLogLines` when omitted. */
  lines: z.number().int().min(1).max(maximumProcessLogLines).optional(),
});
/** The last output lines a process wrote, with its record for state and exit code. */
export const processLogsOutputSchema = z.strictObject({
  /** The process record: `state` and `exitCode` say whether it finished. */
  process: computerProcessSchema,
  /** Most recent stdout and stderr lines, oldest first. */
  lines: z
    .array(z.string().max(maximumProcessLogLineCharacters))
    .max(maximumProcessLogLines),
  /** True when older output was dropped to stay within the retained bound. */
  truncated: z.boolean(),
});
/** Longest one `wait_process` call blocks; the caller asks again to keep waiting. */
export const maximumProcessWaitMs = 600_000;
/** Asks to wait for one process to exit, up to a bound. */
export const processWaitInputSchema = z.strictObject({
  /** The process to wait for. */
  id: computerProcessIdSchema,
  /** How long to wait, in milliseconds; thirty seconds when omitted. */
  timeoutMs: z.number().int().min(1).max(maximumProcessWaitMs).default(30_000),
});
/** What a wait found: the process record and its retained output tail. */
export const processWaitOutputSchema = processLogsOutputSchema.extend({
  /** True when the wait ended at its bound with the process still running. */
  timedOut: z.boolean(),
});
/** The reply to a request to stop a process. */
export const processKillOutputSchema = z.lazy(() =>
  z.strictObject({
    /** The process record after the request. */
    process: computerProcessSchema,
    /**
     * Whether a stop signal was sent. False when the process was not running or
     * could not be signalled.
     */
    signalled: z.boolean(),
  }),
);

/** No process with this id was started on this Computer. */
export class ComputerProcessNotFoundError extends Error {
  constructor(id: string) {
    super(`Computer process not found: ${id}`);
    this.name = "ComputerProcessNotFoundError";
  }
}

/** Every process slot is occupied by a running process. */
export class ComputerProcessLimitError extends Error {
  constructor() {
    super(
      `Computer process scope can run at most ${String(maximumRunningProcesses)} processes`,
    );
    this.name = "ComputerProcessLimitError";
  }
}
/** The model's command input. */
export type ComputerExecInput = z.output<typeof execInputSchema>;
/** The host's command request: the model's input plus the host's request id. */
export type ComputerExecRequest = z.output<typeof execRequestSchema>;
/** What a finished command left behind. */
export type ComputerExecOutput = z.output<typeof execOutputSchema>;

/** Host-memory-only native inputs. Never part of a tool, replay row or log. */
export type ComputerExecutionCarriage = Readonly<{
  /** Command-local environment supplied only to this actual native invocation. */
  env?: Readonly<Record<string, string>>;
  /** String or byte input supplied to the same native invocation's stdin. */
  stdin?: string | Uint8Array;
}>;

/** Non-secret identity of the actual native invocation, not its credential. */
export type ComputerExecutionInvocation = Readonly<{
  /** Stable public native identity, reused on replay without another dispatch. */
  id: string;
  /** The existing admission owner for this command or managed process. */
  kind: "exec" | "process";
}>;

/** Authority closure is distinct from asserting a native exit code. */
export type ComputerExecutionCloseReason =
  "refused_start" | "native_exit" | "unknown" | "reconstructed";

/**
 * The resource host owns cargo meaning and issuance. Computer owns NEW/replay,
 * dispatch and actual native liveness. Only non-secret context is durable;
 * hooks and carriage stay in host memory.
 */
export type ComputerExecutionHostHooks = Readonly<{
  /** Open host authority after NEW admission, immediately before native dispatch. */
  open(
    invocation: ComputerExecutionInvocation,
    context: ComputerValue,
  ): Promise<ComputerExecutionCarriage>;
  /** Renew from a caller observation only after actual native liveness is proven. */
  renew(
    invocation: ComputerExecutionInvocation,
    context: ComputerValue,
  ): Promise<void>;
  /** Release host authority after Computer durably records its closure reason. */
  close(
    invocation: ComputerExecutionInvocation,
    context: ComputerValue,
    reason: ComputerExecutionCloseReason,
  ): Promise<void>;
}>;

/** Protected host seam only. Public command/process parsers do not accept cargo. */
export type ComputerExecutionHostPort = Readonly<{
  /** The trusted host's in-memory hooks, absent when no such host is attached. */
  executionHooks(): ComputerExecutionHostHooks | undefined;
  /** Observe the selected native invocation without consuming its output reader. */
  executionIsLive(invocationId: string): Promise<boolean>;
  /** Admit a command with optional non-secret context supplied by the trusted host. */
  executeOperationAfterAcceptance(
    input: ComputerExecRequest,
    accept: () => void,
    kind: "exec" | "bash" | "hosted",
    budget?: ComputerExecutionBudget,
    signal?: AbortSignal,
    executionContext?: ComputerValue,
  ): Promise<ComputerOperationResult>;
  /** Admit or replay a managed process without accepting public credential cargo. */
  startProcessAfterAcceptance(
    input: ComputerValue,
    accept: () => void,
    executionContext?: ComputerValue,
  ): Promise<ComputerProcess>;
  /** Dispatch an ordinary capability while preserving the trusted host's context. */
  callAfterAcceptance(
    capabilityId: ComputerValue,
    input: ComputerValue,
    accept: () => void,
    executionContext?: ComputerValue,
  ): Promise<ComputerValue>;
}>;

/**
 * Where one command invocation stands: accepted, running, succeeded, failed,
 * unknown (the outcome cannot be established, because the Computer restarted
 * mid-command, the runtime lost the result of a command it may have started,
 * or the id has no record yet is still inside the admission window) or expired (no record, and older than the admission window).
 */
export const computerOperationStatusSchema = z.enum({
  /** The request id is recorded and the command has not started. */
  accepted: "accepted",
  /** The command is running. */
  running: "running",
  /** The command completed. */
  succeeded: "succeeded",
  /** The command ended without completing. */
  failed: "failed",
  /**
   * The outcome cannot be established: the Computer restarted mid-command, or
   * the id has no record yet is still inside the admission window.
   */
  unknown: "unknown",
  /** The id has no record and is older than the admission window. */
  expired: "expired",
});
/** Durable operation status returned to the host that owns the request ID. */
export const computerOperationResultSchema = z.strictObject({
  /** The host's id for this invocation. */
  requestId: computerRequestIdSchema,
  /** Where the invocation stands. */
  status: computerOperationStatusSchema,
  /** The command's output once known and still retained, otherwise null. */
  output: execOutputSchema.nullable(),
  /**
   * Why the outcome is unknown. The cause is stored with the record, so a
   * replay of the same id returns it until the record's output expires.
   */
  cause: z.string().exactOptional(),
});
/**
 * The durable status of one command invocation, for the host that owns its
 * request id.
 */
export type ComputerOperationResult = z.output<
  typeof computerOperationResultSchema
>;
/** Model-facing command result: the durable status without the host's ID. */
export const computerToolResultSchema = computerOperationResultSchema.omit({
  requestId: true,
});
/** The status of one command invocation without the host's request id. */
export type ComputerToolResult = z.output<typeof computerToolResultSchema>;

/** Project one host operation result onto the model-facing tool result. */
export function computerToolResult(
  result: ComputerOperationResult,
): ComputerToolResult {
  const projected = { status: result.status, output: result.output };
  if (result.cause === undefined)
    return computerToolResultSchema.parse(projected);
  return computerToolResultSchema.parse({ ...projected, cause: result.cause });
}

/** Public operation vocabulary; transport adapters map these to routes. */
export const computerOperationSchema = z.enum({
  /** Read one whole file as text. */
  "files.read": "files.read",
  /** Read a window of bytes from one file. */
  "files.readBytes": "files.readBytes",
  /** Write one file as text. */
  "files.write": "files.write",
  /** Write one file from binary bytes. */
  "files.writeBytes": "files.writeBytes",
  /** List one page of a directory. */
  "files.list": "files.list",
  /** Find paths that match a glob. */
  "files.glob": "files.glob",
  /** Search file contents. */
  "files.grep": "files.grep",
  /** Replace one piece of text in a file. */
  "files.edit": "files.edit",
  /** Apply a patch to files. */
  "files.patch": "files.patch",
  /** Move or rename one file or directory. */
  "files.move": "files.move",
  /** Delete one file. */
  "files.remove": "files.remove",
  /** Create a directory. */
  mkdir: "mkdir",
  /** Run a command in the Computer's container. */
  bash: "bash",
  /** Run a command in the Computer's lightweight Worker shell. */
  exec: "exec",
});
/** One public operation name. */
export type ComputerOperation = z.output<typeof computerOperationSchema>;

/** A request to replace a file's contents if they still match. */
export type ComputerFileReplacement = z.output<typeof replaceInputSchema>;
/** The reply to a committed replacement. */
export type ComputerFileReplacementResult = z.output<
  typeof replaceOutputSchema
>;

/** The expected file contents no longer match at atomic replacement. */
export class ComputerFileConflict extends Error {
  constructor() {
    super("Files edit conflict: contents changed before replacement");
    this.name = "ComputerFileConflict";
  }
}

/** A create-only write found something already at its path and wrote nothing. */
export class ComputerFileExistsError extends Error {
  constructor(
    /** The path that is taken. */
    readonly path: string,
  ) {
    super(`Files write refused: already exists: ${path}`);
    this.name = "ComputerFileExistsError";
  }
}

/** Why the Computer's file store refused a write. */
export type ComputerFileWriteRefusal =
  "read_only" | "storage_full" | "unsynced";

const writeRefusalText = {
  read_only: "that folder is read-only",
  storage_full: "the Computer's storage is full",
  unsynced:
    "a machine attached to this Computer is offline, so saving could overwrite its newer changes",
} satisfies Record<ComputerFileWriteRefusal, string>;

/** The file store refused a write and nothing changed. */
export class ComputerFileWriteError extends Error {
  constructor(
    /**
     * `read_only`: the path is in a folder that cannot be changed.
     * `storage_full`: the Computer has no room left for the content.
     * `unsynced`: a write that must not replace newer content could not
     * see what an attached machine holds (it is offline, or its changes
     * could not be read).
     */
    readonly reason: ComputerFileWriteRefusal,
    options?: ErrorOptions & {
      /** With `unsynced`: the offline machine's label, when it has one. */
      machine?: string;
    },
  ) {
    super(writeRefusalText[reason], options);
    this.name = "ComputerFileWriteError";
    this.machine = options?.machine;
  }

  /** With `unsynced`: the offline machine's label, when it has one. */
  readonly machine: string | undefined;
}

const computerFileWriteErrorSchema = z.lazy(() =>
  z.object({
    name: z.literal("ComputerFileWriteError"),
    reason: z.enum(["read_only", "storage_full", "unsynced"]),
    machine: z.string().min(1).max(256).optional(),
  }),
);

/** How every Computer host answers a write its file store refused. */
export type ComputerFileWriteRefusalReply = Readonly<{
  /** The HTTP status. */
  status: 400;
  /** The JSON body. */
  body: Readonly<{
    /** The closed reason, for a program. */
    error: ComputerFileWriteRefusal;
    /** The same reason in plain words, for an Agent. */
    reason: string;
    /** With `unsynced`: the offline machine's label, when it has one. */
    machine?: string;
  }>;
}>;

/**
 * The HTTP status and body every Computer host answers a refused write with,
 * or null when `cause` is not one. It reads the error's fields, not its class:
 * Workers RPC keeps the name and fields but not the class.
 */
export function computerFileWriteRefusalReply(
  cause: unknown,
): ComputerFileWriteRefusalReply | null {
  const refused = computerFileWriteErrorSchema.safeParse(cause);
  if (!refused.success) return null;
  const { reason, machine } = refused.data;
  const body = { error: reason, reason: writeRefusalText[reason] };
  return machine === undefined
    ? { status: 400, body }
    : { status: 400, body: { ...body, machine } };
}

/** A byte window starts beyond the current file extent. */
export class ComputerFileRangeError extends Error {
  constructor(
    /** The file's current size in bytes. */
    readonly size: number,
  ) {
    super("Byte offset exceeds file size");
    this.name = "ComputerFileRangeError";
  }
}

/** A file that did not fully arrive, so nothing was written. */
export class ComputerFileUploadError extends Error {
  constructor(
    /**
     * `stalled`: the sender went quiet or took too long. `busy`: the
     * Computer already holds as much arriving content as it can.
     */
    readonly reason: "stalled" | "busy",
  ) {
    super(
      reason === "stalled"
        ? "The upload stopped arriving. Send the file again."
        : "The Computer is taking other uploads. Try again in a moment.",
    );
    this.name = "ComputerFileUploadError";
  }
}

/** The requested file bytes exceed the admitted read bound. */
export class ComputerFileTooLargeError extends Error {
  constructor(message = "File exceeds the Computer read bound") {
    super(message);
    this.name = "ComputerFileTooLargeError";
  }
}

function capability(
  id: string,
  kind: string,
  description: string,
  input: z.ZodType,
  output: z.ZodType,
) {
  const parameters = structuredClone(z.toJSONSchema(input, { io: "input" }));
  const result = structuredClone(z.toJSONSchema(output));
  return computerValueSchema.parse({
    id,
    name: id,
    kind,
    description,
    parameters,
    output: result,
  });
}

let capabilities: z.output<typeof computerCapabilitiesSchema> | undefined;

/**
 * The operations every Computer advertises; static, so hosts can describe them
 * without a call. Built on first read: deriving JSON Schema for every operation
 * is real work that a Worker should not pay at startup.
 */
export function computerCapabilities(): z.output<
  typeof computerCapabilitiesSchema
> {
  capabilities ??= computerCapabilitiesSchema.parse([
    capability(
      "read",
      "fileStore",
      "Read one bounded UTF-8 file from this Computer.",
      readInputSchema,
      readOutputSchema,
    ),
    capability(
      "list",
      "fileStore",
      "List one bounded page of a directory on this Computer.",
      listInputSchema,
      listOutputSchema,
    ),
    capability(
      "mkdir",
      "fileStore",
      "Create a directory on this Computer.",
      mkdirInputSchema,
      mkdirOutputSchema,
    ),
    capability(
      "write",
      "fileStore",
      "Write one bounded UTF-8 file without creating its parent directory.",
      writeInputSchema,
      writeOutputSchema,
    ),
    capability(
      "move",
      "fileStore",
      "Move or rename one file or directory on this Computer. Refused if the destination already exists or a directory would move into itself.",
      moveInputSchema,
      moveOutputSchema,
    ),
    capability(
      "bash",
      "runtime",
      "Run one bounded shell command in this Computer's Linux container, with node, npm and the programs installed there.",
      advertisedExecInputSchema,
      computerToolResultSchema,
    ),
    capability(
      "exec",
      "runtime",
      "Run one bounded command in a lightweight Worker shell over this Computer's files. It has no node, npm or installed programs; use bash to run programs.",
      advertisedExecInputSchema,
      computerToolResultSchema,
    ),
    capability(
      "start_process",
      "runtime",
      "Start one command detached in this Computer's container, such as a dev server or a build longer than ten minutes. It has no run-time limit but lives only while the Computer is awake. Returns its durable process id; read output with process_logs, wait with wait_process, stop with kill_process.",
      processStartToolInputSchema,
      computerProcessSchema,
    ),
    capability(
      "process_logs",
      "runtime",
      "Read the retained tail of one started process's output, with its state and exit code. Output is kept after the process stops.",
      processLogsInputSchema,
      processLogsOutputSchema,
    ),
    capability(
      "wait_process",
      "runtime",
      "Wait up to timeoutMs for one started process to exit, then return its state, exit code and output tail; timedOut is true if it is still running, so call again to keep waiting.",
      processWaitInputSchema,
      processWaitOutputSchema,
    ),
    capability(
      "list_processes",
      "runtime",
      "List this Computer's started processes as running, exited or uncertain.",
      z.strictObject({}),
      processListOutputSchema,
    ),
    capability(
      "kill_process",
      "runtime",
      "Send SIGTERM to one running process on this Computer.",
      processIdInputSchema,
      processKillOutputSchema,
    ),
  ]);
  return capabilities;
}

/** At most this many declared services per Computer. */
export const maximumComputerServices = 16;
/** Most environment entries one service declares. */
export const maximumServiceEnvEntries = 32;
/** A lower-case label, unique per Computer, at most 32 characters. */
export const computerServiceNameSchema = z
  .string()
  .regex(/^[a-z][a-z0-9-]{0,31}$/u);
/**
 * A program a person or Agent declared once; the Computer starts it on every
 * wake and restarts it when it exits. Environment values are plain text: a
 * service never receives a grant, token or key.
 */
export const computerServiceDeclarationSchema = z.strictObject({
  /** The service's name, unique per Computer. */
  name: computerServiceNameSchema,
  /** The shell command that runs the service. */
  command: z.string().min(1).max(maximumCommandCharacters),
  /** The directory to run in; the Workspace root when omitted. */
  cwd: pathSchema.optional(),
  /** The container port the service serves, admitted for preview like a process port. */
  port: computerPortSchema.optional(),
  /** Plain, non-secret environment values. */
  env: z
    .record(
      z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/u),
      z.string().max(4_096),
    )
    .refine(
      (env) => Object.keys(env).length <= maximumServiceEnvEntries,
      `A service declares at most ${String(maximumServiceEnvEntries)} environment entries`,
    )
    .optional(),
});
/** One declared service as the Computer stores it. */
export const computerServiceSchema = computerServiceDeclarationSchema.extend({
  /** False means declared but stopped: it is not started on wake. */
  enabled: z.boolean(),
  /** Who declared or last changed it, as `owner:<id>` or `agent:<id>`. */
  declaredBy: z.string().min(1).max(512),
  /** When it was last declared, in milliseconds since the epoch. */
  declaredAt: z.number().int().nonnegative(),
  /** Counts declarations of this name, starting at one. */
  revision: z.number().int().positive(),
});
/** This Computer already declares the maximum number of services. */
export class ComputerServiceLimitError extends Error {
  constructor() {
    super(
      `Computer can declare at most ${String(maximumComputerServices)} services`,
    );
    this.name = "ComputerServiceLimitError";
  }
}
/** No service of this name is declared on this Computer. */
export class ComputerServiceNotFoundError extends Error {
  constructor(name: string) {
    super(`Computer has no service named ${name}`);
    this.name = "ComputerServiceNotFoundError";
  }
}

/** Whether a declared service is running now; `asleep` means the Computer is. */
export const computerServiceStateSchema = z.enum({
  /** The supervisor reports the service running. */
  up: "up",
  /** It exited and the supervisor is about to start it again. */
  restarting: "restarting",
  /** It is stopped, declared but not running. */
  down: "down",
  /** The Computer is asleep, so nothing is running. */
  asleep: "asleep",
});
/** A service's live status, read on demand from the supervisor and never stored. */
export const computerServiceStatusSchema = z.strictObject({
  /** Whether the service is running now. */
  state: computerServiceStateSchema,
  /** The service's process id while it is up. */
  pid: z.number().int().positive().optional(),
  /** Seconds in this state, when the supervisor reported it. */
  seconds: z.number().int().nonnegative().optional(),
});
/** A declared service with its live status, as the tools and routes list it. */
export const computerServiceViewSchema = computerServiceSchema.extend({
  /** Its live status. */
  status: computerServiceStatusSchema,
});
/** Names one declared service. */
export const serviceNameInputSchema = z.strictObject({
  /** The service to act on. */
  name: computerServiceNameSchema,
});
/** Asks for the retained tail of one service's output. */
export const serviceLogsInputSchema = serviceNameInputSchema.extend({
  /** How many of the newest lines; the most the Computer keeps when omitted. */
  lines: z.number().int().min(1).max(maximumProcessLogLines).optional(),
});
/** The newest lines one service wrote, oldest first. */
export const serviceLogsOutputSchema = z.strictObject({
  /** The service the lines belong to. */
  name: computerServiceNameSchema,
  /** The lines, oldest first. */
  lines: z
    .array(z.string().max(maximumProcessLogLineCharacters))
    .max(maximumProcessLogLines),
  /** True when older lines were cut. */
  truncated: z.boolean(),
});
/** Every declared service on this Computer, by name. */
export const serviceListOutputSchema = z.strictObject({
  /** The declared services by name. */
  services: z.array(computerServiceViewSchema).max(maximumComputerServices),
});
const notStoppedReasons = {
  /** The running Computer could not be reached. */
  unreachable: "unreachable",
  /** The service manager refused to stop it. */
  refused: "refused",
  /** The service manager could not find it. */
  missing: "missing",
  /** The service manager did not answer in time. */
  timeout: "timeout",
  /** It kept running after being killed. */
  stuck: "stuck",
  /** A fault of the host's own. */
  other: "other",
} as const;
/** A declaration was removed. */
export const serviceRemoveOutputSchema = z.strictObject({
  /** The service that was removed. */
  name: computerServiceNameSchema,
  /** Always true: a removal either happens or is refused. */
  removed: z.literal(true),
  /**
   * Present when the running Computer could not apply the removal. The service
   * is off the list, but its running copy may keep running, or restart, until
   * the Computer next restarts.
   */
  notStopped: z
    .strictObject({
      /** Why it could not be stopped; a closed set, never command output. */
      reason: z.enum(notStoppedReasons),
      /** The host's incident reference for its own log, when it keeps one. */
      ref: z.string().min(1).max(128).optional(),
    })
    .optional(),
});

let serviceCapabilities:
  z.output<typeof computerCapabilitiesSchema> | undefined;

/**
 * The Agent tools for declared services. A host advertises them only when it
 * serves them, so they are not part of {@link computerCapabilities}.
 */
export function computerServiceCapabilities(): z.output<
  typeof computerCapabilitiesSchema
> {
  serviceCapabilities ??= computerCapabilitiesSchema.parse([
    capability(
      "declare_service",
      "runtime",
      "Declare one program this Computer runs for you, such as a web server: it starts now if the Computer is awake, starts again on every wake, and restarts if it exits. Run it in the foreground: a command that ends in & does not work. After a stop or a change it has 10 seconds to finish before it is killed. Declaring a name again replaces it. Environment values are plain text, never secrets. Use start_process for one-off work.",
      computerServiceDeclarationSchema,
      computerServiceViewSchema,
    ),
    capability(
      "list_services",
      "runtime",
      "List this Computer's declared services with their live status: up, restarting, down, or asleep when the Computer is asleep.",
      z.strictObject({}),
      serviceListOutputSchema,
    ),
    capability(
      "service_logs",
      "runtime",
      "Read the newest lines one declared service wrote, oldest first. Output is kept while the Computer is awake.",
      serviceLogsInputSchema,
      serviceLogsOutputSchema,
    ),
    capability(
      "stop_service",
      "runtime",
      "Stop one declared service and keep it declared: it is not started on wake until start_service.",
      serviceNameInputSchema,
      computerServiceViewSchema,
    ),
    capability(
      "start_service",
      "runtime",
      "Start one declared service that was stopped; it runs on every wake again.",
      serviceNameInputSchema,
      computerServiceViewSchema,
    ),
    capability(
      "restart_service",
      "runtime",
      "Restart one declared service now, starting it if it was stopped.",
      serviceNameInputSchema,
      computerServiceViewSchema,
    ),
    capability(
      "remove_service",
      "runtime",
      "Stop one declared service and forget it, releasing its port. If the answer has notStopped, it could not be stopped: its running copy may keep running or restart until the Computer next restarts.",
      serviceNameInputSchema,
      serviceRemoveOutputSchema,
    ),
  ]);
  return serviceCapabilities;
}

export * from "./git-changes.js";

/**
 * The changes one finished `gitChangesCommand` printed, or undefined when the
 * command did not complete. Every host reads its reply through this.
 */
export function readGitChanges(
  output: ComputerExecOutput | null,
  path: string,
): GitChangesOutput | undefined {
  if (output?.status !== "completed") return undefined;
  const truncated = output.truncated !== false;
  return decodeGitChanges(
    truncated
      ? output.stdout.replace(execTruncationMarkerPattern, "")
      : output.stdout,
    { path, truncated },
  );
}
