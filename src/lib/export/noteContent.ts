export type NoteFlag = {
  category: string;
  severity: "HARD" | "STYLE";
  status: "PENDING" | "ACCEPTED" | "DISMISSED";
  location: { paragraphIndex: number; startOffset: number; endOffset: number };
  matchedText: string;
  message: string;
  /** The client's own style guide copy behind the rule, when there is one. */
  ruleQuote: string | null;
};

export const NOTE_AUTHOR = "Style Guide Checker";
export const NOTE_INITIALS = "SG";

export type NoteLine = { text: string; bold?: boolean; italics?: boolean };

function categoryLabel(category: string) {
  return category
    .toLowerCase()
    .split("_")
    .map((w) => w[0]?.toUpperCase() + w.slice(1))
    .join(" ");
}

/** The body of one Word comment, shared by both export paths. */
export function noteLines(flag: NoteFlag): NoteLine[] {
  const heading = [
    flag.severity === "HARD" ? "Hard rule" : "Style preference",
    categoryLabel(flag.category),
    ...(flag.status === "ACCEPTED" ? ["Accepted"] : []),
  ].join(" · ");
  const lines: NoteLine[] = [{ text: heading, bold: true }, { text: flag.message }];
  if (flag.ruleQuote) lines.push({ text: `Style guide: “${flag.ruleQuote}”`, italics: true });
  return lines;
}

export function byPosition(a: NoteFlag, b: NoteFlag) {
  return (
    a.location.paragraphIndex - b.location.paragraphIndex || a.location.startOffset - b.location.startOffset
  );
}
