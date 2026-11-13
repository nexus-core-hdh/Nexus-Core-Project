import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { currentLegacyCompany } from './legacy-company-scope';
import { sanitizeRawRow } from './raw-row.util';

// Bank Receipt attachments — the existing FI_BankReceiptAttachment table ("ReceiptId" FK ->
// FI_BankReceipt, confirmed via pg_constraint; Type / FileName / Attachment / Thumbnail columns like
// every other legacy attachment table). Same behaviour as gl-receipt-attachments.service.ts: Type 1 =
// document, Type 2 = picture, soft delete; uploads and deletes are refused on a read-only receipt
// (bank-receipt.service.ts's rule).
const TYPE_DOCUMENT = 1;
const TYPE_PICTURE = 2;

const DOCUMENT_EXTENSIONS: Record<string, string> = {
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  txt: 'text/plain',
};
const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg']);
const extOf = (fileName: string) => (fileName.split('.').pop() || '').toLowerCase();

function mimeFor(fileName: string): string {
  const ext = extOf(fileName);
  if (DOCUMENT_EXTENSIONS[ext]) return DOCUMENT_EXTENSIONS[ext];
  if (IMAGE_EXTENSIONS.has(ext)) return ext === 'svg' ? 'image/svg+xml' : `image/${ext === 'jpg' ? 'jpeg' : ext}`;
  return 'application/octet-stream';
}

@Injectable()
export class BankReceiptAttachmentsService {
  constructor(private readonly prisma: PrismaService) {}

  /** The company's own live bank receipt, else 404; `forWrite` also refuses a read-only one (409). */
  private async assertReceipt(receiptId: number, forWrite: boolean) {
    const cid = (await currentLegacyCompany(this.prisma)).legacyCompanyId;
    const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT "ReceiptNo" as no,
        COALESCE("IsApproved", 0) + COALESCE("IsLocked", 0) + COALESCE("IsClosed", 0) + COALESCE("IsCancelled", 0) > 0 OR "GLReceiptId" IS NOT NULL as "readOnly"
      FROM "FI_BankReceipt" WHERE "RecId" = ${receiptId} AND "CompanyId" = ${cid} AND "IsDeleted" = 0`);
    if (!rows.length) throw new NotFoundException('Bank receipt not found');
    if (forWrite && rows[0].readOnly) throw new ConflictException(`Bank receipt ${rows[0].no} is read-only`);
  }

  async list(receiptId: number, kind: 'document' | 'picture') {
    await this.assertReceipt(receiptId, false);
    const type = kind === 'document' ? TYPE_DOCUMENT : TYPE_PICTURE;
    const thumb = kind === 'picture' ? Prisma.sql`, encode("Thumbnail", 'base64') as "thumbnailBase64"` : Prisma.empty;
    const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT "RecId"::int as id, "FileName" as "fileName", "InsertedAt" as "uploadedAt" ${thumb}
      FROM "FI_BankReceiptAttachment" WHERE "ReceiptId" = ${receiptId} AND "Type" = ${type} AND "IsDeleted" = 0
      ORDER BY "InsertedAt" DESC`);
    return sanitizeRawRow(rows).map((r: any) => ({ ...r, fileType: extOf(r.fileName).toUpperCase() }));
  }

  async upload(receiptId: number, dto: { kind: 'document' | 'picture'; fileName: string; dataUrl: string }, userId: number) {
    await this.assertReceipt(receiptId, true);
    if (!dto?.fileName || !dto?.dataUrl) throw new BadRequestException('fileName and dataUrl are required');
    const ext = extOf(dto.fileName);
    if (dto.kind === 'document' ? !DOCUMENT_EXTENSIONS[ext] : !IMAGE_EXTENSIONS.has(ext)) {
      throw new BadRequestException(dto.kind === 'document' ? 'Only PDF, Word, Excel and Text files are allowed.' : 'Only image files are allowed.');
    }
    if (dto.fileName.length > 100) throw new BadRequestException('File name is too long (at most 100 characters)');
    const match = dto.dataUrl.match(/^data:([^;]+);base64,(.+)$/);
    if (!match) throw new BadRequestException('Invalid file data');
    const buffer = Buffer.from(match[2], 'base64');
    const type = dto.kind === 'document' ? TYPE_DOCUMENT : TYPE_PICTURE;
    const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      INSERT INTO "FI_BankReceiptAttachment" ("ReceiptId", "Type", "FileName", "Attachment", "Thumbnail", "InUse", "InsertedAt", "InsertedBy", "IsDeleted", "UUID")
      VALUES (${receiptId}, ${type}, ${dto.fileName}, ${buffer}, ${dto.kind === 'picture' ? buffer : null}, 1, now(), ${userId}, 0, gen_random_uuid())
      RETURNING "RecId"::int as id, "FileName" as "fileName", "InsertedAt" as "uploadedAt"`);
    return sanitizeRawRow({ ...rows[0], fileType: ext.toUpperCase() });
  }

  async content(receiptId: number, attachmentId: number): Promise<{ fileName: string; mimeType: string; buffer: Buffer }> {
    await this.assertReceipt(receiptId, false);
    const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT "FileName" as "fileName", "Attachment" as "attachment"
      FROM "FI_BankReceiptAttachment" WHERE "RecId" = ${attachmentId} AND "ReceiptId" = ${receiptId} AND "IsDeleted" = 0`);
    if (!rows.length) throw new NotFoundException('Attachment not found');
    return { fileName: rows[0].fileName, mimeType: mimeFor(rows[0].fileName), buffer: rows[0].attachment };
  }

  async remove(receiptId: number, attachmentId: number, userId: number) {
    await this.assertReceipt(receiptId, true);
    const result = await this.prisma.$executeRaw`
      UPDATE "FI_BankReceiptAttachment" SET "IsDeleted" = 1, "DeletedAt" = now(), "DeletedBy" = ${userId}
      WHERE "RecId" = ${attachmentId} AND "ReceiptId" = ${receiptId} AND "IsDeleted" = 0`;
    if (!result) throw new NotFoundException('Attachment not found');
    return { message: 'Deleted' };
  }
}
