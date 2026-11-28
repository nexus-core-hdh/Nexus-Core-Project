"use client";

import React, { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { cn } from "@/lib/utils";
import { useParams } from "next/navigation";
import {
  ArrowUpIcon,
  BrainIcon,
  DribbbleIcon,
  GlobeIcon,
  Loader2,
  MicIcon,
  Paperclip,
  SquareIcon,
  TableIcon,
  ThumbsDownIcon,
  ThumbsUpIcon,
  X
} from "lucide-react";
import { CodeIcon, CopyIcon } from "@radix-ui/react-icons";
import Lottie from "lottie-react";
import { toast } from "sonner";
import {
  AI_ACCEPT_ATTRIBUTE,
  AI_MAX_CHAT_FILES,
  AiAssistantError,
  type AiFileInfo,
  type AiProgress,
  type AiQueued,
  type AiProvider,
  type AiModelChoice,
  getAiModels,
  type HistoryTurn,
  checkAiFile,
  deleteAiFile,
  streamAiChat,
  streamAiExtract,
  uploadAiFile
} from "@/lib/ai-assistant/client";
import { bomToMarkdown, extractionToMarkdown, sourceNotes } from "@/lib/ai-assistant/format";
import { type AiStatus, statusText } from "@/lib/ai-assistant/progress";
import { ScreenWakeLock } from "@/lib/ai-assistant/wake-lock";
import { copyText, markdownToPlainText } from "@/lib/ai-assistant/copy";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle
} from "@/components/ui/alert-dialog";

import {
  Input,
  PromptInputAction,
  PromptInputActions,
  PromptInputTextarea
} from "@/components/ui/custom/prompt/input";
import { Button } from "@/components/ui/button";
import { Suggestion } from "@/components/ui/custom/prompt/suggestion";
import { ChatContainer } from "@/components/ui/custom/prompt/chat-container";
import {
  Message,
  MessageAction,
  MessageActions,
  MessageContent
} from "@/components/ui/custom/prompt/message";
import { Markdown } from "@/components/ui/custom/prompt/markdown";
import { PromptLoader } from "@/components/ui/custom/prompt/loader";
import { PromptScrollButton } from "@/components/ui/custom/prompt/scroll-button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from "@/components/ui/select";
import { conversationStore, conversationTitle, type StoredMessage } from "@/lib/ai-assistant/conversations";

import aiSphereAnimation from "../ai-sphere-animation.json";

// A document attached in the composer: uploaded to the AI assistant as soon as it is picked (so
// unsupported/scanned files are reported before sending), then referenced by id.
type Attachment = {
  key: string;
  name: string;
  status: "uploading" | "ready" | "error";
  info?: AiFileInfo;
  error?: string;
};

type ChatMessage = {
  id: number | string;
  role: string;
  content: string;
  files?: Attachment[];
  isError?: boolean;
  /** What is sent back as conversation history: the reply itself, without the UI's source notes. */
  historyContent?: string;
};

const HISTORY_TURNS = 10;
const HISTORY_TURN_CHARS = 8000;

export default function AIChatInterface() {
  const [prompt, setPrompt] = useState("");
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const uploadInputRef = useRef<HTMLInputElement>(null);
  const uploadControllers = useRef(new Map<string, AbortController>());
  const [activeCategory, setActiveCategory] = useState("");

  const [isFirstResponse, setIsFirstResponse] = useState(false); // Understanding whether the conversation has started or not

  const [isStreaming, setIsStreaming] = useState(false);
  // Live status of the running request — only what the server reports (see lib/ai-assistant/progress).
  const [status, setStatus] = useState("");
  // Keeps the screen awake while a request runs (P4); released when it ends and on unmount.
  const wakeLockRef = useRef<ScreenWakeLock | null>(null);
  if (!wakeLockRef.current) wakeLockRef.current = new ScreenWakeLock();
  const abortRef = useRef<AbortController | null>(null);
  const idRef = useRef(0);
  const newId = () => `m${Date.now()}-${++idRef.current}`;
  const containerRef = useRef<HTMLDivElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  const params = useParams<{ id?: string }>();
  const routeId = params?.id ?? null;

  const [messages, setMessages] = React.useState<ChatMessage[]>([]);

  // Conversation history — browser-local (lib/ai-assistant/conversations.ts). The open conversation's
  // id (null = a new chat, given an id when its first message is sent) and its auto title.
  const conversationIdRef = useRef<string | null>(null);
  const titleRef = useRef("New chat");
  const streamingIdRef = useRef<ChatMessage["id"] | null>(null);
  const savedCountRef = useRef(0);
  const [notFound, setNotFound] = useState(false);

  // Model selection (local self-hosted Qwen by default, or an administrator-configured external
  // provider for chat and summaries). Consent to send the conversation to an external provider is
  // asked once per conversation and provider; the server refuses external requests without it.
  const [providers, setProviders] = useState<AiProvider[] | null>(null);
  const [choice, setChoice] = useState<AiModelChoice>({ provider: "local", model: "" });
  const [consents, setConsents] = useState<string[]>([]);
  const consentsRef = useRef<string[]>([]);
  consentsRef.current = consents;
  const [consentAsk, setConsentAsk] = useState<{ provider: AiProvider; resolve: (ok: boolean) => void } | null>(null);
  useEffect(() => {
    const ctl = new AbortController();
    getAiModels(ctl.signal)
      .then(setProviders)
      .catch(() => setProviders([]));
    return () => ctl.abort();
  }, []);
  const externalChoice = choice.provider !== "local" ? providers?.find((p) => p.id === choice.provider) : undefined;
  // A saved conversation can name a model the server no longer offers (key removed, model withdrawn,
  // or a placeholder the server now rejects). It is kept — never silently switched — but shown as
  // unavailable, and sending asks the user to pick another model.
  const choiceOffered = !!externalChoice?.available && externalChoice.models.some((m) => m.id === choice.model);
  const choiceUnavailable = choice.provider !== "local" && providers !== null && !choiceOffered;
  const askConsent = (provider: AiProvider) => new Promise<boolean>((resolve) => setConsentAsk({ provider, resolve }));
  const { newChatSeq } = useSyncExternalStore(conversationStore.subscribe, conversationStore.getSnapshot, conversationStore.getServerSnapshot);

  const resetChat = () => {
    abortRef.current?.abort();
    conversationIdRef.current = null;
    titleRef.current = "New chat";
    savedCountRef.current = 0;
    setMessages([]);
    setAttachments([]);
    setPrompt("");
    setIsFirstResponse(false);
    setNotFound(false);
    setConsents([]); // consent belongs to a conversation; the model choice itself is kept
    conversationStore.setActive(null);
  };

  // Open exactly the conversation in the URL (or a new chat without one).
  useEffect(() => {
    if (routeId && routeId === conversationIdRef.current) return;
    resetChat();
    if (!routeId) return;
    const saved = conversationStore.get(routeId);
    if (!saved) {
      setNotFound(true);
      return;
    }
    conversationIdRef.current = saved.id;
    titleRef.current = saved.title;
    savedCountRef.current = saved.messages.length;
    setMessages(saved.messages as ChatMessage[]);
    setIsFirstResponse(true);
    // Conversations saved before model selection existed use the local model.
    setChoice(saved.model?.provider && saved.model.provider !== "local" ? (saved.model as AiModelChoice) : { provider: "local", model: "" });
    setConsents(saved.consents ?? []);
    conversationStore.setActive(saved.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routeId]);

  // "New Chat" in the sidebar: a separate conversation, even when the URL does not change.
  const seenNewChatSeq = useRef(newChatSeq);
  useEffect(() => {
    if (newChatSeq === seenNewChatSeq.current) return;
    seenNewChatSeq.current = newChatSeq;
    if (!routeId) resetChat();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [newChatSeq]);

  // Save the conversation as it changes — never a reply that is still being written.
  useEffect(() => {
    const id = conversationIdRef.current;
    if (!id) return;
    const toSave = isStreaming ? messages.filter((m) => m.id !== streamingIdRef.current) : messages;
    if (isStreaming && toSave.length === savedCountRef.current) return; // nothing new besides the live reply
    savedCountRef.current = toSave.length;
    conversationStore.save(id, toSave as StoredMessage[], titleRef.current, {
      model: choice.provider === "local" ? undefined : { provider: choice.provider, model: choice.model },
      consents
    });
  }, [messages, isStreaming, choice, consents]);

  // Stop any generation / uploads still running when leaving the page.
  useEffect(() => {
    const uploads = uploadControllers.current;
    const wakeLock = wakeLockRef.current;
    return () => {
      abortRef.current?.abort();
      uploads.forEach((c) => c.abort());
      wakeLock?.release();
    };
  }, []);

  const readyAttachments = attachments.filter((a) => a.status === "ready" && a.info);
  const isUploading = attachments.some((a) => a.status === "uploading");
  // Documents of the conversation: the newly attached ones, else those of the latest message that
  // had documents (so follow-up questions keep using them).
  const conversationFiles = React.useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      const ready = (messages[i].files ?? []).filter((f) => f.status === "ready" && f.info);
      if (ready.length) return ready;
    }
    return [] as Attachment[];
  }, [messages]);
  const contextFiles = (readyAttachments.length ? readyAttachments : conversationFiles).slice(0, AI_MAX_CHAT_FILES);
  const canSend = !isUploading && (prompt.trim().length > 0 || readyAttachments.length > 0);

  const updateMessage = (id: ChatMessage["id"], patch: Partial<ChatMessage> | ((m: ChatMessage) => Partial<ChatMessage>)) =>
    setMessages((prev) => prev.map((m) => (m.id === id ? { ...m, ...(typeof patch === "function" ? patch(m) : patch) } : m)));

  const historyFrom = (list: ChatMessage[]): HistoryTurn[] =>
    list
      .filter((m) => (m.role === "user" || m.role === "assistant") && !m.isError && m.content.trim())
      .slice(-HISTORY_TURNS)
      .map((m) => ({ role: m.role as HistoryTurn["role"], content: (m.historyContent ?? m.content).slice(0, HISTORY_TURN_CHARS) }));

  /**
   * Sends the composer: "auto" = chat (or summary when only documents are attached), "summary" /
   * "extract" from the action chips. While a reply is running, the same button is Stop.
   */
  const send = async (action: "auto" | "summary" | "extract" | "bom" = "auto") => {
    if (isStreaming) {
      abortRef.current?.abort();
      return;
    }
    if (isUploading) return;
    const text = prompt.trim();
    const files = contextFiles;
    const fileIds = files.map((f) => f.info!.id);
    const mode: "chat" | "summary" | "extract" | "bom" =
      action === "extract" || action === "bom" ? action : action === "summary" || (!text && fileIds.length) ? "summary" : "chat";
    if (mode === "chat" && !text) return;
    if (mode !== "chat" && !fileIds.length) return;

    // External provider (chat and summaries only — extraction always runs on the local model): the
    // user must agree, once per conversation, before anything of it is sent outside the company server.
    const external = (mode === "chat" || mode === "summary") && choiceOffered ? externalChoice : undefined;
    if (choice.provider !== "local" && (mode === "chat" || mode === "summary") && !external) {
      toast.error("The selected AI model is not available on this server. Choose another model.");
      return;
    }
    if (external && !consentsRef.current.includes(external.id)) {
      if (!(await askConsent(external))) return; // nothing is sent
      const next = [...consentsRef.current, external.id];
      consentsRef.current = next;
      setConsents(next);
    }

    const history = historyFrom(messages);
    const userId = newId();
    const assistantId = newId();
    const userContent =
      text ||
      (mode === "extract"
        ? "Extract the data from this document."
        : mode === "bom"
          ? "Extract the Bill of Materials from this document."
          : "Summarize this document.");
    // The first message of a new chat starts a saved conversation, titled from that message.
    if (!conversationIdRef.current) {
      conversationIdRef.current = crypto.randomUUID();
      titleRef.current = conversationTitle({ text, mode, fileNames: files.map((f) => f.name) });
      savedCountRef.current = 0;
      setNotFound(false);
      conversationStore.setActive(conversationIdRef.current);
    }
    streamingIdRef.current = assistantId;
    setIsFirstResponse(true);
    setIsStreaming(true);
    setMessages((prev) => [
      ...prev,
      { id: userId, role: "user", content: userContent, files: readyAttachments.length ? readyAttachments : undefined },
      { id: assistantId, role: "assistant", content: "" }
    ]);
    setPrompt("");
    setAttachments([]);
    if (uploadInputRef.current) uploadInputRef.current.value = "";

    const ctl = new AbortController();
    abortRef.current = ctl;
    wakeLockRef.current?.acquire();
    let shown = "";
    // Status from the server's own events only; cleared as soon as reply text arrives.
    let st: AiStatus = {};
    const show = (patch: AiStatus, kind: "reply" | "extraction" = "reply") => {
      st = { ...st, ...patch };
      setStatus(statusText(st, kind));
    };
    setStatus("");
    try {
      if (mode === "extract" || mode === "bom") {
        const parts: string[] = [];
        for (const f of files) {
          st = {};
          setStatus("");
          updateMessage(assistantId, {
            content: `${parts.join("\n\n---\n\n")}${parts.length ? "\n\n---\n\n" : ""}_${mode === "bom" ? "Extracting the Bill of Materials" : "Extracting data"} from **${f.name}** — this can take a few minutes…_`
          });
          const handlers = {
            signal: ctl.signal,
            onQueued: (queued: AiQueued) => show({ queued }, "extraction"),
            onProgress: (progress: AiProgress) => show({ queued: null, progress }, "extraction")
          };
          parts.push(
            mode === "bom"
              ? bomToMarkdown(await streamAiExtract(f.info!.id, { ...handlers, profile: "bom" }))
              : extractionToMarkdown(await streamAiExtract(f.info!.id, handlers))
          );
          shown = parts.join("\n\n---\n\n");
          updateMessage(assistantId, { content: shown, historyContent: shown });
        }
      } else {
        let notes = "";
        let body = "";
        await streamAiChat(
          {
            mode,
            message: text || undefined,
            fileIds: fileIds.length ? fileIds : undefined,
            history,
            ...(external ? { provider: external.id, model: choice.model, externalConsent: true } : {})
          },
          {
            signal: ctl.signal,
            onMeta: (source) => {
              notes = sourceNotes(source);
            },
            onQueued: (queued) => show({ queued }),
            onProgress: (progress) => show({ queued: null, progress }),
            onPart: (part) => show({ queued: null, progress: null, part }),
            onDelta: (delta) => {
              if (!body) setStatus("");
              body += delta;
              shown = notes + body;
              updateMessage(assistantId, { content: shown, historyContent: body });
            }
          }
        );
        if (!body.trim()) updateMessage(assistantId, { content: `${notes}_No answer was returned. Please try again._` });
      }
    } catch (e) {
      if (ctl.signal.aborted) {
        // A stopped/failed reply goes back into history as shown (with its marker), never as if complete.
        updateMessage(assistantId, { content: `${shown}${shown ? "\n\n" : ""}_Stopped._`, historyContent: undefined });
      } else {
        const message = e instanceof AiAssistantError ? e.message : "Something went wrong. Please try again.";
        updateMessage(assistantId, { content: `${shown}${shown ? "\n\n" : ""}⚠️ ${message}`, isError: !shown, historyContent: undefined });
      }
    } finally {
      if (abortRef.current === ctl) abortRef.current = null;
      wakeLockRef.current?.release();
      setStatus("");
      setIsStreaming(false);
    }
  };

  // Copy (below each reply): the complete reply as plain text, tables included (lib/ai-assistant/copy).
  const copyResponse = async (content: string) => {
    const text = markdownToPlainText(content);
    if (!text) return void toast.error("Copy failed — this reply is empty.");
    if (await copyText(text)) toast.success("Copied");
    else toast.error("Copy failed — select the text and copy it manually.");
  };

  const handleFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const picked = Array.from(event.target.files ?? []);
    event.target.value = ""; // allow picking the same file again after removing it
    if (!picked.length) return;
    const active = attachments.filter((a) => a.status !== "error").length;
    picked.forEach((file, i) => {
      const key = `a${Date.now()}-${++idRef.current}`;
      const problem =
        active + i >= AI_MAX_CHAT_FILES ? `At most ${AI_MAX_CHAT_FILES} documents at once.` : checkAiFile(file);
      if (problem) {
        setAttachments((prev) => [...prev, { key, name: file.name, status: "error", error: problem }]);
        return;
      }
      const ctl = new AbortController();
      uploadControllers.current.set(key, ctl);
      setAttachments((prev) => [...prev, { key, name: file.name, status: "uploading" }]);
      uploadAiFile(file, ctl.signal)
        .then((info) =>
          setAttachments((prev) => {
            if (!prev.some((a) => a.key === key)) {
              void deleteAiFile(info.id).catch(() => undefined); // removed while uploading
              return prev;
            }
            return prev.map((a) => (a.key === key ? { ...a, status: "ready", info } : a));
          })
        )
        .catch((e) => {
          if (ctl.signal.aborted) return;
          const message = e instanceof AiAssistantError ? e.message : "Upload failed. Please try again.";
          setAttachments((prev) => prev.map((a) => (a.key === key ? { ...a, status: "error", error: message } : a)));
        })
        .finally(() => uploadControllers.current.delete(key));
    });
  };

  // Removing a chip from the composer discards the document: an uploaded one is deleted from the
  // server (owner-only deletion; AI documents never expire on their own).
  const handleRemoveFile = (key: string) => {
    const item = attachments.find((a) => a.key === key);
    setAttachments((prev) => prev.filter((a) => a.key !== key));
    uploadControllers.current.get(key)?.abort();
    if (item?.info) void deleteAiFile(item.info.id).catch(() => undefined);
  };

  // A document already used in the conversation stays stored until its owner deletes it here.
  const handleDeleteSentFile = async (messageId: ChatMessage["id"], file: Attachment) => {
    if (!file.info) return;
    if (!window.confirm(`Delete “${file.name}” from the server? It can no longer be used in this chat.`)) return;
    try {
      await deleteAiFile(file.info.id);
      updateMessage(messageId, (m) => ({ files: (m.files ?? []).filter((f) => f.key !== file.key) }));
      toast.success("Document deleted");
    } catch (e) {
      toast.error(e instanceof AiAssistantError ? e.message : "The document could not be deleted.");
    }
  };

  const FileListItem = ({
    file,
    dismiss = true,
    onDismiss
  }: {
    file: { name: string; status?: Attachment["status"]; error?: string };
    dismiss?: boolean;
    onDismiss?: () => void;
  }) => (
    <div
      className={cn("bg-muted flex items-center gap-2 rounded-lg px-3 py-2 text-sm", {
        "text-destructive": file.status === "error"
      })}
      title={file.error ?? (file.status === "uploading" ? "Uploading and reading…" : file.name)}>
      {file.status === "uploading" ? <Loader2 className="size-4 animate-spin" /> : <Paperclip className="size-4" />}
      <span className="max-w-[120px] truncate">{file.name}</span>
      {dismiss && (
        <button
          onClick={onDismiss}
          aria-label={`Remove ${file.name}`}
          className="hover:bg-secondary/50 rounded-full p-1">
          <X className="size-4" />
        </button>
      )}
    </div>
  );

  const activeCategoryData = suggestionGroups.find((group) => group.label === activeCategory);

  const showCategorySuggestions = activeCategory !== "";

  return (
    // Full panel width so the message list is the panel's one vertical scroll region (its scrollbar at
    // the panel edge, wheel works across the whole panel); the readable column (max-w-4xl) is applied
    // to the content inside it, the welcome block, the composer and the suggestions.
    <div className="flex h-full min-h-0 w-full flex-col items-center justify-center gap-4 lg:p-4">
      <div className={cn("relative flex min-h-0 w-full flex-1 flex-col", { hidden: !isFirstResponse })}>
      <ChatContainer
        // Horizontal padding centres the messages in a column of at most 56rem (max-w-4xl) while the
        // scroll container itself spans the panel. Padding, not a wrapper div: ChatContainer counts its
        // direct children to auto-scroll on each new message.
        className="min-h-0 w-full flex-1 space-y-4 px-[max(0.5rem,calc((100%-56rem)/2))] pt-10 md:pt-0"
        ref={containerRef}
        scrollToRef={bottomRef}>
        {messages.map((message, index) => {
          const isAssistant = message.role === "assistant";
          const isLastMessage = index === messages.length - 1;

          return (
            <Message
              key={message.id}
              className={message.role === "user" ? "justify-end" : "justify-start"}>
              <div
                // Assistant replies use the whole readable column; user messages stay right-aligned
                // bubbles. min-w-0 lets wide content (code, long words) shrink instead of overflowing.
                className={cn("min-w-0 flex-1", {
                  "max-w-[85%] justify-end text-end sm:max-w-[75%]": !isAssistant
                })}>
                {isAssistant ? (
                  <div className="space-y-2">
                    {/* max-w-none: Tailwind Typography's `prose` caps width at ~65ch, which left the
                        reply narrow and stuck to the left of the column. */}
                    <div className="bg-muted text-foreground prose max-w-none min-w-0 rounded-lg border p-4 break-words">
                      <Markdown className={"space-y-4"}>{message.content}</Markdown>
                    </div>
                    <MessageActions
                      className={cn(
                        "flex gap-0 opacity-0 transition-opacity duration-150 group-hover:opacity-100",
                        isLastMessage && "opacity-100"
                      )}>
                      <MessageAction tooltip="Copy" delayDuration={100}>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="rounded-full"
                          aria-label="Copy response"
                          // The reply still being written is not copied (it would be incomplete).
                          disabled={isStreaming && isLastMessage}
                          onClick={() => void copyResponse(message.content)}>
                          <CopyIcon />
                        </Button>
                      </MessageAction>
                      <MessageAction tooltip="Upvote" delayDuration={100}>
                        <Button variant="ghost" size="icon" className="rounded-full">
                          <ThumbsUpIcon />
                        </Button>
                      </MessageAction>
                      <MessageAction tooltip="Downvote" delayDuration={100}>
                        <Button variant="ghost" size="icon" className="rounded-full">
                          <ThumbsDownIcon />
                        </Button>
                      </MessageAction>
                    </MessageActions>
                  </div>
                ) : message?.files && message.files.length > 0 ? (
                  <div className="flex flex-col items-end space-y-2">
                    <div className="flex flex-wrap justify-end gap-2">
                      {message.files.map((file) => (
                        <FileListItem
                          key={file.key}
                          file={file}
                          dismiss={!!file.info && !isStreaming}
                          onDismiss={() => handleDeleteSentFile(message.id, file)}
                        />
                      ))}
                    </div>
                    {message.content ? (
                      <>
                        <MessageContent className="bg-primary text-primary-foreground inline-flex max-w-full">
                          {message.content}
                        </MessageContent>
                      </>
                    ) : null}
                  </div>
                ) : (
                  <MessageContent className="bg-primary text-primary-foreground inline-flex max-w-full text-start">
                    {message.content}
                  </MessageContent>
                )}
              </div>
            </Message>
          );
        })}

        {isStreaming && (
          <div className="flex items-center gap-3 ps-2">
            <PromptLoader variant="pulse-dot" />
            {status ? (
              <span role="status" aria-live="polite" data-testid="ai-status" className="text-muted-foreground text-xs">
                {status}
              </span>
            ) : null}
          </div>
        )}
      </ChatContainer>

      {/* Anchored to the bottom of the message area (it was `fixed` to the browser window, where it
          sat on top of the composer's send button). */}
      <div className="absolute bottom-2 left-1/2 -translate-x-1/2">
        <PromptScrollButton
          containerRef={containerRef}
          scrollRef={bottomRef}
          className="shadow-sm"
        />
      </div>
      </div>

      {/* Welcome message */}
      {!isFirstResponse && (
        <div className="mb-10">
          <div className="mx-auto -mt-36 hidden w-72 mask-b-from-100% mask-radial-[50%_50%] mask-radial-from-0% md:block">
            <Lottie className="w-full" animationData={aiSphereAnimation} loop autoplay />
          </div>

          <h1 className="text-center text-2xl leading-normal font-medium lg:text-4xl">
            Good Morning, Toby <br /> How Can I{" "}
            <span className="bg-gradient-to-r from-purple-400 to-indigo-300 bg-clip-text text-transparent">
              Assist You Today?
            </span>
          </h1>
        </div>
      )}
      {/* Welcome message */}

      {/* Consent before the conversation leaves the company server (asked once per conversation + provider). */}
      <AlertDialog
        open={!!consentAsk}
        onOpenChange={(open) => {
          if (!open && consentAsk) {
            consentAsk.resolve(false);
            setConsentAsk(null);
          }
        }}>
        <AlertDialogContent data-testid="external-consent">
          <AlertDialogHeader>
            <AlertDialogTitle>Send this conversation to {consentAsk?.provider.label}?</AlertDialogTitle>
            <AlertDialogDescription>
              You selected {consentAsk?.provider.label} ({choice.model}). This conversation&apos;s messages and the attached
              documents will be sent to {consentAsk?.provider.label}&apos;s servers, outside the company server.{" "}
              {consentAsk?.provider.billing} Extract data and Extract BOM still run on the local model.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                const ask = consentAsk;
                setConsentAsk(null);
                ask?.resolve(true);
              }}>
              Send to {consentAsk?.provider.label}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <div className="bg-primary/10 w-full max-w-4xl min-w-0 shrink-0 rounded-2xl p-1">
        {notFound ? (
          <p role="status" data-testid="conversation-not-found" className="text-muted-foreground px-4 py-2 text-xs">
            This conversation is not saved in this browser. You can start a new one here.
          </p>
        ) : null}
        <Input
          value={prompt}
          onValueChange={setPrompt}
          onSubmit={() => {
            if (!isStreaming && canSend) void send("auto");
          }}
          className="w-full overflow-hidden border-0 p-0 shadow-none">
          {attachments.length > 0 && (
            <div className="flex flex-wrap gap-2 pb-2">
              {attachments.map((file) => (
                <FileListItem key={file.key} file={file} onDismiss={() => handleRemoveFile(file.key)} />
              ))}
            </div>
          )}
          {attachments.some((a) => a.status === "error") && (
            <div className="text-destructive space-y-0.5 px-1 pb-2 text-xs" role="alert">
              {attachments
                .filter((a) => a.status === "error")
                .map((a) => (
                  <p key={a.key}>
                    {a.name}: {a.error}
                  </p>
                ))}
            </div>
          )}
          {contextFiles.length > 0 && (
            <div className="flex flex-wrap gap-2 px-1 pb-2">
              <Suggestion size="sm" disabled={isStreaming || isUploading} onClick={() => void send("summary")}>
                <BrainIcon />
                Summarize
              </Suggestion>
              <Suggestion size="sm" disabled={isStreaming || isUploading} onClick={() => void send("extract")}>
                <TableIcon />
                Extract data
              </Suggestion>
              <Suggestion size="sm" disabled={isStreaming || isUploading} onClick={() => void send("bom")}>
                <TableIcon />
                Extract BOM
              </Suggestion>
            </div>
          )}

          <PromptInputTextarea placeholder="Ask me anything..." className="min-h-auto p-4" />

          <PromptInputActions className="flex items-center justify-between gap-2 p-3">
            <div className="flex min-w-0 items-center gap-2">
              <PromptInputAction tooltip="Attach files">
                <label
                  htmlFor="file-upload"
                  className="hover:bg-secondary-foreground/10 flex size-8 cursor-pointer items-center justify-center rounded-2xl">
                  <input
                    ref={uploadInputRef}
                    type="file"
                    multiple
                    accept={AI_ACCEPT_ATTRIBUTE}
                    onChange={handleFileChange}
                    className="hidden"
                    id="file-upload"
                  />
                  <Paperclip className="text-primary size-5" />
                </label>
              </PromptInputAction>

              {/* Model: the self-hosted model, or an administrator-configured external provider (chat and
                  summaries). Unconfigured providers are listed but cannot be chosen, with the reason. */}
              <Select
                value={choice.provider === "local" ? "local" : `${choice.provider}::${choice.model}`}
                disabled={isStreaming}
                onValueChange={(v) => {
                  if (v === "local") return setChoice({ provider: "local", model: "" });
                  const [provider, ...rest] = v.split("::");
                  setChoice({ provider: provider as AiModelChoice["provider"], model: rest.join("::") });
                }}>
                <SelectTrigger className="rounded-full focus:ring-0!" size="sm" aria-label="AI model">
                  <GlobeIcon />
                  <div className="hidden lg:flex">
                    <SelectValue placeholder="Select model" />
                  </div>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="local">Qwen3 4B (self-hosted)</SelectItem>
                  {choiceUnavailable ? (
                    <SelectItem value={`${choice.provider}::${choice.model}`} disabled data-testid="model-unavailable">
                      {`${externalChoice?.label ?? choice.provider} — selected model not available`}
                    </SelectItem>
                  ) : null}
                  {(providers ?? [])
                    .filter((p) => p.kind === "external")
                    .flatMap((p) =>
                      p.available
                        ? p.models.map((m) => (
                            <SelectItem key={`${p.id}::${m.id}`} value={`${p.id}::${m.id}`}>
                              {`${p.label} · ${m.label} — external, billed`}
                            </SelectItem>
                          ))
                        : [
                            <SelectItem key={p.id} value={`${p.id}::unavailable`} disabled title={p.reason ?? undefined}>
                              {`${p.label} — not configured`}
                            </SelectItem>
                          ]
                    )}
                </SelectContent>
              </Select>
              {choiceOffered ? (
                <span className="text-muted-foreground hidden text-[11px] lg:inline" data-testid="model-billing-note">
                  External · billed per use · Extract data / Extract BOM use the local model
                </span>
              ) : null}
            </div>

            <div className="flex shrink-0 items-center gap-2">
              <PromptInputAction tooltip="Voice input">
                {/* size-8 like the attach and send buttons, so the row lines up */}
                <Button variant="outline" size="icon" className="size-8 rounded-full">
                  <MicIcon size={18} />
                </Button>
              </PromptInputAction>
              <PromptInputAction tooltip={isStreaming ? "Stop generation" : "Send message"}>
                <Button
                  variant="default"
                  size="icon"
                  className="size-8 rounded-full"
                  aria-label={isStreaming ? "Stop generation" : "Send message"}
                  onClick={() => void send("auto")}
                  disabled={!isStreaming && !canSend}>
                  {isStreaming ? <SquareIcon /> : <ArrowUpIcon />}
                </Button>
              </PromptInputAction>
            </div>
          </PromptInputActions>
        </Input>
      </div>

      {!isFirstResponse && (
        <div className="relative flex w-full max-w-4xl flex-col items-center justify-center space-y-2">
          <div className="absolute top-0 left-0 h-[70px] w-full">
            {showCategorySuggestions ? (
              <div className="flex w-full flex-col space-y-1">
                {activeCategoryData?.items.map((suggestion) => (
                  <Suggestion
                    key={suggestion}
                    highlight={activeCategoryData.highlight}
                    onClick={() => {
                      setPrompt(suggestion);
                      setActiveCategory("");
                      // Optional: auto-send
                      // handleSend()
                    }}>
                    {suggestion}
                  </Suggestion>
                ))}
              </div>
            ) : (
              <div className="relative flex w-full flex-wrap items-stretch justify-start gap-2">
                {suggestionGroups.map((suggestion) => (
                  <Suggestion
                    key={suggestion.label}
                    size="sm"
                    onClick={() => {
                      setActiveCategory(suggestion.label);
                      setPrompt(""); // Clear input when selecting a category
                    }}
                    className="capitalize">
                    {suggestion.icon && <suggestion.icon />}
                    {suggestion.label}
                  </Suggestion>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

const suggestionGroups = [
  {
    icon: BrainIcon,
    label: "Summary",
    highlight: "Summarize",
    items: ["Summarize a document", "Summarize a video", "Summarize a podcast", "Summarize a book"]
  },
  {
    icon: CodeIcon,
    label: "Code",
    highlight: "Help me",
    items: [
      "Help me write React components",
      "Help me debug code",
      "Help me learn Python",
      "Help me learn SQL"
    ]
  },
  {
    icon: DribbbleIcon,
    label: "Design",
    highlight: "Design",
    items: [
      "Design a small logo",
      "Design a hero section",
      "Design a landing page",
      "Design a social media post"
    ]
  },
  {
    icon: GlobeIcon,
    label: "Research",
    highlight: "Research",
    items: [
      "Research the best practices for SEO",
      "Research the best running shoes",
      "Research the best restaurants in Paris",
      "Research the best AI tools"
    ]
  }
];
