import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { annotateDocx } from "@/lib/export/annotateDocx";
import { buildNotesDocx } from "@/lib/export/notesDocx";
import type { NoteFlag } from "@/lib/export/noteContent";

// Downloads a copy of the checked document as a .docx with flags attached as Word comments:
// every flag that hasn't been dismissed, or only the accepted ones with ?scope=accepted.
export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await params;
  const acceptedOnly = request.nextUrl.searchParams.get("scope") === "accepted";
  const documentCheck = await prisma.documentCheck.findUnique({
    where: { id },
    include: {
      client: true,
      original: true,
      flags: {
        where: { status: acceptedOnly ? "ACCEPTED" : { not: "DISMISSED" } },
        include: { rule: true },
      },
    },
  });
  if (!documentCheck) return NextResponse.json({ error: "Check not found" }, { status: 404 });
  if (documentCheck.flags.length === 0) {
    return NextResponse.json({ error: "There are no flags to add as comments." }, { status: 400 });
  }

  const flags: NoteFlag[] = documentCheck.flags.map((f) => {
    const source = f.rule?.source as { origin?: string; quote?: string } | undefined;
    return {
      category: f.category,
      severity: f.severity,
      status: f.status,
      location: f.location as NoteFlag["location"],
      matchedText: f.matchedText,
      message: f.message,
      ruleQuote: source?.origin === "guide" ? (source.quote ?? null) : null,
    };
  });
  const paragraphs = documentCheck.rawText.split("\n\n");

  let buffer: Buffer | null = null;
  if (documentCheck.original) {
    // If a particular file can't be annotated in place, still give the user their comments.
    buffer = await annotateDocx(Buffer.from(documentCheck.original.data), paragraphs, flags).catch((err) => {
      console.error(`Could not annotate the original of check ${id}`, err);
      return null;
    });
  }
  const annotatedOriginal = buffer !== null;
  buffer ??= await buildNotesDocx({
    documentName: documentCheck.documentName,
    clientName: documentCheck.client.name,
    paragraphs,
    flags,
  });

  const baseName = documentCheck.documentName.replace(/\.[^./\\]+$/, "").replace(/[^\w.-]+/g, "_") || "document";
  const suffix = annotatedOriginal ? "with-comments" : "text-with-comments";
  return new NextResponse(new Uint8Array(buffer), {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      "Content-Disposition": `attachment; filename="${baseName}-${suffix}.docx"`,
    },
  });
}
