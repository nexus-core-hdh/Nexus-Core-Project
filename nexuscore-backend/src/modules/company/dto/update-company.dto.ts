import { ApiPropertyOptional } from '@nestjs/swagger';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsInt, IsOptional, IsString, Max, Min } from 'class-validator';

export class UpdateCompanyDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  name?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  metaAppId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  metaAppSecret?: string;

  // Working Days: the company's working weekdays, 0 = Sunday … 6 = Saturday (at least one). Omitted = unchanged
  // (update) / the default Sunday off, Monday–Saturday working (create). See CompanyCalendarService.
  @ApiPropertyOptional({ type: [Number], example: [1, 2, 3, 4, 5, 6] })
  @IsOptional()
  @IsArray({ message: 'Working Days must be a list of weekdays' })
  @ArrayMinSize(1, { message: 'Working Days: choose at least one day' })
  @ArrayMaxSize(7)
  @IsInt({ each: true, message: 'Working Days must be weekdays 0 (Sunday) … 6 (Saturday)' })
  @Min(0, { each: true, message: 'Working Days must be weekdays 0 (Sunday) … 6 (Saturday)' })
  @Max(6, { each: true, message: 'Working Days must be weekdays 0 (Sunday) … 6 (Saturday)' })
  workingDays?: number[];
}
