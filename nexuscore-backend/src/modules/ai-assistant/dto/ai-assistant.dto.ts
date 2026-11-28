import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsOptional, IsString, IsUUID, Matches, MaxLength, ValidateNested } from 'class-validator';
import { EXTRACTION_FIELD_KEYS } from '../extraction';

export class HistoryTurnDto {
  @IsIn(['user', 'assistant'])
  role!: 'user' | 'assistant';

  @IsString()
  @MaxLength(8000)
  content!: string;
}

export class ChatStreamDto {
  @IsIn(['summary', 'chat'])
  mode!: 'summary' | 'chat';

  @IsOptional()
  @IsString()
  @MaxLength(4000)
  message?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(3)
  @IsUUID('all', { each: true })
  fileIds?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => HistoryTurnDto)
  history?: HistoryTurnDto[];

  /** "local" (default: self-hosted Qwen) or an administrator-configured external provider. */
  @IsOptional()
  @IsIn(['local', 'openai', 'anthropic', 'google'])
  provider?: 'local' | 'openai' | 'anthropic' | 'google';

  /** A model id approved for that provider (validated on the server against its configuration). */
  @IsOptional()
  @IsString()
  @Matches(/^[A-Za-z0-9._:/-]{1,100}$/)
  model?: string;

  /** The user confirmed sending this conversation to the external provider (required for external). */
  @IsOptional()
  @IsBoolean()
  externalConsent?: boolean;
}

export class ExtractDto {
  @IsUUID('all')
  fileId!: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(EXTRACTION_FIELD_KEYS.length)
  @IsIn(EXTRACTION_FIELD_KEYS, { each: true })
  fields?: string[];

  /** "standard" (default): document fields + line items; "bom": Bill of Materials entries. */
  @IsOptional()
  @IsIn(['standard', 'bom'])
  profile?: 'standard' | 'bom';
}
