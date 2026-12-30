import { defineIdFamily } from "@fungi.computer/cairn/id";

/** The identity of a Team's Computer: `computer_` and 21 base36 characters. */
export const computerIds = defineIdFamily({
  family: "computer",
  version: 1,
  kinds: { computer: { prefix: "computer" } },
});
