import { NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { companyBranchIds, type ScopeUser } from '../plm/plm-card-scope';

// Docket Management company isolation — the PLM rule (plm-card-scope.ts): a Docket belongs to the company of its
// branch, and everything under it (items, uploaded documents, approval history, share links, external reviews)
// belongs to the docket's company. Another company's record answers exactly like a missing one (404, same message).
// Docket Document Types, Templates and Approval Workflows may have no branch: those are shared by every company
// (readable and usable by all, changeable by none — assertBranchRowInCompany(..., 'write')).

async function inCompanyDocket(prisma: PrismaService, user: ScopeUser) {
  return { branchId: { in: await companyBranchIds(prisma, user?.companyId) } };
}

/** 404 'Docket item not found' unless the item's docket is the user's company's. */
export async function assertDocketItemInCompany(prisma: PrismaService, id: string, user: ScopeUser): Promise<void> {
  const found = await prisma.docketItem.findFirst({ where: { id: String(id ?? ''), docket: await inCompanyDocket(prisma, user) }, select: { id: true } });
  if (!found) throw new NotFoundException('Docket item not found');
}

/** 404 'Document not found' unless the uploaded document's docket is the user's company's. */
export async function assertDocketDocumentInCompany(prisma: PrismaService, id: string, user: ScopeUser): Promise<void> {
  const found = await prisma.docketDocument.findFirst({ where: { id: String(id ?? ''), docketItem: { docket: await inCompanyDocket(prisma, user) } }, select: { id: true } });
  if (!found) throw new NotFoundException('Document not found');
}

/** 404 'Share link not found' unless the share link's docket is the user's company's. */
export async function assertShareLinkInCompany(prisma: PrismaService, id: string, user: ScopeUser): Promise<void> {
  const found = await prisma.docketShareLink.findFirst({ where: { id: String(id ?? ''), docket: await inCompanyDocket(prisma, user) }, select: { id: true } });
  if (!found) throw new NotFoundException('Share link not found');
}
