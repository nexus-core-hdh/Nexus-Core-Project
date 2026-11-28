import { Metadata } from "next";
import { generateMeta } from "@/lib/utils";

import AIChatSidebar from "../components/ai-chat-sidebar";
import AIChatInterface from "../components/ai-chat-interface";

export async function generateMetadata(): Promise<Metadata> {
  return generateMeta({
    title: "AI Chat V2",
    description:
      "AI chatbot is an app ui template that allows users to interact with an AI for messaging and assistance. Built with shadcn/ui, Next.js and Tailwind CSS.",
    canonical: "/apps/ai-chat-v2"
  });
}

export default function Page() {
  return (
    // --content-full-height (app layout): the content pane minus header, workspace tab bar, padding
    // and margin — so this panel fits exactly and owns its scrolling (no outer page scrollbar).
    <div className="relative flex h-[var(--content-full-height)] overflow-hidden rounded-md lg:border">
      <AIChatSidebar />
      <div className="flex min-w-0 w-full grow flex-col">
        <AIChatInterface />
      </div>
    </div>
  );
}
