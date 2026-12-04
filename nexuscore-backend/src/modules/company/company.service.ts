import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { UpdateCompanyDto } from './dto/update-company.dto';
import { CompanyCalendarService } from './company-calendar.service';

@Injectable()
export class CompanyService {
  constructor(private readonly prisma: PrismaService, private readonly calendar: CompanyCalendarService) {}

  async getCompany(companyId: string) {
    const company = await this.prisma.company.findUnique({
      where: { id: companyId },
      include: { branches: true, _count: { select: { users: true } } },
    });
    if (!company) throw new NotFoundException('Company not found');
    return { data: { ...company, workingDays: await this.calendar.workingDays(companyId) } };
  }

  async updateCompany(companyId: string, dto: UpdateCompanyDto) {
    const { workingDays, ...fields } = dto;
    // Working Days are validated before anything is written; the company row and its calendar save together.
    if (workingDays !== undefined) CompanyCalendarService.validate(workingDays);
    const company = await this.prisma.$transaction(async (tx) => {
      const row = Object.keys(fields).length
        ? await tx.company.update({ where: { id: companyId }, data: fields })
        : await tx.company.findUniqueOrThrow({ where: { id: companyId } });
      if (workingDays !== undefined) await this.calendar.setWorkingDays(companyId, workingDays, tx);
      return row;
    });
    return { data: { ...company, workingDays: await this.calendar.workingDays(companyId) }, message: 'Company updated' };
  }

  async updateMetaConfig(companyId: string, metaAppId: string, metaAppSecret: string) {
    const company = await this.prisma.company.update({
      where: { id: companyId },
      data: { metaAppId, metaAppSecret },
    });
    return { data: company, message: 'Meta config updated' };
  }
}
