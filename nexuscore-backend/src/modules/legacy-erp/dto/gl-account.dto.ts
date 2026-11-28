import { ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { IsBoolean, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';

// Lengths/ranges are GL_Account's real column domains (pg_catalog): AccountCode UdtCode varchar(25),
// AccountName UdtName varchar(250), Explanation UdtExpLong varchar(100), SpecialCode/AccessCode
// UdtSpecial varchar(15), AccountType/CDType UdtType smallint, ForexId int -> MD_Forex (FK_GL_Account_MD_Forex).
// AccountType/CDType are stored as plain numbers; only AccountType 1 = "Financial" and CDType 3 =
// "Debit+Credit" are verified (legacy data — see frontend lib/finance-erp/general-ledger/account-card.ts).
const SMALLINT_MIN = -32768;
const SMALLINT_MAX = 32767;

export class CreateGlAccountDto {
  @IsString() @MaxLength(25) accountCode!: string;
  @IsString() @MaxLength(250) accountName!: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(100) explanation?: string;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(SMALLINT_MIN) @Max(SMALLINT_MAX) accountType?: number | null;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(SMALLINT_MIN) @Max(SMALLINT_MAX) cdType?: number | null;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(15) specialCode?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(15) accessCode?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() inUse?: boolean;
  /** MD_Forex.RecId, or null to clear. */
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(1) forexId?: number | null;
}

export class UpdateGlAccountDto extends PartialType(CreateGlAccountDto) {}
