import { Module } from '@nestjs/common';
import { AiAssistantController } from './ai-assistant.controller';
import { AiAssistantService } from './ai-assistant.service';
import { AiFilesService } from './ai-files.service';
import { DocumentTextService } from './document-text.service';
import { LlmClientService } from './llm-client.service';
import { ExternalLlmService } from './external-llm.service';

// AI Chat V2: self-hosted llama.cpp, plus optional administrator-configured external providers
// (OpenAI / Anthropic / Google) for chat and summaries. PrismaService comes from the global PrismaModule.
@Module({
  controllers: [AiAssistantController],
  providers: [AiAssistantService, AiFilesService, DocumentTextService, LlmClientService, ExternalLlmService],
})
export class AiAssistantModule {}
