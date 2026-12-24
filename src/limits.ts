/** Most entries one list, glob or grep reply returns in a single page. */
export const maximumListEntries = 256;
/**
 * Most bytes of text one file may hold and still be saved by
 * `replaceInputSchema`, counted as UTF-8. Two of them fit one Workers RPC
 * message in any script. Agent reads and writes keep `maximumFileBytes`.
 */
export const maximumEditableTextBytes = 4 * 1_024 * 1_024;
