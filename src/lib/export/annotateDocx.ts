import JSZip from "jszip";
import { DOMParser, XMLSerializer } from "@xmldom/xmldom";
import { byPosition, noteLines, NOTE_AUTHOR, NOTE_INITIALS, type NoteFlag, type NoteLine } from "@/lib/export/noteContent";

const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const REL_NS = "http://schemas.openxmlformats.org/package/2006/relationships";
const TYPES_NS = "http://schemas.openxmlformats.org/package/2006/content-types";
const COMMENTS_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments";
const COMMENTS_CONTENT_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml";

/** A text-bearing child of a run, and where its text sits within its paragraph. */
type Segment = { run: Element; node: Element; text: string; start: number };
type Line = { paragraph: Element; offset: number; text: string };
type Anchor = { line: Line; start: number; end: number; note: NoteFlag; prefix?: string };

function elementChildren(node: Node): Element[] {
  return Array.from(node.childNodes as unknown as ArrayLike<Node>).filter((n): n is Element => n.nodeType === 1);
}

function isW(el: Element, name: string) {
  return el.namespaceURI === W && el.localName === name;
}

/** The text of one paragraph, read the same way mammoth reads it when the document is checked,
 * so flag offsets line up. Nested paragraphs (text boxes) are handled as their own paragraphs. */
function segmentsOf(paragraph: Element): Segment[] {
  const segments: Segment[] = [];
  let length = 0;
  const walk = (el: Element) => {
    for (const child of elementChildren(el)) {
      // Skip nested paragraphs, tracked deletions, and the legacy duplicate of drawing content.
      if (isW(child, "p") || isW(child, "del") || child.localName === "Fallback" || isW(child, "pPr")) continue;
      if (isW(el, "r")) {
        let text: string | null = null;
        if (isW(child, "t")) text = child.textContent ?? "";
        else if (isW(child, "tab")) text = "\t";
        else if (isW(child, "noBreakHyphen")) text = "‑";
        else if (isW(child, "softHyphen")) text = "­";
        if (text !== null) {
          segments.push({ run: el, node: child, text, start: length });
          length += text.length;
          continue;
        }
      }
      walk(child);
    }
  };
  walk(paragraph);
  return segments;
}

function textOf(segments: Segment[]) {
  return segments.map((s) => s.text).join("");
}

/** Mirrors the parser's paragraph splitting: split on newlines, trim, drop blanks. */
function linesOf(paragraphs: Element[]): Line[] {
  const lines: Line[] = [];
  for (const paragraph of paragraphs) {
    let offset = 0;
    for (const raw of textOf(segmentsOf(paragraph)).split("\n")) {
      const text = raw.trim();
      if (text) lines.push({ paragraph, offset: offset + raw.indexOf(text), text });
      offset += raw.length + 1;
    }
  }
  return lines;
}

/** Index of the occurrence of `needle` closest to `near`, or -1. */
function nearestIndex(haystack: string, needle: string, near: number) {
  let best = -1;
  for (let i = haystack.indexOf(needle); i !== -1; i = haystack.indexOf(needle, i + 1)) {
    if (best === -1 || Math.abs(i - near) < Math.abs(best - near)) best = i;
  }
  return best;
}

function placeFlags(lines: Line[], paragraphs: string[], flags: NoteFlag[]): Anchor[] {
  // Stored paragraphs and document lines come from the same file in the same order.
  const lineFor = new Map<number, Line>();
  let cursor = 0;
  paragraphs.forEach((text, index) => {
    for (let i = cursor; i < lines.length; i++) {
      if (lines[i].text === text) {
        lineFor.set(index, lines[i]);
        cursor = i + 1;
        return;
      }
    }
  });

  const anchors: Anchor[] = [];
  for (const note of [...flags].sort(byPosition)) {
    const { paragraphIndex, startOffset, endOffset } = note.location;
    const wanted = note.matchedText;
    let line = lineFor.get(paragraphIndex);
    let at = -1;
    if (line) {
      at = line.text.slice(startOffset, endOffset) === wanted ? startOffset : nearestIndex(line.text, wanted, startOffset);
    }
    if (at === -1 && wanted) {
      line = lines.find((l) => l.text.includes(wanted));
      at = line ? line.text.indexOf(wanted) : -1;
    }
    if (line && at !== -1) {
      anchors.push({ line, start: line.offset + at, end: line.offset + at + wanted.length, note });
    } else if (lines.length > 0) {
      // Never drop a note silently: pin it to the top and say where it came from.
      anchors.push({
        line: lines[0],
        start: lines[0].offset,
        end: lines[0].offset + lines[0].text.length,
        note,
        prefix: `Couldn't be placed on the exact text (paragraph ${paragraphIndex + 1}: “${wanted}”).`,
      });
    }
  }
  return anchors;
}

function wElement(doc: Document, name: string, attributes: Record<string, string> = {}) {
  const el = doc.createElementNS(W, `w:${name}`);
  for (const [key, value] of Object.entries(attributes)) el.setAttributeNS(W, `w:${key}`, value);
  return el;
}

function textElement(doc: Document, text: string) {
  const t = wElement(doc, "t");
  t.setAttribute("xml:space", "preserve");
  t.appendChild(doc.createTextNode(text));
  return t;
}

/** Splits a run so that a run boundary falls at `position` within the paragraph. */
function splitAt(doc: Document, paragraph: Element, position: number) {
  const segments = segmentsOf(paragraph);
  const index = segments.findIndex((s) => s.start <= position && position < s.start + s.text.length);
  if (index === -1) return;
  const segment = segments[index];
  const inside = position - segment.start;
  const run = segment.run;
  if (inside === 0 && !segments.slice(0, index).some((s) => s.run === run)) return; // already a boundary

  const tail = run.cloneNode(false) as Element;
  const properties = elementChildren(run).find((c) => isW(c, "rPr"));
  if (properties) tail.appendChild(properties.cloneNode(true));

  let firstMoved: Node | null = segment.node;
  if (inside > 0) {
    // Only multi-character segments (w:t) can be split in the middle.
    const rest = textElement(doc, segment.text.slice(inside));
    const head = textElement(doc, segment.text.slice(0, inside));
    run.replaceChild(head, segment.node);
    tail.appendChild(rest);
    firstMoved = head.nextSibling;
  }
  while (firstMoved) {
    const next: Node | null = firstMoved.nextSibling;
    tail.appendChild(firstMoved);
    firstMoved = next;
  }
  run.parentNode!.insertBefore(tail, run.nextSibling);
}

function insertMarkers(doc: Document, paragraph: Element, anchors: { id: number; start: number; end: number }[]) {
  for (const a of anchors) {
    splitAt(doc, paragraph, a.start);
    splitAt(doc, paragraph, a.end);
  }
  for (const a of anchors) {
    const segments = segmentsOf(paragraph).filter((s) => s.text.length > 0);
    const first = segments.find((s) => s.start >= a.start) ?? segments[segments.length - 1];
    const last = [...segments].reverse().find((s) => s.start + s.text.length <= a.end) ?? first;
    if (!first) continue;

    first.run.parentNode!.insertBefore(wElement(doc, "commentRangeStart", { id: String(a.id) }), first.run);
    const end = wElement(doc, "commentRangeEnd", { id: String(a.id) });
    const reference = wElement(doc, "r");
    reference.appendChild(wElement(doc, "commentReference", { id: String(a.id) }));
    const after = last.run.nextSibling;
    last.run.parentNode!.insertBefore(end, after);
    last.run.parentNode!.insertBefore(reference, after);
  }
}

function commentElement(doc: Document, id: number, lines: NoteLine[], date: string) {
  const comment = wElement(doc, "comment", { id: String(id), author: NOTE_AUTHOR, initials: NOTE_INITIALS, date });
  for (const line of lines) {
    const paragraph = wElement(doc, "p");
    const run = wElement(doc, "r");
    if (line.bold || line.italics) {
      const properties = wElement(doc, "rPr");
      if (line.bold) properties.appendChild(wElement(doc, "b"));
      if (line.italics) properties.appendChild(wElement(doc, "i"));
      run.appendChild(properties);
    }
    // Strip control characters that aren't legal in XML.
    run.appendChild(textElement(doc, line.text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "")));
    paragraph.appendChild(run);
    comment.appendChild(paragraph);
  }
  return comment;
}

async function readXml(zip: JSZip, path: string) {
  const file = zip.file(path);
  if (!file) return null;
  return new DOMParser().parseFromString(await file.async("string"), "application/xml") as unknown as Document;
}

function writeXml(zip: JSZip, path: string, doc: Document) {
  zip.file(path, new XMLSerializer().serializeToString(doc as never));
}

/** Finds the document's comments part, creating and registering an empty one if it has none. */
async function openCommentsPart(zip: JSZip) {
  const rels = await readXml(zip, "word/_rels/document.xml.rels");
  const types = await readXml(zip, "[Content_Types].xml");
  if (!rels || !types) throw new Error("Not a Word document package");

  const relationships = Array.from(rels.getElementsByTagNameNS(REL_NS, "Relationship"));
  const existing = relationships.find((r) => r.getAttribute("Type") === COMMENTS_REL);
  if (existing) {
    const target = existing.getAttribute("Target") ?? "comments.xml";
    const path = target.startsWith("/") ? target.slice(1) : `word/${target}`;
    const doc = await readXml(zip, path);
    if (doc) return { path, doc };
    existing.parentNode!.removeChild(existing);
  }

  const used = new Set(relationships.map((r) => r.getAttribute("Id")));
  let n = 1;
  while (used.has(`rIdSgc${n}`)) n++;
  const relationship = rels.createElementNS(REL_NS, "Relationship");
  relationship.setAttribute("Id", `rIdSgc${n}`);
  relationship.setAttribute("Type", COMMENTS_REL);
  relationship.setAttribute("Target", "comments.xml");
  rels.documentElement.appendChild(relationship);
  writeXml(zip, "word/_rels/document.xml.rels", rels);

  const overrides = Array.from(types.getElementsByTagNameNS(TYPES_NS, "Override"));
  if (!overrides.some((o) => o.getAttribute("PartName") === "/word/comments.xml")) {
    const override = types.createElementNS(TYPES_NS, "Override");
    override.setAttribute("PartName", "/word/comments.xml");
    override.setAttribute("ContentType", COMMENTS_CONTENT_TYPE);
    types.documentElement.appendChild(override);
    writeXml(zip, "[Content_Types].xml", types);
  }

  const doc = new DOMParser().parseFromString(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:comments xmlns:w="${W}"/>`,
    "application/xml"
  ) as unknown as Document;
  return { path: "word/comments.xml", doc };
}

/**
 * Returns a copy of the uploaded .docx with each flag added as a Word comment on the flagged
 * text. Formatting, images, tables and any comments already in the file are left as they were.
 */
export async function annotateDocx(original: Buffer, paragraphs: string[], flags: NoteFlag[]): Promise<Buffer> {
  const zip = await JSZip.loadAsync(original);
  const document = await readXml(zip, "word/document.xml");
  if (!document) throw new Error("word/document.xml is missing");

  const lines = linesOf(Array.from(document.getElementsByTagNameNS(W, "p")));
  if (lines.length === 0) throw new Error("No readable paragraphs in the document");

  const comments = await openCommentsPart(zip);
  const existingIds = Array.from(comments.doc.getElementsByTagNameNS(W, "comment")).map((c) =>
    Number(c.getAttributeNS(W, "id"))
  );
  let nextId = Math.max(-1, ...existingIds.filter(Number.isFinite)) + 1;

  const date = new Date().toISOString().replace(/\.\d+Z$/, "Z");
  const byParagraph = new Map<Element, { id: number; start: number; end: number }[]>();
  for (const anchor of placeFlags(lines, paragraphs, flags)) {
    const id = nextId++;
    const body = noteLines(anchor.note);
    if (anchor.prefix) body.splice(1, 0, { text: anchor.prefix, italics: true });
    comments.doc.documentElement.appendChild(commentElement(comments.doc, id, body, date));

    const list = byParagraph.get(anchor.line.paragraph) ?? [];
    list.push({ id, start: anchor.start, end: anchor.end });
    byParagraph.set(anchor.line.paragraph, list);
  }
  for (const [paragraph, anchors] of byParagraph) insertMarkers(document, paragraph, anchors);

  writeXml(zip, "word/document.xml", document);
  writeXml(zip, comments.path, comments.doc);
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}
