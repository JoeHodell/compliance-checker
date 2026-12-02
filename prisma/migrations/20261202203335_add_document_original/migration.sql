-- CreateTable
CREATE TABLE "DocumentOriginal" (
    "documentCheckId" TEXT NOT NULL,
    "data" BYTEA NOT NULL,

    CONSTRAINT "DocumentOriginal_pkey" PRIMARY KEY ("documentCheckId")
);

-- AddForeignKey
ALTER TABLE "DocumentOriginal" ADD CONSTRAINT "DocumentOriginal_documentCheckId_fkey" FOREIGN KEY ("documentCheckId") REFERENCES "DocumentCheck"("id") ON DELETE CASCADE ON UPDATE CASCADE;
