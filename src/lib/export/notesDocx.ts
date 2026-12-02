import {
  CommentRangeEnd,
  CommentRangeStart,
  CommentReference,
  Document,
  HeadingLevel,
  Packer,
  Paragraph,
  TextRun,
  type ParagraphChild,
} from "docx";
import { byPosition, noteLines, NOTE_AUTHOR, NOTE_INITIALS, type NoteFlag } from "@/lib/export/noteContent";

/**
 * Builds a .docx from the checked document's extracted text, with each flag as a Word comment
 * on the flagged passage. Used when there's no original .docx to annotate (PDF uploads, pasted
 * text, and checks run before originals were kept), so original formatting isn't carried over.
 */
export async function buildNotesDocx({
  documentName,
  clientName,
  paragraphs,
  flags,
}: {
  documentName: string;
  clientName: string;
  paragraphs: string[];
  flags: NoteFlag[];
}): Promise<Buffer> {
  const date = new Date();
  const comments: {
    id: number;
    author: string;
    initials: string;
    date: Date;
    children: Paragraph[];
  }[] = [];

  // Group flags by paragraph. The comment id is the flag's position in `comments`.
  const byParagraph = new Map<number, { id: number; start: number; end: number }[]>();
  const ordered = [...flags].sort(byPosition);
  for (const flag of ordered) {
    const { paragraphIndex } = flag.location;
    const text = paragraphs[paragraphIndex];
    if (text === undefined) continue;
    const start = Math.max(0, Math.min(flag.location.startOffset, text.length));
    const end = Math.max(start, Math.min(flag.location.endOffset, text.length));

    const id = comments.length;
    const children = noteLines(flag).map(
      (line) => new Paragraph({ children: [new TextRun({ text: line.text, bold: line.bold, italics: line.italics })] })
    );
    comments.push({ id, author: NOTE_AUTHOR, initials: NOTE_INITIALS, date, children });

    const list = byParagraph.get(paragraphIndex) ?? [];
    list.push({ id, start, end });
    byParagraph.set(paragraphIndex, list);
  }

  const body: Paragraph[] = [
    new Paragraph({ heading: HeadingLevel.TITLE, children: [new TextRun(documentName)] }),
    new Paragraph({
      children: [
        new TextRun({
          text: `Reviewed against ${clientName} — ${comments.length} note${comments.length === 1 ? "" : "s"}`,
          italics: true,
          color: "666666",
        }),
      ],
      spacing: { after: 300 },
    }),
  ];

  paragraphs.forEach((text, index) => {
    const anchors = byParagraph.get(index) ?? [];
    if (anchors.length === 0) {
      body.push(new Paragraph({ children: [new TextRun(text)], spacing: { after: 160 } }));
      return;
    }

    // Split the paragraph at every comment boundary so ranges can overlap or nest
    // (Word allows that) without any flag losing its anchor.
    const cuts = Array.from(new Set([0, text.length, ...anchors.flatMap((a) => [a.start, a.end])])).sort(
      (a, b) => a - b
    );
    const children: ParagraphChild[] = [];
    for (let i = 0; i < cuts.length; i++) {
      const pos = cuts[i];
      for (const a of anchors) {
        if (a.end === pos) {
          children.push(new CommentRangeEnd(a.id));
          children.push(new TextRun({ children: [new CommentReference(a.id)] }));
        }
      }
      for (const a of anchors) {
        if (a.start === pos) children.push(new CommentRangeStart(a.id));
      }
      const next = cuts[i + 1];
      if (next !== undefined && next > pos) {
        const insideAny = anchors.some((a) => a.start <= pos && a.end >= next);
        children.push(new TextRun({ text: text.slice(pos, next), highlight: insideAny ? "yellow" : undefined }));
      }
    }
    body.push(new Paragraph({ children, spacing: { after: 160 } }));
  });

  const doc = new Document({
    creator: NOTE_AUTHOR,
    title: `${documentName} — review notes`,
    comments: { children: comments },
    sections: [{ properties: { page: { size: { width: 12240, height: 15840 } } }, children: body }],
  });
  return Packer.toBuffer(doc);
}
