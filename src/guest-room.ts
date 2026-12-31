import { z } from "zod";

/** Announced by the running guest only after the conversation door is ready. */
export const conversationUserCapability = "conversation-user-v1";

/** Optional host deadline that may shorten, never extend, pre-dispatch preparation. */
export const conversationPreparationDeadlineHeader = "x-fungi-guest-prepare-by";

/** The owner-facing refusal; never fall back to ordinary exec or Files. */
export const conversationUserUnsupportedMessage =
  "This Computer needs an update before outsiders can use tools.";

/** Fixed runtime ceilings, enforced outside the unprivileged user process. */
export const conversationUserLimits = Object.freeze({
  /** Maximum processes in one private room. */
  processes: 32,
  /** Per-room memory ceiling in bytes. */
  memoryBytes: 256 * 1024 * 1024,
  /** Per-room private writable tmpfs ceiling in bytes. */
  writableBytes: 64 * 1024 * 1024,
  /** Maximum duration of one command in milliseconds. */
  runTimeMs: 60_000,
  /** Combined stdout/stderr ceiling after conversion to UTF-8 text. */
  outputBytes: 256 * 1024,
  /** Maximum decoded standard-input bytes for one command. */
  stdinBytes: 256 * 1024,
  /** Maximum UTF-8 bytes in one command. */
  commandBytes: 64 * 1024,
  /** Maximum image data allowance in bytes. */
  imageBytes: 190 * 1024,
  /** Maximum room ceiling; a smaller machine may admit fewer. */
  rooms: 8,
  /** Idle time in milliseconds before a room is removed. */
  idleMs: 35 * 60_000,
  /** No addressable network, including loopback and DNS. */
  network: "none" as const,
});

const utf8 = new TextEncoder();
const identity = z
  .string()
  .min(1)
  .max(128)
  .refine((value) => utf8.encode(value).byteLength <= 128);
const common = {
  /** Version of this closed wire contract. */
  version: z.literal(1),
  /** Opaque transport correlation identity, never a replay-cache key. */
  requestId: identity,
  /** Host-attested conversation identity, not a filesystem path. */
  sessionId: identity,
  /** Rising generation that fences off earlier private rooms. */
  generation: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  /** Positive work identity; finish applies only to its own turn. */
  turn: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
};

/** Host-attested work identity; neither UID nor Computer selection is input. */
export const conversationRunInputSchema = z.discriminatedUnion("action", [
  z.strictObject({
    ...common,
    /** Run a command, finish a turn, or close this room. */
    action: z.literal("run"),
    /** Nonempty command text, bounded in UTF-8 bytes and excluding NUL. */
    command: z
      .string()
      .min(1)
      .max(conversationUserLimits.commandBytes)
      .refine((value) => !value.includes("\0"))
      .refine(
        (value) =>
          utf8.encode(value).byteLength <= conversationUserLimits.commandBytes,
      ),
    /** Optional base64 standard input with a bounded decoded size. */
    stdin: z
      .base64()
      .max(4 * Math.ceil(conversationUserLimits.stdinBytes / 3))
      .pipe(
        z
          .string()
          .refine(
            (value) => atob(value).length <= conversationUserLimits.stdinBytes,
          ),
      )
      .optional(),
  }),
  z.strictObject({
    ...common,
    /** Finish only the identified turn, retaining this room. */
    action: z.literal("finish"),
  }),
  z.strictObject({
    ...common,
    /** Close this room generation and end its processes. */
    action: z.literal("close"),
  }),
]);

/** A request to the authenticated Computer.conversationRun / POST /guest-room. */
export type ConversationRunInput = z.infer<typeof conversationRunInputSchema>;

/** Closed failures of the versioned door; notes are not in the first version. */
export const conversationRunRefusalSchema = z.strictObject({
  /** Discriminant identifying the result, acknowledgement or refusal. */
  kind: z.literal("refused"),
  /** Closed reason why the requested work was refused. */
  code: z.enum({
    /** This running Computer has no supported conversation door. */
    unsupported: "unsupported",
    /** The input or requested authority is not allowed. */
    denied: "denied",
    /** This room generation or turn has ended. */
    closed: "closed",
    /** Other live work conflicts with this request. */
    conflict: "conflict",
    /** Bounded room admission or resources are exhausted. */
    limit: "limit",
    /** Preparation expired before the host dispatched any guest command. */
    preparing: "preparing",
    /** The supervisor or requested room cannot safely answer. */
    unavailable: "unavailable",
  }),
});

/** Output is bounded after UTF-8 conversion, including replacement characters. */
export function boundConversationOutput(stdout: string, stderr: string) {
  const out = utf8.encode(stdout);
  const err = utf8.encode(stderr);
  const decodePrefix = (bytes: Uint8Array, budget: number) =>
    new TextDecoder("utf-8", { ignoreBOM: true }).decode(
      bytes.subarray(0, budget),
      { stream: true },
    );
  const shownOut = decodePrefix(out, conversationUserLimits.outputBytes);
  const remaining =
    conversationUserLimits.outputBytes - utf8.encode(shownOut).byteLength;
  return {
    /** Decoded standard output within the combined byte ceiling. */
    stdout: shownOut,
    /** Decoded standard error within the byte budget left by stdout. */
    stderr: decodePrefix(err, remaining),
    /** Whether the combined original output exceeded the text byte ceiling. */
    truncated:
      out.byteLength + err.byteLength > conversationUserLimits.outputBytes,
  };
}

/** A bounded command result, lifecycle acknowledgement, or explicit refusal. */
export const conversationRunResultSchema = z.discriminatedUnion("kind", [
  z
    .strictObject({
      /** Discriminant identifying the result, acknowledgement or refusal. */
      kind: z.literal("result"),
      /** Integer exit status reported for the command. */
      exitCode: z.number().int(),
      /** Decoded standard output within the combined byte ceiling. */
      stdout: z.string().max(conversationUserLimits.outputBytes),
      /** Decoded standard error within the byte budget left by stdout. */
      stderr: z.string().max(conversationUserLimits.outputBytes),
      /** Whether the combined original output exceeded the text byte ceiling. */
      truncated: z.boolean(),
      /** Whether the command exceeded its run deadline. */
      timedOut: z.boolean(),
      /** Whether this command started in a newly created private room. */
      freshRoom: z.boolean(),
    })
    .refine(
      ({ stdout, stderr }) =>
        utf8.encode(stdout).byteLength + utf8.encode(stderr).byteLength <=
        conversationUserLimits.outputBytes,
    ),
  z.strictObject({
    /** The requested lifecycle operation completed. */
    kind: z.literal("ok"),
  }),
  conversationRunRefusalSchema,
]);

/** The result of one command or idempotent finish/close operation. */
export type ConversationRunResult = z.infer<typeof conversationRunResultSchema>;

/** The one runtime client method; owners' existing file/command methods stay unchanged. */
export type ConversationDoor = Readonly<{
  /** Run host-attested work through the private conversation door. */
  conversationRun: (
    input: ConversationRunInput,
  ) => Promise<ConversationRunResult>;
}>;
